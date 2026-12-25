// Administrator actions on Connect connections: invitations, pairing with a code, approval on either side, test,
// pause and resume, key rotation, disconnect, revoke and the kill switch. Every approval needs an administrator
// who re-authenticated within REAUTH_MAX_AGE; routes.ts checks it before calling these.
import { randomUUID } from 'node:crypto';
import {
  ConnectError, buildPairingResult, generateCode, hashCode,
} from '../vendor/agit8or-connect/typescript/src/index.ts';
import { classifyAddress } from '../vendor/agit8or-connect/typescript/src/addresses.ts';
import { defaultResolver } from '../vendor/agit8or-connect/typescript/src/transport.ts';
import { newDestination, normalizeHost, type ApprovedAddress } from '../vendor/agit8or-connect/typescript/src/destinations.ts';
import { type Connection, type ConnectHost } from './host.js';
import { activeKey, loadKeys, wipeKeys } from './keys.js';
import { appendAudit, MariaDestinationStore } from './stores.js';
import { withTransaction, type Query } from './db.js';
import { callPeer, checkedDiscoveryUrl, discoverPeer, envelope, getToken, pollPairing, rotateKeys, sendEvent, startPairing } from './outbound.js';

export const INVITATION_TTL = 600;

const TENANT_RE = /^[A-Za-z0-9._:@-]{1,128}$/;

export interface GrantInput { remote_tenant: string; customer_id: number; scopes: string[] }
export interface DestinationInput { addresses: { net: string; private?: boolean }[]; caPem?: string }

/** Our tenant id for a customer, as peers see it. Customer ids are never reused (InnoDB keeps AUTO_INCREMENT). */
export const tenantIdOf = (customerId: number) => `st0r-customer-${customerId}`;

/** No control characters (code points below 0x20 and DEL). */
const hasControl = (s: string) => [...s].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);

function checkName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n || [...n].length > 100 || hasControl(n)) throw new ConnectError('invalid_request', 'name must be 1-100 characters without control characters');
  return n;
}

// --- destinations ---------------------------------------------------------------------------------

/** What the peer's host name resolves to now, for the administrator to approve. Nothing is contacted. */
export async function previewDestination(host: ConnectHost, base: string) {
  const url = new URL(checkedDiscoveryUrl(base));
  const name = normalizeHost(url.hostname);
  const resolver = host.transportOptions.resolver ?? defaultResolver;
  const addresses = await resolver(name).catch(() => [] as string[]);
  return {
    host: name, port: url.port ? Number(url.port) : 443, discoveryUrl: url.toString(),
    addresses: addresses.slice(0, 16).map((a) => {
      const c = classifyAddress(a);
      return { address: c.address, net: `${c.address}/${c.address.includes(':') ? 128 : 32}`, category: c.category, private: c.private, refused: c.refused };
    }),
  };
}

async function saveDestination(q: Query, host: ConnectHost, connectionId: string, url: string, d: DestinationInput, adminId: number, expected = '') {
  const u = new URL(url);
  if (!Array.isArray(d.addresses) || !d.addresses.length) throw new ConnectError('invalid_destination', 'approve at least one address', 400);
  const approved: ApprovedAddress[] = d.addresses.map((a) => ({ net: String(a.net), private: a.private === true }));
  const dest = newDestination(connectionId, u.hostname, u.port ? Number(u.port) : 443, approved, {
    caPem: d.caPem || undefined, approvedBy: [`user:${adminId}`], expectedInstallationId: expected, now: host.now(),
  });
  await MariaDestinationStore.put(q, dest);
}

// --- responder: invitations and approval ----------------------------------------------------------

export async function createInvitation(host: ConnectHost, adminId: number, name: string) {
  const code = generateCode();
  const expiresAt = host.now() + INVITATION_TTL;
  await withTransaction(host.pool, async (q) => {
    await q('INSERT INTO connect_invitation (code_hash, name, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
      [hashCode(code, host.secrets.pepper), checkName(name), expiresAt, adminId, host.now()]);
    await appendAudit(q, { op: 'invitation.create', actor: adminId, expires_at: expiresAt });
  });
  return { code, expiresAt };
}

function checkScopes(host: ConnectHost, scopes: unknown, allowed: string[]): string[] {
  if (!Array.isArray(scopes) || !scopes.every((s) => typeof s === 'string')) throw new ConnectError('invalid_request', 'scopes must be a list');
  const catalog = host.catalog();
  for (const s of scopes as string[]) {
    const def = catalog.get(s);
    if (!def || def.available === false) throw new ConnectError('invalid_scope', `${s} is not offered by this installation`, 400);
    if (def.risk === 'high_risk' || def.risk === 'admin') throw new ConnectError('invalid_scope', `${s} needs a second administrator, which St0r does not offer`, 400);
    if (!allowed.includes(s)) throw new ConnectError('invalid_scope', `the peer did not ask for ${s}`, 400);
  }
  return [...new Set(scopes as string[])].sort();
}

