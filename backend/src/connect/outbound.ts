// Outbound side of St0r's Connect installation: every request to a peer goes through the SDK's GuardedTransport
// with the connection's approved destination (HTTPS only, certificate and host name verified, the resolved
// address checked against the approved addresses at connect time, no redirects or proxies, bounded sizes and
// deadlines). Discovery, the pairing initiator, endorsed-JWKS refresh, tokens, API calls, signed events, rotation.
import { randomUUID, type KeyObject } from 'node:crypto';
import {
  ConnectError, CLIENT_ASSERTION_TYPE, advertisedExtensions, buildClientAssertion, buildDpopProof, buildPairingPoll,
  buildPairingRequest, canonicalJson, negotiateExtensions, publicJwk, shortAuthenticationString, signEvent,
  thumbprint, transcriptHash, unverifiedPayload, verifyEndorsedJwks, verifyPairingAck, verifyPairingResult,
} from '../vendor/agit8or-connect/typescript/src/index.ts';
import { GuardedTransport, type TransportResponse } from '../vendor/agit8or-connect/typescript/src/transport.ts';
import { discoveryUrl, parseDiscoveryDocument } from '../vendor/agit8or-connect/typescript/src/host.ts';
import { WELL_KNOWN, type Connection, type ConnectHost } from './host.js';
import { ACTIVE, FAILED, RETIRING, STAGED, activeKey, createKey, loadKeys, retireDue, wipeKeys } from './keys.js';
import { appendAudit } from './stores.js';
import { withTransaction, type Query } from './db.js';

export function transportFor(host: ConnectHost, connectionId: string): GuardedTransport {
  return new GuardedTransport(host.destinations, connectionId, { totalTimeoutMs: 15000, ...host.transportOptions });
}

