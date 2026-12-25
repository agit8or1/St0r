// Peer-facing protocol endpoints of St0r's Connect installation (PROTOCOL.md §4–§10): discovery, health, the
// pairing responder, the token endpoint, endorsed JWKS, protected resources and signed events. Framework-free:
// routes.ts adapts Express requests to InboundRequest. Every failure answers in the protocol's error form.
import { randomUUID } from 'node:crypto';
import {
  ConnectError, CLIENT_ASSERTION_TYPE, codeMatches, endorsedJwks, isConnectionEvent, issueAccessToken,
  shortAuthenticationString, transcriptHash, unverifiedPayload, verifyClientAssertion, verifyDpopProof, verifyEvent,
  verifyPairingPoll, verifyPairingRequest, buildPairingAck, publicJwk, thumbprint,
  authenticateResourceRequest,
} from '../vendor/agit8or-connect/typescript/src/index.ts';
import { API, WELL_KNOWN, errorText, sourceAllowed, type Connection, type ConnectHost, type ResourceHandler } from './host.js';
import { activeKey, createKey, loadKeys, publishedKeys, verifyingKeys } from './keys.js';
import { RecordingReplay, appendAudit } from './stores.js';
import { withTransaction, type Query } from './db.js';
import { MAX_URL_LENGTH, refreshRemoteKeys } from './outbound.js';

export interface InboundRequest { method: string; url: string; path: string; headers: Record<string, string>; body: Buffer; source: string }
export interface InboundResponse { status: number; headers: Record<string, string>; body: unknown }

const MAX_ATTEMPTS = 5;
const EVENT_TYPE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,4}$/;
const MAX_HOPS = 4;
const json = (status: number, body: unknown, headers: Record<string, string> = {}): InboundResponse =>
  ({ status, body, headers: { 'Cache-Control': 'no-store', ...headers } });
const header = (h: Record<string, string>, name: string) => h[name.toLowerCase()] ?? '';

function protocolError(e: unknown): InboundResponse {
  const err = e instanceof ConnectError ? e : new ConnectError('server_error', 'internal error', 500);
  const h: Record<string, string> = {};
  if (err.status === 401 && ['invalid_token', 'invalid_dpop_proof', 'replayed', 'expired'].includes(err.code)) {
    h['WWW-Authenticate'] = `DPoP error="${err.code}", algs="EdDSA"`;
  }
  if (err.status === 429) h['Retry-After'] = String((err as any).retryAfter ?? 60);
  return json(err.status, { error: { code: err.code, message: err.status >= 500 && err.code === 'server_error' ? 'internal error' : errorText(err), correlation_id: randomUUID() } }, h);
}