async function checkGrants(q: Query, grants: unknown, scopes: string[]): Promise<GrantInput[]> {
  if (!Array.isArray(grants) || grants.length > 500) throw new ConnectError('invalid_request', 'at most 500 customer mappings');
  const out: GrantInput[] = [];
  for (const g of grants as any[]) {
    const id = Number(g?.customer_id);
    if (!TENANT_RE.test(String(g?.remote_tenant ?? '')) || !Number.isSafeInteger(id) || id < 1) throw new ConnectError('invalid_request', 'invalid customer mapping');
    const s = Array.isArray(g.scopes) ? [...new Set(g.scopes.map(String))] as string[] : [];
    if (s.some((x) => !scopes.includes(x))) throw new ConnectError('invalid_scope', 'a customer mapping cannot have a scope the connection lacks', 400);
    const [c] = await q('SELECT id FROM customers WHERE id = ? FOR UPDATE', [id]);
    if (!c) throw new ConnectError('invalid_request', `customer ${id} does not exist`);
    out.push({ remote_tenant: String(g.remote_tenant), customer_id: id, scopes: s.sort() });
  }
  if (new Set(out.map((g) => g.remote_tenant)).size !== out.length || new Set(out.map((g) => g.customer_id)).size !== out.length) {
    throw new ConnectError('invalid_request', 'each customer and each peer tenant can be mapped once');
  }
  return out;
}

async function writeGrants(host: ConnectHost, q: Query, connId: string, grants: GrantInput[], adminId: number) {
  for (const g of grants) {
    await q(`INSERT INTO connect_tenant_grant (connection_id, remote_tenant, customer_id, scopes, active, created_by, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)
      ON DUPLICATE KEY UPDATE customer_id = VALUES(customer_id), scopes = VALUES(scopes), active = 1`,
    [connId, g.remote_tenant, g.customer_id, JSON.stringify(g.scopes), adminId, host.now()]);
  }
}

// Activations and the kill switch share the installation lock, before any connection lock.
async function requireActivationAllowed(q: Query): Promise<void> {
  const [installation] = await q('SELECT kill_switch FROM connect_installation WHERE id = 1 FOR UPDATE');
  if (!installation || Number(installation.kill_switch) !== 0) {
    throw new ConnectError('kill_switch', 'release the kill switch first', 503);
  }
}

export interface ResponderDecision { scopes: string[]; grants: GrantInput[]; requestedScopes: string[]; destination: DestinationInput }

/** The responder's administrator approves: discovery of the initiator (only now), grants and the signed result. */
export async function approveRequest(host: ConnectHost, conn: Connection, adminId: number, d: ResponderDecision): Promise<Connection> {
  if (conn.role !== 'responder' || conn.state !== 'awaiting_local_approval') throw new ConnectError('invalid_transition', 'nothing to approve', 409);
  if (await host.killSwitch()) throw new ConnectError('kill_switch', 'approvals are blocked while the kill switch is engaged', 503);
  const scopes = checkScopes(host, d.scopes, conn.peerRequestedScopes);
  await withTransaction(host.pool, (q) => saveDestination(q, host, conn.id, conn.discoveryUrl, d.destination, adminId, conn.remoteInstallation));
  const { info, negotiated, certificate } = await discoverPeer(host, conn.id, conn.discoveryUrl);
  if (info.installationId !== conn.remoteInstallation) throw new ConnectError('identity_mismatch', 'the initiator discovery identity does not match the pairing request', 403);
  const requested = Array.isArray(d.requestedScopes) ? [...new Set(d.requestedScopes.map(String))].sort() : [];
  const missing = requested.find((s) => !info.catalog.get(s) || info.catalog.get(s)?.available === false);
  if (missing) throw new ConnectError('invalid_scope', `the peer does not offer ${missing}`, 400);
  return withTransaction(host.pool, async (q) => {
    await requireActivationAllowed(q);
    const locked = await host.requireConnection(conn.id, q, true);
    if (locked.state !== 'awaiting_local_approval') throw new ConnectError('invalid_transition', 'already decided', 409);
    const grants = await checkGrants(q, d.grants, scopes);
    await writeGrants(host, q, conn.id, grants, adminId);
    const labels = await q('SELECT id, name FROM customers WHERE id IN (?)', [grants.length ? grants.map((g) => g.customer_id) : [0]]);
    const label = new Map(labels.map((r) => [Number(r.id), String(r.name)]));
    const keys = await loadKeys(q, host.secrets, conn.id);
    const result = buildPairingResult(activeKey(keys), {
      responderInstallation: host.installationId, initiatorInstallation: conn.remoteInstallation, requestId: String(conn.requestId),
      requestJti: conn.requestJti, status: 'approved', connectionId: conn.id, grantedScopes: scopes, requestedScopes: requested, endpoints: host.endpoints(),
      tenantGrants: grants.map((g) => ({ tenant: tenantIdOf(g.customer_id), label: (label.get(g.customer_id) ?? '').slice(0, 200), remote_tenant: g.remote_tenant, scopes: g.scopes })),
      now: host.now(),
    });
    await host.updateConnection(q, conn.id, {
      state: 'active', inbound_scopes: scopes, outbound_scopes: requested, requested_scopes: requested, result_jws: result,
      remote_endpoints: info.endpoints, negotiated, remote_version: info.appVersion, remote_display_name: info.displayName,
      approved_by: adminId, approved_at: host.now(), certificate,
    });
    await appendAudit(q, { op: 'pairing.approve', connection: conn.id, actor: adminId, scopes, grants: grants.length, requested });
    return host.requireConnection(conn.id, q);
  });
}