function bodyJson(r: TransportResponse): Record<string, any> {
  try {
    const v = JSON.parse(r.body.toString('utf8') || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

function remoteError(r: TransportResponse, fallback: string): ConnectError {
  const d = bodyJson(r);
  const code = typeof d.error === 'string' ? d.error : typeof d.error?.code === 'string' ? d.error.code : fallback;
  const message = typeof d.error_description === 'string' ? d.error_description : typeof d.error?.message === 'string' ? d.error.message : '';
  return new ConnectError(code.slice(0, 64), message.slice(0, 200), r.status);
}

/** The longest peer URL St0r accepts (the discovery_url column). It also keeps the SDK's trailing-slash regex in
 * discoveryUrl(), quadratic on long input, cheap (.github/code-scanning-exceptions.json). */
export const MAX_URL_LENGTH = 1024;

/** discoveryUrl() for input from an administrator or a peer: refuses anything that is not a short string first. */
export function checkedDiscoveryUrl(base: unknown): string {
  if (typeof base !== 'string' || !base.trim() || base.length > MAX_URL_LENGTH) {
    throw new ConnectError('invalid_request', `the address must be an HTTPS URL of at most ${MAX_URL_LENGTH} characters`, 400);
  }
  return discoveryUrl(base);
}

/** Reads the peer's discovery document through the approved destination and checks its identity and role. */
export async function discoverPeer(host: ConnectHost, connectionId: string, base: string) {
  const url = checkedDiscoveryUrl(base);
  const r = await transportFor(host, connectionId).request('GET', url, { Accept: 'application/json' });
  if (r.status !== 200 || r.body.length > 256 * 1024) throw new ConnectError('discovery_failed', `discovery answered ${r.status}`, 502);
  let doc: unknown;
  try { doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(r.body)); } catch { throw new ConnectError('discovery_failed', 'invalid discovery JSON', 502); }
  const info = parseDiscoveryDocument(doc, url);
  if (!host.allowedPeers.includes(info.appType)) throw new ConnectError('peer_not_allowed', `St0r connects only to ${host.allowedPeers.join(', ')}`, 403);
  const negotiated = negotiateExtensions(advertisedExtensions(doc, url), host.extensions);
  return { info, negotiated, certificate: r.certificate, warnings: r.warnings };
}

// --- pairing (initiator) --------------------------------------------------------------------------

export interface StartPairing { name: string; base: string; code: string; requestedScopes: string[]; adminId: number }

/** A network reply is not permission to overwrite a changed connection. Pairing transitions share the
 * installation/connection lock order with approvals and the kill switch. Do not hold it during HTTP.
 */
export async function withLivePairing<T>(host: ConnectHost, snapshot: Connection, state: 'pending_pairing' | 'awaiting_remote_approval',
  write: (q: Query, live: Connection) => Promise<T>): Promise<T> {
  return withTransaction(host.pool, async (q) => {
    const [installation] = await q('SELECT kill_switch FROM connect_installation WHERE id = 1 LOCK IN SHARE MODE');
    if (!installation || Number(installation.kill_switch) !== 0) throw new ConnectError('kill_switch', 'pairing is blocked while the kill switch is engaged', 503);
    const live = await host.getConnection(snapshot.id, q, true);
    if (!live || live.role !== 'initiator' || live.state !== state || live.tokensNotBefore !== snapshot.tokensNotBefore ||
        (state === 'awaiting_remote_approval' && (live.requestId !== snapshot.requestId || live.requestJti !== snapshot.requestJti ||
          live.remoteInstallation !== snapshot.remoteInstallation))) {
      throw new ConnectError('invalid_transition', 'pairing changed; refresh the connection', 409);
    }
    return write(q, live);
  });
}

/**
 * Step one on the initiating side. The connection row and its approved destination must already exist
 * (lifecycle.ts addConnection): discovery, our key, the signed request, the responder's ack and the SAS.
 */
export async function startPairing(host: ConnectHost, conn: Connection, o: StartPairing): Promise<Connection> {
  const { info, negotiated, certificate } = await discoverPeer(host, conn.id, o.base);
  const unknown = o.requestedScopes.find((s) => !info.catalog.get(s) || info.catalog.get(s)?.available === false);
  if (unknown) throw new ConnectError('invalid_scope', `the peer does not offer ${unknown}`, 400);
  const my = await withLivePairing(host, conn, 'pending_pairing', async (q) => {
    await host.updateConnection(q, conn.id, {
      remote_installation: info.installationId, remote_app_type: info.appType, remote_display_name: info.displayName,
      remote_version: info.appVersion, remote_endpoints: info.endpoints, negotiated, requested_scopes: o.requestedScopes,
      discovery_url: info.url, certificate,
    });
    return createKey(q, host.secrets, conn.id, ACTIVE, host.now());
  }).catch((e: any) => {
    if (e?.code === 'ER_DUP_ENTRY') throw new ConnectError('already_connected', 'there is already a connection with this installation', 409);
    throw e;
  });
  const { jws, claims } = buildPairingRequest(my, {
    initiatorApp: host.app(), responderInstallation: info.installationId, pairingCode: o.code, connectionId: conn.id,
    discoveryUrl: host.url(WELL_KNOWN), requestedScopes: o.requestedScopes, now: host.now(),
  });
  const r = await transportFor(host, conn.id).request('POST', info.endpoints.pairing, { 'Content-Type': 'application/json' }, JSON.stringify({ request: jws }));
  if (r.status !== 202) throw remoteError(r, 'pairing_failed');
  const data = bodyJson(r);
  const { claims: ack, jwk } = verifyPairingAck(String(data.ack ?? ''), {
    initiatorInstallation: host.installationId, responderInstallation: info.installationId, requestJti: String(claims.jti), now: host.now(),
  });
  const sas = shortAuthenticationString(transcriptHash({
    requestJws: jws, requestJti: String(claims.jti), initiatorInstallation: host.installationId, initiatorJkt: thumbprint(my),
    responderInstallation: info.installationId, responderJkt: String(jwk.kid),
  }));
  await withLivePairing(host, conn, 'pending_pairing', async (q, live) => {
    if (live.remoteInstallation !== info.installationId) throw new ConnectError('invalid_transition', 'pairing identity changed', 409);
    await q('INSERT INTO connect_remote_key (connection_id, kid, jwk) VALUES (?, ?, ?)', [conn.id, jwk.kid, JSON.stringify(jwk)]);
    await host.updateConnection(q, conn.id, {
      state: 'awaiting_remote_approval', remote_connection_id: String(ack.connection_id).slice(0, 128), request_id: String(data.request_id).slice(0, 36),
      request_jti: String(claims.jti), request_jws: jws, sas, remote_keys_expire_at: host.now() + 3600,
    });
    await appendAudit(q, { op: 'pairing.start', connection: conn.id, actor: o.adminId, peer_app: info.appType, result: 'awaiting_remote_approval' });
  });
  return host.requireConnection(conn.id);
}

/** Asks the responder for its decision. Returns pending, approved or rejected. */
export async function pollPairing(host: ConnectHost, conn: Connection): Promise<'pending' | 'approved' | 'rejected'> {
  if (conn.state !== 'awaiting_remote_approval' || !conn.requestId) throw new ConnectError('invalid_transition', 'this connection is not waiting for the peer', 409);
  const keys = await loadKeys(host.q(), host.secrets, conn.id);
  const proof = buildPairingPoll(activeKey(keys), { initiatorInstallation: host.installationId, responderInstallation: conn.remoteInstallation, requestId: conn.requestId, now: host.now() });
  const url = conn.remoteEndpoints.pairing_status.replace('{request_id}', conn.requestId);
  const r = await transportFor(host, conn.id).request('POST', url, { 'Content-Type': 'application/json' }, JSON.stringify({ proof }));
  if (r.status !== 200) throw remoteError(r, 'poll_failed');
  const data = bodyJson(r);
  if (data.status !== 'decided') return 'pending';
  const [responderKey] = (await host.remoteKeys(host.q(), conn.id)).values();
  const res = verifyPairingResult(String(data.result ?? ''), responderKey, {
    initiatorInstallation: host.installationId, responderInstallation: conn.remoteInstallation, requestJti: conn.requestJti, now: host.now(),
  });
  return withLivePairing(host, conn, 'awaiting_remote_approval', async (q) => {
    if (res.status === 'rejected') {
      await host.updateConnection(q, conn.id, { state: 'failed', result_jws: String(data.result), last_error: 'rejected_by_peer', last_error_at: host.now() });
      await wipeKeys(q, conn.id);
      await appendAudit(q, { op: 'pairing.result', connection: conn.id, result: 'rejected' });
      return 'rejected';
    }
    await host.updateConnection(q, conn.id, {
      state: 'awaiting_local_approval', result_jws: String(data.result),
      outbound_scopes: Array.isArray(res.granted_scopes) ? res.granted_scopes : [],
      peer_requested_scopes: Array.isArray(res.requested_scopes) ? res.requested_scopes : [],
    });
    await appendAudit(q, { op: 'pairing.result', connection: conn.id, result: 'approved', granted: res.granted_scopes });
    return 'approved';
  });
}

// --- keys of the peer -----------------------------------------------------------------------------

/** Refetches the peer's endorsed JWKS (at most once a minute) and replaces its key ring. */
export async function refreshRemoteKeys(host: ConnectHost, conn: Connection): Promise<void> {
  if (host.now() - conn.remoteKeysFetchedAt < 60 || !conn.remoteEndpoints.jwks || !conn.remoteConnectionId) return;
  await host.updateConnection(host.q(), conn.id, { remote_keys_fetched_at: host.now() });
  const url = conn.remoteEndpoints.jwks.replace('{connection_id}', conn.remoteConnectionId);
  const r = await transportFor(host, conn.id).request('GET', url, { Accept: 'application/json' });
  if (r.status !== 200) return;
  const doc = bodyJson(r);
  const ring = verifyEndorsedJwks(doc, await host.remoteKeys(host.q(), conn.id), conn.remoteInstallation, conn.remoteConnectionId, host.now());
  const exp = Number(unverifiedPayload(String(doc.endorsement)).exp);
  await withTransaction(host.pool, async (q) => {
    const live = await host.getConnection(conn.id, q, true);
    if (!live || live.state !== 'active' || live.tokensNotBefore !== conn.tokensNotBefore) return;
    await q('DELETE FROM connect_remote_key WHERE connection_id = ?', [conn.id]);
    for (const [kid, key] of ring) await q('INSERT INTO connect_remote_key (connection_id, kid, jwk) VALUES (?, ?, ?)', [conn.id, kid, JSON.stringify(publicJwk(key))]);
    await host.updateConnection(q, conn.id, { remote_keys_expire_at: exp });
  });
}

// --- tokens, calls and events ---------------------------------------------------------------------

export async function getToken(host: ConnectHost, conn: Connection, key?: KeyObject): Promise<{ token: string; key: KeyObject; scope: string }> {
  if (conn.state !== 'active') throw new ConnectError('connection_inactive', 'the connection is not active', 409);
  await retireDue(host.q(), conn.id, host.now());
  const signing = key ?? activeKey(await loadKeys(host.q(), host.secrets, conn.id));
  const kid = thumbprint(signing);
  const cached = host.tokenCache.get(conn.id);
  if (!key && cached && cached.kid === kid && cached.exp - 30 > host.now()) return { token: cached.token, key: signing, scope: cached.scope };
  const endpoint = conn.remoteEndpoints.token;
  const form = new URLSearchParams({
    grant_type: 'client_credentials', client_id: conn.remoteConnectionId, client_assertion_type: CLIENT_ASSERTION_TYPE,
    client_assertion: buildClientAssertion(signing, conn.remoteConnectionId, endpoint, host.now()),
  });
  const r = await transportFor(host, conn.id).request('POST', endpoint,
    { 'Content-Type': 'application/x-www-form-urlencoded', DPoP: buildDpopProof(signing, 'POST', endpoint, { now: host.now() }) }, form.toString());
  if (r.status !== 200) throw remoteError(r, 'token_failed');
  const d = bodyJson(r);
  if (typeof d.access_token !== 'string' || d.token_type !== 'DPoP') throw new ConnectError('token_failed', 'the peer answered without a DPoP token', 502);
  if (!key) host.tokenCache.set(conn.id, { token: d.access_token, kid, exp: host.now() + Math.min(Number(d.expires_in) || 60, 300), scope: String(d.scope ?? '') });
  return { token: d.access_token, key: signing, scope: String(d.scope ?? '') };
}

export async function callPeer(host: ConnectHost, conn: Connection, method: string, url: string, o: { tenant?: string; body?: unknown } = {}): Promise<{ status: number; body: Record<string, any> }> {
  const origin = new URL(conn.remoteEndpoints.api_base ?? conn.remoteEndpoints.token).origin;
  if (new URL(url).origin !== origin) throw new ConnectError('blocked_destination', 'the URL is not on the peer', 400);
  const { token, key } = await getToken(host, conn);
  const headers: Record<string, string> = { Authorization: `DPoP ${token}`, DPoP: buildDpopProof(key, method, url, { now: host.now(), accessToken: token }), Accept: 'application/json' };
  if (o.tenant !== undefined) headers['Agit8or-Tenant'] = o.tenant;
  if (o.body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await transportFor(host, conn.id).request(method, url, headers, o.body === undefined ? undefined : JSON.stringify(o.body));
  return { status: r.status, body: bodyJson(r) };
}

export interface Envelope { id: string; type: string; version: 1; tenant: string; data: Record<string, unknown>; sender: string; origin: string;
  correlation_id: string; causation_id: string; hops: 0; idempotency_key: string; occurred_at: number }

export function envelope(host: ConnectHost, type: string, tenant: string, data: Record<string, unknown>, id = randomUUID(), occurredAt = host.now()): Envelope {
  return { id, type, version: 1, tenant, data, sender: host.installationId, origin: host.installationId, correlation_id: id, causation_id: '', hops: 0, idempotency_key: id, occurred_at: occurredAt };
}

/** Signs and posts one event (the same id and body on every retry; a fresh signature each time). */
export async function sendEvent(host: ConnectHost, conn: Connection, env: Envelope): Promise<{ status: number; body: Record<string, any> }> {
  if (!conn.remoteEndpoints.events) throw new ConnectError('connection_inactive', 'the peer has no events endpoint', 409);
  const key = activeKey(await loadKeys(host.q(), host.secrets, conn.id));
  const body = Buffer.from(canonicalJson(env), 'utf8');
  const headers = signEvent(key, { connectionId: conn.remoteConnectionId, eventId: env.id, sender: host.installationId, receiver: conn.remoteInstallation, body, timestamp: host.now() });
  const r = await transportFor(host, conn.id).request('POST', conn.remoteEndpoints.events, headers, body);
  return { status: r.status, body: bodyJson(r) };
}

// --- rotation (PROTOCOL.md §11) -------------------------------------------------------------------

// Staging must survive a slow or interrupted HTTP exchange without allowing concurrent rotations to
// promote different keys. An abandoned stage can be replaced after five minutes (the transport has a
// much shorter deadline); its late reply cannot promote it because the stage must still be live.
const ROTATION_STAGE_TTL = 300;

function sameActiveConnection(live: Connection | null, snapshot: Connection): live is Connection {
  return !!live && live.state === 'active' && live.tokensNotBefore === snapshot.tokensNotBefore &&
    live.remoteInstallation === snapshot.remoteInstallation && live.remoteConnectionId === snapshot.remoteConnectionId &&
    live.remoteEndpoints.token === snapshot.remoteEndpoints.token;
}

async function rotationAllowed(q: Query): Promise<boolean> {
  const [installation] = await q('SELECT kill_switch FROM connect_installation WHERE id = 1 LOCK IN SHARE MODE');
  return !!installation && Number(installation.kill_switch) === 0;
}

/** Reserve exactly one staged key under the same locks used by connection lifecycle operations. */
export async function stageRotation(host: ConnectHost, conn: Connection): Promise<{ key: KeyObject; previousKid: string }> {
  return withTransaction(host.pool, async (q) => {
    if (!await rotationAllowed(q)) throw new ConnectError('kill_switch', 'rotation is blocked while the kill switch is engaged', 503);
    const live = await host.getConnection(conn.id, q, true);
    if (!sameActiveConnection(live, conn)) throw new ConnectError('invalid_transition', 'the connection changed; refresh before rotating', 409);
    const now = host.now();
    const rows = await q('SELECT kid, state, created_at, private_key_enc IS NOT NULL AS has_private FROM connect_key WHERE connection_id = ? FOR UPDATE', [conn.id]);
    const active = rows.filter((r) => r.state === ACTIVE);
    if (active.length !== 1 || Number(active[0].has_private) !== 1) throw new ConnectError('connection_inactive', 'expected one active signing key', 409);
    if (rows.some((r) => r.state === STAGED && Number(r.created_at) > now - ROTATION_STAGE_TTL)) {
      throw new ConnectError('invalid_transition', 'a key rotation is already in progress', 409);
    }
    await q('UPDATE connect_key SET state = ?, private_key_enc = NULL WHERE connection_id = ? AND state = ?', [FAILED, conn.id, STAGED]);
    return { key: await createKey(q, host.secrets, conn.id, STAGED, now), previousKid: String(active[0].kid) };
  });
}

/** Apply the peer's decision only if the connection, active key and reserved stage are still current. */
export async function finishRotation(host: ConnectHost, conn: Connection, previousKid: string, kid: string, accepted: boolean, overlap: number, errorCode?: string): Promise<boolean> {
  return withTransaction(host.pool, async (q) => {
    const allowed = await rotationAllowed(q);
    const live = await host.getConnection(conn.id, q, true);
    if (!live) return false;
    const rows = await q('SELECT kid, state, created_at, private_key_enc IS NOT NULL AS has_private FROM connect_key WHERE connection_id = ? FOR UPDATE', [conn.id]);
    const active = rows.filter((r) => r.state === ACTIVE);
    const stage = rows.find((r) => r.kid === kid && r.state === STAGED && Number(r.has_private) === 1);
    const now = host.now();
    const ok = allowed && sameActiveConnection(live, conn) && accepted && active.length === 1 &&
      Number(active[0].has_private) === 1 && active[0].kid === previousKid && !!stage && Number(stage.created_at) > now - ROTATION_STAGE_TTL;
    if (!ok) {
      // Revocation may already have wiped the stage. Never change any retired key or a newer stage.
      await q('UPDATE connect_key SET state = ?, private_key_enc = NULL WHERE connection_id = ? AND kid = ? AND state = ?', [FAILED, conn.id, kid, STAGED]);
      await appendAudit(q, { op: 'key.rotate', connection: conn.id, result: 'failed', error_code: errorCode ?? 'rotation_state_changed' });
      return false;
    }
    await q('UPDATE connect_key SET state = ?, retire_after = ? WHERE connection_id = ? AND kid = ? AND state = ?', [RETIRING, now + overlap, conn.id, previousKid, ACTIVE]);
    await q('UPDATE connect_key SET state = ?, activated_at = ? WHERE connection_id = ? AND kid = ? AND state = ?', [ACTIVE, now, conn.id, kid, STAGED]);
    await appendAudit(q, { op: 'key.rotate', connection: conn.id, result: 'ok' });
    return true;
  });
}

/** Stages a new key, proves the peer accepts it (a token signed with it), then promotes it. */
export async function rotateKeys(host: ConnectHost, conn: Connection, overlap = 86400): Promise<boolean> {
  const { key, previousKid } = await stageRotation(host, conn);
  const kid = thumbprint(key);
  let accepted = false;
  let errorCode: string | undefined;
  try {
    await getToken(host, conn, key);
    accepted = true;
  } catch (e) {
    // Keep the existing key; the final transaction wipes only this stage. Do not persist the peer's message.
    errorCode = e instanceof ConnectError ? e.code : 'error';
  }
  const ok = await finishRotation(host, conn, previousKid, kid, accepted, overlap, errorCode);
  host.tokenCache.delete(conn.id);
  return ok;
}