function parseBody(body: Buffer): Record<string, any> {
  try {
    const v = JSON.parse(body.toString('utf8') || '{}');
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch { /* falls through */ }
  throw new ConnectError('invalid_request', 'body must be a JSON object');
}

export function deniedSource(): InboundResponse {
  return protocolError(new ConnectError('source_not_authorised', 'requests from this address are not accepted', 403));
}

export async function handleInbound(host: ConnectHost, req: InboundRequest): Promise<InboundResponse> {
  try {
    const { method, path } = req;
    // Installation-layer authorization is required even for discovery, health and unauthenticated pairing.
    if (!sourceAllowed(host, req.source)) return deniedSource();
    if (method === 'GET' && path === WELL_KNOWN) return json(200, host.document());
    if (method === 'GET' && path === `${API}/health`) return json(200, host.health());
    if (await host.killSwitch()) throw new ConnectError('kill_switch', 'Agit8or Connect is stopped on this installation', 503);
    return await route(host, req);
  } catch (e) {
    return protocolError(e);
  }
}

async function route(host: ConnectHost, req: InboundRequest): Promise<InboundResponse> {
  const { method, path } = req;
  if (method === 'POST' && path === `${API}/pairing/requests`) return pairingSubmit(host, req);
  const status = /^\/connect\/v1\/pairing\/requests\/([0-9a-f-]{36})\/status$/.exec(path);
  if (method === 'POST' && status) return pairingStatus(host, status[1], req);
  if (method === 'POST' && path === `${API}/token`) return token(host, req);
  const jwks = /^\/connect\/v1\/connections\/([0-9a-f-]{36})\/jwks$/.exec(path);
  if (method === 'GET' && jwks) return publishJwks(host, jwks[1]);
  if (method === 'POST' && path === `${API}/events`) return receiveEvent(host, req);
  // Match the implemented protocol route explicitly; never choose a callback by a peer-supplied key.
  const resource = method === 'GET' && path === `${API}/customer-directory`
    ? host.resources.get('GET /connect/v1/customer-directory') : undefined;
  if (resource || path === `${API}/capabilities` || path === `${API}/test`) return protectedResource(host, req, resource);
  return json(404, { error: { code: 'not_found', message: 'not found', correlation_id: randomUUID() } });
}

// --- pairing (responder) ---------------------------------------------------------------------------

async function pairingSubmit(host: ConnectHost, req: InboundRequest): Promise<InboundResponse> {
  await host.limits.check('pairing.address', req.source);
  await host.limits.check('pairing.global', 'all');
  await host.limits.ensureBelow('pairing.failed_code.address', req.source);
  const data = parseBody(req.body);
  const tokenJws = typeof data.request === 'string' ? data.request : '';
  const replay = new RecordingReplay();
  // The request is self-signed: its jti is recorded only once the code matched (reference_peer.py).
  const { claims, jwk } = verifyPairingRequest(tokenJws, { responderInstallation: host.installationId, replay, now: host.now() });
  const app = claims.app as Record<string, string>;
  if (!host.allowedPeers.includes(String(app.type))) throw new ConnectError('invalid_request', 'this installation does not pair with that application', 403);
  // A wrong code is counted against every open invitation and committed; the error is raised after the commit.
  const out = await withTransaction(host.pool, async (q): Promise<InboundResponse | ConnectError> => {
    const open = await q('SELECT id, code_hash, name FROM connect_invitation WHERE used = 0 AND burned = 0 AND expires_at > ? FOR UPDATE', [host.now()]);
    const match = open.find((i) => codeMatches(String(claims.pairing_code), i.code_hash, host.secrets.pepper));
    if (!match) return wrongCode(q, open, host.now());
    await replay.commit(q, host.now());
    await q('UPDATE connect_invitation SET used = 1 WHERE id = ?', [match.id]);
    const conn = await createResponderConnection(host, q, tokenJws, claims, jwk, match.name);
    await appendAudit(q, { op: 'pairing.request', connection: conn.id, peer_app: app.type, result: 'pending_approval' });
    return json(202, { status: 'pending_approval', request_id: conn.requestId, ack: conn.ack });
  });
  if (out instanceof ConnectError) {
    await host.limits.hit('pairing.failed_code.address', req.source).catch(() => undefined);
    throw out;
  }
  return out;
}

async function wrongCode(q: Query, open: Record<string, any>[], now: number): Promise<ConnectError> {
  for (const i of open) await q('UPDATE connect_invitation SET burned = (attempts + 1 >= ?), attempts = attempts + 1 WHERE id = ?', [MAX_ATTEMPTS, i.id]);
  const [left] = await q('SELECT COUNT(*) AS n FROM connect_invitation WHERE used = 0 AND burned = 0 AND expires_at > ?', [now]);
  await appendAudit(q, { op: 'pairing.request', result: 'invalid_code' });
  if (open.length && Number(left.n) === 0) return new ConnectError('pairing_locked', 'too many wrong codes: ask for a new invitation', 403);
  return new ConnectError('invalid_pairing_code', 'pairing code invalid or expired', 400);
}

async function createResponderConnection(host: ConnectHost, q: Query, requestJws: string, claims: Record<string, unknown>,
  jwk: ReturnType<typeof publicJwk>, name: string) {
  const id = randomUUID();
  const requestId = randomUUID();
  const app = claims.app as Record<string, string>;
  const discovery = String(claims.discovery_url ?? '');
  // Refused, not cut short: a truncated URL would name a different address (rolls the transaction back).
  if (discovery.length > MAX_URL_LENGTH) throw new ConnectError('invalid_request', 'discovery_url is too long', 400);
  const now = host.now();
  const tenants = Array.isArray(claims.proposed_tenants) ? (claims.proposed_tenants as any[]).slice(0, 500)
    .filter((t) => t && typeof t.id === 'string').map((t) => ({ id: String(t.id).slice(0, 128), label: String(t.label ?? '').slice(0, 200) })) : [];
  try {
    await q(`INSERT INTO connect_connection (id, name, role, state, remote_installation, remote_app_type, remote_display_name, remote_version,
      remote_connection_id, discovery_url, remote_endpoints, negotiated, inbound_scopes, outbound_scopes, requested_scopes, peer_requested_scopes,
      proposed_tenants, request_id, request_jti, request_jws, remote_keys_expire_at, created_at, updated_at)
      VALUES (?, ?, 'responder', 'awaiting_local_approval', ?, ?, ?, ?, ?, ?, '{}', '{}', '[]', '[]', '[]', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, name, claims.iss, String(app.type).slice(0, 64), String(app.display_name ?? '').slice(0, 200), String(app.version ?? '').slice(0, 64),
      String(claims.connection_id).slice(0, 128), discovery,
      JSON.stringify(Array.isArray(claims.requested_scopes) ? claims.requested_scopes : []), JSON.stringify(tenants),
      requestId, claims.jti, requestJws, now + 3600, now, now]);
  } catch (e: any) {
    if (e?.code === 'ER_DUP_ENTRY') throw new ConnectError('invalid_request', 'this installation already has a connection with that peer', 409);
    throw e;
  }
  await q('INSERT INTO connect_remote_key (connection_id, kid, jwk) VALUES (?, ?, ?)', [id, jwk.kid, JSON.stringify(jwk)]);
  const my = await createKey(q, host.secrets, id, 'active', now);
  const sas = shortAuthenticationString(transcriptHash({
    requestJws, requestJti: String(claims.jti), initiatorInstallation: String(claims.iss), initiatorJkt: String(jwk.kid),
    responderInstallation: host.installationId, responderJkt: thumbprint(my),
  }));
  await host.updateConnection(q, id, { sas });
  const ack = buildPairingAck(my, { responderApp: host.app(), initiatorInstallation: String(claims.iss), requestId, requestJti: String(claims.jti), connectionId: id, now });
  return { id, requestId, ack };
}

async function pairingStatus(host: ConnectHost, requestId: string, req: InboundRequest): Promise<InboundResponse> {
  const [row] = await host.q()('SELECT id FROM connect_connection WHERE request_id = ? AND role = ?', [requestId, 'responder']);
  if (!row) throw new ConnectError('not_found', 'unknown pairing request', 404);
  const conn = await host.requireConnection(row.id);
  const [key] = (await host.remoteKeys(host.q(), conn.id)).values();
  const replay = new RecordingReplay();
  verifyPairingPoll(String(parseBody(req.body).proof ?? ''), key, {
    initiatorInstallation: conn.remoteInstallation, responderInstallation: host.installationId, requestId, replay, now: host.now(),
  });
  await replay.commit(host.q(), host.now());
  if (!conn.resultJws) return json(200, { status: 'pending_approval' });
  return json(200, { status: 'decided', result: conn.resultJws });
}

// --- tokens ---------------------------------------------------------------------------------------

async function token(host: ConnectHost, req: InboundRequest): Promise<InboundResponse> {
  const form = new URLSearchParams(req.body.toString('ascii'));
  const clientId = form.get('client_id') ?? '';
  try {
    if (form.get('grant_type') !== 'client_credentials' || form.get('client_assertion_type') !== CLIENT_ASSERTION_TYPE) {
      throw new ConnectError('unsupported_grant_type', 'client_credentials with private_key_jwt only');
    }
    await host.limits.ensureBelow('token.failure', clientId, req.source);
    const conn = await host.getConnection(clientId);
    if (!conn || conn.state !== 'active') throw new ConnectError('invalid_client', 'invalid client', 401);
    const issued = await issueToken(host, conn, form, req);
    await host.audit({ op: 'token.issue', connection: conn.id, scopes: issued.scope, result: 'ok' });
    return json(200, issued);
  } catch (e) {
    const err = e instanceof ConnectError ? e : new ConnectError('server_error', 'internal error', 500);
    if (['invalid_client', 'invalid_dpop_proof', 'replayed', 'invalid_scope'].includes(err.code)) {
      await host.limits.hit('token.failure', clientId, req.source).catch(() => undefined);
      await host.audit({ op: 'token.deny', connection: clientId.slice(0, 64), error_code: err.code });
    }
    const h: Record<string, string> = { 'Cache-Control': 'no-store' };
    if (err.status === 429) h['Retry-After'] = String((err as any).retryAfter ?? 60);
    if (err.code === 'kill_switch') return protocolError(err);
    return { status: err.status === 403 ? 400 : err.status, headers: h, body: { error: err.code, error_description: errorText(err) } };
  }
}

async function issueToken(host: ConnectHost, conn: Connection, form: URLSearchParams, req: InboundRequest) {
  const endpoint = host.url(`${API}/token`);
  const assertion = form.get('client_assertion') ?? '';
  let kid = '';
  try { kid = String(JSON.parse(Buffer.from(assertion.split('.')[0] ?? '', 'base64url').toString()).kid ?? ''); } catch { /* verify fails below */ }
  let ring = await host.remoteKeys(host.q(), conn.id);
  if ((kid && !ring.has(kid)) || host.now() >= conn.remoteKeysExpireAt) {
    await refreshRemoteKeys(host, conn).catch(() => undefined);
    ring = await host.remoteKeys(host.q(), conn.id);
  }
  const replay = new RecordingReplay();
  const { kid: used, claims: assertionClaims } = verifyClientAssertion(assertion, ring, { clientId: conn.id, tokenEndpoint: endpoint, replay, now: host.now() });
  const { jkt, claims: proofClaims } = verifyDpopProof(req.headers.dpop ?? '', { method: 'POST', url: endpoint, replay, now: host.now(), allowedJkts: [used] });
  await replay.commit(host.q(), host.now());
  await host.limits.check('token.connection', conn.id);
  const requested = (form.get('scope') ?? '').split(' ').filter(Boolean);
  return issueLiveToken(host, conn, requested, jkt, Number(assertionClaims.iat), Number(proofClaims.iat));
}

/** The assertion, proof and replay commit have already succeeded; serialize signing with suspension,
 * revocation, grant changes and the kill switch. A proof from before a suspension cannot mint a new token.
 */
export async function issueLiveToken(host: ConnectHost, snapshot: Connection, requested: string[], jkt: string,
  assertionIat: number, proofIat: number) {
  return withTransaction(host.pool, async (q) => {
    // Same lock order as kill switch and activation; shared so independent token requests can proceed.
    const [installation] = await q('SELECT kill_switch FROM connect_installation WHERE id = 1 LOCK IN SHARE MODE');
    if (!installation || Number(installation.kill_switch) !== 0) {
      throw new ConnectError('kill_switch', 'Agit8or Connect is stopped on this installation', 503);
    }
    const live = await host.getConnection(snapshot.id, q, true);
    if (!live || live.state !== 'active' || live.tokensNotBefore !== snapshot.tokensNotBefore ||
        !Number.isSafeInteger(assertionIat) || !Number.isSafeInteger(proofIat) ||
        Math.min(assertionIat, proofIat, host.now()) < live.tokensNotBefore) {
      throw new ConnectError('invalid_client', 'connection inactive or assertion no longer valid', 401);
    }
    // A removed peer key cannot prove a fresh token even if it passed verification against the earlier ring.
    if (!(await host.remoteKeys(q, live.id)).has(jkt)) throw new ConnectError('invalid_client', 'invalid client key', 401);
    const allowed = snapshot.inboundScopes.filter((s) => live.inboundScopes.includes(s));
    const scopes = requested.length ? requested : allowed;
    const bad = scopes.find((s) => !allowed.includes(s));
    if (bad) throw new ConnectError('invalid_scope', `scope ${bad} is not granted`, 400);
    const keys = await loadKeys(q, host.secrets, live.id);
    const { token: at } = issueAccessToken(activeKey(keys), { issuer: host.installationId, clientId: live.id, scopes, jkt, now: host.now() });
    return { access_token: at, token_type: 'DPoP', expires_in: 300, scope: [...new Set(scopes)].sort().join(' ') };
  });
}

async function publishJwks(host: ConnectHost, connectionId: string): Promise<InboundResponse> {
  const conn = await host.getConnection(connectionId);
  if (!conn || ['revoked', 'failed'].includes(conn.state)) throw new ConnectError('not_found', 'not found', 404);
  const keys = await loadKeys(host.q(), host.secrets, conn.id);
  return json(200, endorsedJwks(activeKey(keys), publishedKeys(keys), host.installationId, conn.id, host.now()));
}

// --- protected resources --------------------------------------------------------------------------

type ResourceAuthentication = { conn: Connection; scopes: string[]; issuedAt: number };

/** Verifies a DPoP-bound token and proof, recording replay and the initial authorization snapshot. */
export async function authenticate(host: ConnectHost, req: InboundRequest): Promise<ResourceAuthentication> {
  await host.limits.ensureBelow('auth.failure.address', req.source);
  try {
    let clientId = '';
    try { clientId = String(unverifiedPayload((req.headers.authorization ?? '').split(' ')[1] ?? '').client_id ?? ''); } catch { /* refused below */ }
    const conn = clientId ? await host.getConnection(clientId) : null;
    const ring = conn && conn.state === 'active' ? verifyingKeys(await loadKeys(host.q(), host.secrets, conn.id)) : new Map();
    const replay = new RecordingReplay();
    const { claims } = authenticateResourceRequest({
      authorization: req.headers.authorization ?? '', dpop: req.headers.dpop ?? '', method: req.method, url: req.url,
      issuer: host.installationId, tokenKeysFor: (id) => (conn && id === conn.id ? ring : new Map()), replay, now: host.now(),
    });
    if (!conn || conn.state !== 'active') throw new ConnectError('invalid_token', 'connection inactive', 401);
    const issuedAt = Number(claims.iat);
    if (!Number.isFinite(issuedAt) || issuedAt < conn.tokensNotBefore) throw new ConnectError('invalid_token', 'token issued before the connection was re-keyed', 401);
    await replay.commit(host.q(), host.now());
    await host.limits.check('api.connection', conn.id);
    const scopes = String(claims.scope ?? '').split(' ').filter((s) => conn.inboundScopes.includes(s)).sort();
    return { conn, scopes, issuedAt };
  } catch (e) {
    if (e instanceof ConnectError && e.status === 401) await host.limits.hit('auth.failure.address', req.source).catch(() => undefined);
    throw e;
  }
}

/** Serialize the resource read with connection authorization and export-selection changes.
 * The proof is authenticated and its replay record committed before acquiring this lock.
 * A change while proof verification was in progress must not reveal a resource using stale grants.
 */
export async function withLiveResource<T>(host: ConnectHost, auth: ResourceAuthentication,
  read: (q: Query, conn: Connection, scopes: string[]) => Promise<T>): Promise<T> {
  return withTransaction(host.pool, async (q) => {
    const live = await host.getConnection(auth.conn.id, q, true);
    if (!live || live.state !== 'active' || !Number.isFinite(auth.issuedAt) || auth.issuedAt < live.tokensNotBefore) {
      throw new ConnectError('invalid_token', 'connection inactive or token no longer valid', 401);
    }
    // Never expand the token's scope: even a newly granted scope needs a new token.
    return read(q, live, auth.scopes.filter((s) => live.inboundScopes.includes(s)));
  });
}

async function protectedResource(host: ConnectHost, req: InboundRequest, handler: ResourceHandler | undefined): Promise<InboundResponse> {
  const auth = await authenticate(host, req);
  const tenant = req.headers['agit8or-tenant'] ?? '';
  return withLiveResource(host, auth, async (q, conn, scopes) => {
    if (req.path === `${API}/capabilities`) {
      if (!scopes.includes('connection:read')) throw new ConnectError('insufficient_scope', 'connection:read is required', 403);
      const grants = await q('SELECT remote_tenant, scopes FROM connect_tenant_grant WHERE connection_id = ? AND active = 1 ORDER BY remote_tenant', [conn.id]);
      return json(200, { connection_id: conn.id, scopes, events: host.inboundEvents, tenants: grants.map((g) => ({ tenant: g.remote_tenant, scopes: JSON.parse(g.scopes) })) });
    }
    if (req.path === `${API}/test`) {
      const out: Record<string, unknown> = { ok: true, connection_id: conn.id, scopes, protocol: 'agit8or-connect/1', time: host.now() };
      if (tenant) out.tenant = (await resolveGrant(q, conn.id, tenant)) ? 'granted' : 'tenant_not_granted';
      return json(200, out);
    }
    if (!handler) throw new ConnectError('not_found', 'not found', 404);
    const out = await handler({ host, q, conn, scopes, tenant, method: req.method });
    return json(out.status, out.body, out.headers);
  });
}

/** The live grant for (connection, the caller's tenant id), or null. Never resolves our own ids as-is. */
export async function resolveGrant(q: Query, connectionId: string, remoteTenant: string) {
  if (typeof remoteTenant !== 'string' || !/^[A-Za-z0-9._:@-]{1,128}$/.test(remoteTenant)) return null;
  const [g] = await q(`SELECT g.customer_id, g.scopes FROM connect_tenant_grant g JOIN customers c ON c.id = g.customer_id
    WHERE g.connection_id = ? AND g.remote_tenant = ? AND g.active = 1`, [connectionId, remoteTenant]);
  return g ? { customerId: Number(g.customer_id), scopes: JSON.parse(g.scopes) as string[] } : null;
}

// --- events ---------------------------------------------------------------------------------------

function validateEnvelope(env: unknown, eventId: string, sender: string, receiver: string): Record<string, any> {
  if (!env || typeof env !== 'object' || Array.isArray(env)) throw new ConnectError('invalid_request', 'event must be a JSON object');
  const e = env as Record<string, any>;
  if (e.id !== eventId) throw new ConnectError('invalid_request', 'event id does not match the signed header');
  if (e.sender !== sender) throw new ConnectError('invalid_request', 'event sender does not match the connection');
  if (typeof e.type !== 'string' || !EVENT_TYPE_RE.test(e.type)) throw new ConnectError('invalid_request', 'bad event type');
  if (typeof (e.tenant ?? '') !== 'string') throw new ConnectError('invalid_request', 'tenant must be a string');
  if (typeof (e.data ?? {}) !== 'object' || Array.isArray(e.data)) throw new ConnectError('invalid_request', 'data must be an object');
  const hops = e.hops ?? 0;
  if (!Number.isInteger(hops) || hops < 0) throw new ConnectError('invalid_request', 'hops must be a non-negative integer');
  return { ...e, loop: e.origin === receiver || hops >= MAX_HOPS };
}

async function receiveEvent(host: ConnectHost, req: InboundRequest): Promise<InboundResponse> {
  const cid = header(req.headers, 'Agit8or-Connection');
  await host.limits.ensureBelow('signature.invalid', cid, req.source);
  const conn = await host.getConnection(cid);
  try {
    if (!conn || conn.state !== 'active') throw new ConnectError('invalid_signature', 'unknown connection', 401);
    let ring = await host.remoteKeys(host.q(), conn.id);
    if (!ring.has(header(req.headers, 'Agit8or-Key-Id')) || host.now() >= conn.remoteKeysExpireAt) {
      await refreshRemoteKeys(host, conn).catch(() => undefined);
      ring = await host.remoteKeys(host.q(), conn.id);
    }
    const { eventId } = verifyEvent(req.headers, req.body, ring, { sender: conn.remoteInstallation, receiver: host.installationId, connectionId: conn.id, now: host.now() });
    return await acceptEvent(host, conn, eventId, req.body);
  } catch (e) {
    if (e instanceof ConnectError && e.status === 401) await host.limits.hit('signature.invalid', cid, req.source).catch(() => undefined);
    throw e;
  }
}

async function acceptEvent(host: ConnectHost, conn: Connection, eventId: string, body: Buffer): Promise<InboundResponse> {
  const env = validateEnvelope(parseBody(body), eventId, conn.remoteInstallation, host.installationId);
  const connectionEvent = isConnectionEvent(env);
  // This is the sole application event implemented by St0r. New types need explicit dispatch as well as
  // registration, advertised capability, connection scope, tenant grant and the handler's own route approval.
  const handler = env.type === 'clientst0r.ticket.status' ? host.eventHandlers.get('clientst0r.ticket.status') : undefined;
  if (!connectionEvent && (!host.inboundEvents.includes(env.type) || !handler)) {
    throw new ConnectError('event_type_not_allowed', `event type ${env.type} is not allowed`, 403);
  }
  return withTransaction(host.pool, async (q) => {
    const locked = await host.requireConnection(conn.id, q, true);
    if (locked.state !== 'active') throw new ConnectError('invalid_signature', 'unknown connection', 401);
    // Authorize under the same lock as grant changes, before recording any receipt (including duplicates or loops).
    if (!connectionEvent) await authorizeEvent(q, locked, env.tenant);
    const [seen] = await q('SELECT outcome FROM connect_inbound_event WHERE connection_id = ? AND event_id = ? FOR UPDATE', [conn.id, eventId]);
    if (seen) return json(200, { status: 'duplicate', id: eventId });
    let outcome = 'accepted';
    if (env.loop) outcome = 'ignored_loop';
    else if (connectionEvent && env.type === 'connect.connection.revoked') outcome = await peerRevoked(host, q, conn);
    else if (!connectionEvent && handler) outcome = await handler({ host, q, conn: locked, envelope: env });
    await q('INSERT INTO connect_inbound_event (connection_id, event_id, event_type, tenant, outcome, received_at) VALUES (?, ?, ?, ?, ?, ?)',
      [conn.id, eventId, env.type, String(env.tenant ?? '').slice(0, 128), outcome.slice(0, 16), host.now()]);
    await host.updateConnection(q, conn.id, { last_success_at: host.now() });
    await appendAudit(q, { op: 'event.receive', connection: conn.id, event_type: env.type, result: outcome });
    return json(200, { status: outcome === 'ignored_loop' ? 'ignored_loop' : 'accepted', id: eventId });
  });
}

async function authorizeEvent(q: Query, conn: Connection, tenant: string): Promise<void> {
  if (!conn.inboundScopes.includes('events:publish')) throw new ConnectError('insufficient_scope', 'events:publish is required', 403);
  const grant = await resolveGrant(q, conn.id, tenant);
  if (!grant) throw new ConnectError('tenant_not_granted', 'tenant not granted', 403);
  if (!grant.scopes.includes('events:publish')) throw new ConnectError('insufficient_scope', 'events:publish is not granted for this customer', 403);
}

/** connect.connection.revoked from the peer revokes our side too; records are kept. */
async function peerRevoked(host: ConnectHost, q: Query, conn: Connection): Promise<string> {
  await host.updateConnection(q, conn.id, { state: 'revoked', revoked_at: host.now(), tokens_not_before: host.now() + 1 });
  await q("UPDATE connect_key SET state = 'retired', private_key_enc = NULL WHERE connection_id = ?", [conn.id]);
  await q('UPDATE connect_tenant_grant SET active = 0 WHERE connection_id = ?', [conn.id]);
  host.tokenCache.delete(conn.id);
  return 'accepted';
}