export async function rejectRequest(host: ConnectHost, conn: Connection, adminId: number): Promise<void> {
  if (conn.role !== 'responder' || conn.state !== 'awaiting_local_approval') throw new ConnectError('invalid_transition', 'nothing to reject', 409);
  await withTransaction(host.pool, async (q) => {
    const locked = await host.requireConnection(conn.id, q, true);
    if (locked.state !== 'awaiting_local_approval') throw new ConnectError('invalid_transition', 'already decided', 409);
    const keys = await loadKeys(q, host.secrets, conn.id);
    const result = buildPairingResult(activeKey(keys), {
      responderInstallation: host.installationId, initiatorInstallation: conn.remoteInstallation, requestId: String(conn.requestId),
      requestJti: conn.requestJti, status: 'rejected', connectionId: conn.id, now: host.now(),
    });
    // The result stays readable by the initiator's poll; the keys that could act on it are wiped.
    await host.updateConnection(q, conn.id, { state: 'failed', result_jws: result, last_error: 'rejected', last_error_at: host.now() });
    await wipeKeys(q, conn.id);
    await appendAudit(q, { op: 'pairing.reject', connection: conn.id, actor: adminId });
  });
}

// --- initiator: pairing with a code and the final approval ----------------------------------------

export interface PairInput { name: string; base: string; code: string; requestedScopes: string[]; destination: DestinationInput }

export async function pairWithCode(host: ConnectHost, adminId: number, input: PairInput): Promise<Connection> {
  if (await host.killSwitch()) throw new ConnectError('kill_switch', 'pairing is blocked while the kill switch is engaged', 503);
  const name = checkName(input.name);
  const url = checkedDiscoveryUrl(input.base);
  const id = randomUUID();
  await withTransaction(host.pool, async (q) => {
    await requireActivationAllowed(q);
    await q(`INSERT INTO connect_connection (id, name, role, state, remote_installation, remote_base, discovery_url, remote_endpoints, negotiated,
      inbound_scopes, outbound_scopes, requested_scopes, peer_requested_scopes, proposed_tenants, created_by, created_at, updated_at)
      VALUES (?, ?, 'initiator', 'pending_pairing', ?, ?, ?, '{}', '{}', '[]', '[]', '[]', '[]', '[]', ?, ?, ?)`,
    [id, name, `pending:${id}`, new URL(url).origin, url, adminId, host.now(), host.now()]);
    await saveDestination(q, host, id, url, input.destination, adminId);
  });
  const conn = await host.requireConnection(id);
  try {
    const scopes = Array.isArray(input.requestedScopes) ? [...new Set(input.requestedScopes.map(String))].sort() : [];
    return await startPairing(host, conn, { name, base: url, code: String(input.code ?? ''), requestedScopes: scopes, adminId });
  } catch (e) {
    await withTransaction(host.pool, async (q) => {
      // A failed in-flight pairing request must not overwrite an administrator's revocation or later decision.
      const live = await host.getConnection(id, q, true);
      if (!live || live.state !== 'pending_pairing') return;
      await host.updateConnection(q, id, { state: 'failed', last_error: e instanceof ConnectError ? e.code : 'internal_error', last_error_at: host.now() });
      await wipeKeys(q, id);
      await appendAudit(q, { op: 'pairing.start', connection: id, actor: adminId, result: 'failed', error_code: e instanceof ConnectError ? e.code : 'error' });
    });
    throw e;
  }
}

export const poll = pollPairing;

/** The initiator's administrator approves what the responder asked to do here, and maps customers. */
export async function acceptPairing(host: ConnectHost, conn: Connection, adminId: number, d: { scopes: string[]; grants: GrantInput[] }): Promise<Connection> {
  if (conn.role !== 'initiator' || conn.state !== 'awaiting_local_approval') throw new ConnectError('invalid_transition', 'nothing to approve', 409);
  if (await host.killSwitch()) throw new ConnectError('kill_switch', 'approvals are blocked while the kill switch is engaged', 503);
  const scopes = checkScopes(host, d.scopes, conn.peerRequestedScopes);
  return withTransaction(host.pool, async (q) => {
    await requireActivationAllowed(q);
    const locked = await host.requireConnection(conn.id, q, true);
    if (locked.state !== 'awaiting_local_approval') throw new ConnectError('invalid_transition', 'already decided', 409);
    const grants = await checkGrants(q, d.grants, scopes);
    await writeGrants(host, q, conn.id, grants, adminId);
    await host.updateConnection(q, conn.id, { state: 'active', inbound_scopes: scopes, approved_by: adminId, approved_at: host.now() });
    await appendAudit(q, { op: 'pairing.accept', connection: conn.id, actor: adminId, scopes, grants: grants.length });
    return host.requireConnection(conn.id, q);
  });
}

// --- operation ------------------------------------------------------------------------------------

export async function setGrants(host: ConnectHost, conn: Connection, adminId: number, grants: GrantInput[]): Promise<void> {
  await withTransaction(host.pool, async (q) => {
    // Share the connection lock with event receipt, route approval and revocation.
    const locked = await host.requireConnection(conn.id, q, true);
    if (locked.state !== 'active' && locked.state !== 'suspended') throw new ConnectError('invalid_transition', 'the connection is not active', 409);
    const checked = await checkGrants(q, grants, locked.inboundScopes);
    await q('UPDATE connect_tenant_grant SET active = 0 WHERE connection_id = ?', [conn.id]);
    await q('DELETE FROM connect_tenant_grant WHERE connection_id = ? AND active = 0', [conn.id]);
    await writeGrants(host, q, conn.id, checked, adminId);
    await appendAudit(q, { op: 'grants.set', connection: conn.id, actor: adminId, grants: checked.length });
  });
}

export async function suspend(host: ConnectHost, conn: Connection, adminId: number | 'kill_switch'): Promise<void> {
  await withTransaction(host.pool, async (q) => {
    const locked = await host.requireConnection(conn.id, q, true);
    if (locked.state !== 'active') throw new ConnectError('invalid_transition', 'only an active connection can be paused', 409);
    await host.updateConnection(q, conn.id, { state: 'suspended', tokens_not_before: host.now() + 1 });
    await appendAudit(q, { op: 'connection.suspend', connection: conn.id, actor: adminId });
  });
  host.tokenCache.delete(conn.id);
}

export async function resume(host: ConnectHost, conn: Connection, adminId: number): Promise<void> {
  if (conn.state !== 'suspended') throw new ConnectError('invalid_transition', 'only a paused connection can be resumed', 409);
  if (await host.killSwitch()) throw new ConnectError('kill_switch', 'release the kill switch first', 503);
  // A suspension sets tokens_not_before one second ahead (seconds resolution, so tokens from that second die too).
  // Resuming before it passes would leave new tokens refused until then: wait it out (at most about a second).
  for (let i = 0; i < 25 && host.now() < conn.tokensNotBefore; i++) await new Promise((r) => setTimeout(r, 100));
  await withTransaction(host.pool, async (q) => {
    await requireActivationAllowed(q);
    const locked = await host.requireConnection(conn.id, q, true);
    if (locked.state !== 'suspended' || host.now() < locked.tokensNotBefore) {
      throw new ConnectError('invalid_transition', 'the connection changed; refresh before resuming', 409);
    }
    await host.updateConnection(q, conn.id, { state: 'active' });
    await appendAudit(q, { op: 'connection.resume', connection: conn.id, actor: adminId });
  });
}

/** Immediately: revoked, keys wiped, grants inactive. Customers, links and the audit history are kept. */
export async function revoke(host: ConnectHost, conn: Connection, adminId: number, notifyPeer: boolean): Promise<{ peerNotified: boolean }> {
  if (conn.state === 'revoked') return { peerNotified: false };
  let peerNotified = false;
  if (notifyPeer && conn.state === 'active') {
    try {
      const r = await sendEvent(host, conn, envelope(host, 'connect.connection.revoked', '', {}));
      peerNotified = r.status >= 200 && r.status < 300;
    } catch { /* best effort: revoke anyway */ }
  }
  await withTransaction(host.pool, async (q) => {
    await host.updateConnection(q, conn.id, { state: 'revoked', revoked_at: host.now(), tokens_not_before: host.now() + 1 });
    await wipeKeys(q, conn.id);
    await q('UPDATE connect_tenant_grant SET active = 0 WHERE connection_id = ?', [conn.id]);
    await appendAudit(q, { op: notifyPeer ? 'connection.disconnect' : 'connection.revoke', connection: conn.id, actor: adminId, peer_notified: peerNotified });
  });
  host.tokenCache.delete(conn.id);
  return { peerNotified };
}

/** Engaging suspends every active connection; releasing resumes nothing (PROTOCOL.md §12). */
export async function setKillSwitch(host: ConnectHost, engaged: boolean, actor: number | 'cli'): Promise<void> {
  await withTransaction(host.pool, async (q) => {
    await q('UPDATE connect_installation SET kill_switch = ?, kill_switch_at = ? WHERE id = 1', [engaged ? 1 : 0, host.now()]);
    if (engaged) await q("UPDATE connect_connection SET state = 'suspended', tokens_not_before = ?, updated_at = ? WHERE state = 'active'", [host.now() + 1, host.now()]);
    await appendAudit(q, { op: engaged ? 'kill_switch.engage' : 'kill_switch.release', actor });
  });
  if (engaged) host.tokenCache.clear();
}

export async function rotate(host: ConnectHost, conn: Connection, adminId: number): Promise<boolean> {
  if (conn.state !== 'active') throw new ConnectError('invalid_transition', 'only an active connection can rotate keys', 409);
  const ok = await rotateKeys(host, conn);
  await host.audit({ op: 'key.rotate.request', connection: conn.id, actor: adminId, result: ok ? 'ok' : 'failed' });
  return ok;
}

type Step = { step: string; ok: boolean; detail?: string };

/** The five checks of PROTOCOL.md §10, each reported pass or fail. */
export async function testConnection(host: ConnectHost, conn: Connection, adminId: number): Promise<Step[]> {
  const steps: Step[] = [];
  const run = async (step: string, fn: () => Promise<string | void>) => {
    try { steps.push({ step, ok: true, detail: (await fn()) || undefined }); return true; } catch (e) {
      steps.push({ step, ok: false, detail: e instanceof ConnectError ? e.code : 'error' });
      return false;
    }
  };
  const live = conn.state === 'active';
  await run('discovery', async () => {
    const { info } = await discoverPeer(host, conn.id, conn.discoveryUrl || conn.remoteBase);
    if (info.installationId !== conn.remoteInstallation) throw new ConnectError('identity_changed', '', 403);
    return info.appVersion;
  });
  if (live && await run('authentication', async () => { await getToken(host, conn); })) {
    await run('permissions', async () => {
      const { scope } = await getToken(host, conn);
      const granted = scope.split(' ');
      const missing = conn.outboundScopes.filter((s) => !granted.includes(s));
      if (missing.length) throw new ConnectError('scope_withdrawn', missing.join(' '), 403);
      return scope;
    });
    if (conn.outboundScopes.includes('connection:read')) {
      await run('customer_mapping', async () => {
        const r = await callPeer(host, conn, 'GET', conn.remoteEndpoints.capabilities);
        if (r.status !== 200) throw new ConnectError(String(r.body?.error?.code ?? 'capabilities_failed'), '', r.status);
        return `${Array.isArray(r.body.tenants) ? r.body.tenants.length : 0} customers`;
      });
    }
    await run('event_delivery', async () => {
      const r = await sendEvent(host, conn, envelope(host, 'connect.test', '', {}));
      if (r.status !== 200) throw new ConnectError(String(r.body?.error?.code ?? 'event_refused'), '', r.status);
    });
  }
  const ok = steps.every((s) => s.ok);
  await withTransaction(host.pool, async (q) => {
    await host.updateConnection(q, conn.id, { last_test_at: host.now(), last_test_result: steps, ...(ok ? { last_success_at: host.now() } : {}) });
    await appendAudit(q, { op: 'connection.test', connection: conn.id, actor: adminId, result: ok ? 'pass' : 'fail' });
  });
  return steps;
}
