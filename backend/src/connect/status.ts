// st0r-clientst0r/1 (roadmap INTG-4): backup alerts and backup health sent to a connected ClientSt0r, and ticket
// status received back, within what catalog 0.4.0 defines (docs/profiles/MSP_INTEROP.md, HOST_SYNC.md):
//   - st0r.backup.health/1 per backup client: current | overdue | failed | unknown, sent when it changes;
//   - st0r.alert/1 (alert.raised / .updated / .resolved) per incident: backup_failed or backup_stale, one stable
//     incident id per episode, one revision sequence across raised, updated and resolved;
//   - msp.ticket/1 (clientst0r.ticket.status) recorded on the incident it names.
// Only for customers mapped on the connection and event types an administrator approved for it. Payloads carry
// identifiers and states only. Received events never change a backup, a policy or a health state: a closed ticket
// does not resolve an incident; only St0r's own next check does.
import { randomUUID } from 'node:crypto';
import { ConnectError, canonicalJson } from '../vendor/agit8or-connect/typescript/src/index.ts';
import { applySync, prepareSync, syncRoutes } from '../vendor/agit8or-connect/typescript/src/sync.ts';
import { evaluateRules, type AlertRule } from '../services/alertRules.js';
import type { Connection, ConnectHost, EventHandler } from './host.js';
import { withTransaction, type Query } from './db.js';
import { appendAudit } from './stores.js';
import { envelope, sendEvent, type Envelope } from './outbound.js';
import { resolveGrant } from './inbound.js';
import { tenantIdOf } from './lifecycle.js';

export const PROFILE = 'st0r-clientst0r';
export const PROFILE_ID = 'st0r-clientst0r/1';
export const TICKET_STATUS = 'clientst0r.ticket.status';
/** The UrBackup server St0r itself manages (customer_clients.server_id). Remote servers are not reported yet. */
export const LOCAL_SERVER_ID = 1;
/** Backup health is checked every 5 minutes; a full snapshot is re-sent daily (the spec's defaults). */
export const HEALTH_INTERVAL = 300;
export const RECONCILE_INTERVAL = 86400;
export const MAX_ATTEMPTS = 10;
/** Backpressure: above this many undelivered events on one connection, health snapshots wait (alerts never do). */
export const MAX_PENDING = 10000;
const BATCH = 100;

type Health = 'current' | 'overdue' | 'failed' | 'unknown';
type Condition = 'backup_failed' | 'backup_stale';
type Severity = 'info' | 'warning' | 'critical';

/** What St0r knows about one UrBackup client (UrBackupService.getClients(), times in ms). */
export interface ClientSnapshot {
  id: number; name: string; disabled?: boolean; file_backups_disabled?: boolean; image_backups_disabled?: boolean;
  file_ok?: boolean; image_ok?: boolean; lastbackup?: number | null; lastbackup_image?: number | null;
}
export interface StatusSource { clients(): Promise<ClientSnapshot[]>; rules(): Promise<AlertRule[]> }

/**
 * Health and open conditions of one client from the Alerts page's own rules (thresholds and on/off), so St0r and
 * ClientSt0r never disagree about what counts as failed or stale. Null for a client that is paused or has no
 * backup type enabled: nothing is reported for it.
 */
export function classify(c: ClientSnapshot, rules: AlertRule[], nowMs: number): { health: Health; conditions: Map<Condition, Severity> } | null {
  if (c.disabled || (c.file_backups_disabled && c.image_backups_disabled)) return null;
  const relevant = rules.filter((r) => r.type === 'backup_failure' || r.type === 'backup_old');
  const conditions = new Map<Condition, Severity>();
  for (const a of evaluateRules(relevant, [c], null, nowMs)) {
    if (a.type === 'backup_failure') conditions.set('backup_failed', 'critical');
    if (a.type === 'backup_old') conditions.set('backup_stale', 'warning');
  }
  const hasBackup = (!c.file_backups_disabled && typeof c.lastbackup === 'number') || (!c.image_backups_disabled && typeof c.lastbackup_image === 'number');
  const health: Health = conditions.has('backup_failed') ? 'failed' : conditions.has('backup_stale') ? 'overdue' : hasBackup ? 'current' : 'unknown';
  return { health, conditions };
}

export const assetIdOf = (serverId: number, clientId: number) => `st0r:${serverId}:${clientId}`;

/** Event types the profile allows between St0r and ClientSt0r on this connection (negotiated), per direction. */
export function profileRoutes(host: ConnectHost, conn: Connection): { out: string[]; in: string[] } {
  if (!host.profiles) return { out: [], in: [] };
  const rows = syncRoutes(host.profiles, 'st0r', conn.remoteAppType, conn.negotiated).filter((r) => r.profile === PROFILE_ID);
  return { out: rows.filter((r) => r.direction === 'out').map((r) => r.type), in: rows.filter((r) => r.direction === 'in').map((r) => r.type) };
}

export async function approvedRoutes(q: Query, connId: string, direction: 'in' | 'out'): Promise<Set<string>> {
  const rows = await q('SELECT event_type FROM connect_route WHERE connection_id = ? AND direction = ?', [connId, direction]);
  return new Set(rows.map((r) => String(r.event_type)));
}

/** Replaces the approved event types of one connection (re-authenticated administrator). */
export async function setRoutes(host: ConnectHost, connId: string, adminId: number, input: { out?: unknown; in?: unknown }) {
  return withTransaction(host.pool, async (q) => {
    const conn = await host.requireConnection(connId, q, true);
    if (['revoked', 'failed'].includes(conn.state)) throw new ConnectError('connection_inactive', 'the connection has ended', 409);
    const allowed = profileRoutes(host, conn);
    const pick = (v: unknown, dir: 'in' | 'out') => {
      if (v === undefined) return [];
      if (!Array.isArray(v) || v.some((t) => typeof t !== 'string')) throw new ConnectError('invalid_request', `${dir} must be a list of event types`);
      const bad = v.find((t) => !allowed[dir].includes(t));
      if (bad) throw new ConnectError('invalid_request', `${bad} is not a negotiated ${dir === 'out' ? 'outbound' : 'inbound'} event type on this connection`);
      return [...new Set(v as string[])].sort();
    };
    const out = pick(input.out, 'out');
    const inbound = pick(input.in, 'in');
    await q('DELETE FROM connect_route WHERE connection_id = ?', [connId]);
    for (const [dir, list] of [['out', out], ['in', inbound]] as const) {
      for (const t of list) await q('INSERT INTO connect_route (connection_id, direction, event_type, approved_by, approved_at) VALUES (?, ?, ?, ?, ?)', [connId, dir, t, adminId, host.now()]);
    }
    await appendAudit(q, { op: 'routes.set', connection_id: connId, actor: adminId, out, in: inbound });
    return { out, in: inbound };
  });
}

const usable = (conn: Connection) => conn.state === 'active' && conn.negotiated[PROFILE] === 1 && conn.outboundScopes.includes('events:publish');

// --- outbox ---------------------------------------------------------------------------------------

/** Validates the data strictly against the catalog schema and queues the event in the caller's transaction. */
async function enqueue(host: ConnectHost, q: Query, conn: Connection, type: string, customerId: number, assignmentId: number, subject: string, data: Record<string, unknown>) {
  const errors = host.profiles ? host.profiles.validateEventData(PROFILE_ID, type, data) : ['no catalog'];
  if (errors.length) throw new Error(`St0r built an invalid ${type}: ${errors.join('; ')}`);
  const env = envelope(host, type, tenantIdOf(customerId), data, randomUUID(), host.now());
  await q(`INSERT INTO connect_outbox (connection_id, event_id, event_type, subject, envelope, next_attempt_at, created_at, assignment_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [conn.id, env.id, type, subject, canonicalJson(env), host.now(), host.now(), assignmentId]);
}

async function pendingCount(q: Query, connId: string): Promise<number> {
  const [r] = await q("SELECT COUNT(*) AS n FROM connect_outbox WHERE connection_id = ? AND state = 'pending'", [connId]);
  return Number(r.n);
}

function healthData(asset: string, revision: number, state: string, observedAt: number) {
  return { schema: 'st0r.backup.health/1', revision, observed_at: observedAt, asset_id: asset, state };
}
function alertData(inc: Record<string, any>) {
  return { schema: 'st0r.alert/1', revision: Number(inc.revision), observed_at: Number(inc.updated_at), incident_id: inc.incident_id, asset_id: inc.asset_id, severity: inc.severity, condition: inc.condition };
}
const alertType = (inc: Record<string, any>) => (inc.state === 'resolved' ? 'alert.resolved' : Number(inc.revision) === 1 ? 'alert.raised' : 'alert.updated');

/** A health snapshot supersedes any older one still waiting for the same asset (coalescing). */
async function enqueueHealth(host: ConnectHost, q: Query, conn: Connection, customerId: number, assignmentId: number, asset: string, revision: number, state: string, observedAt: number) {
  await q("DELETE FROM connect_outbox WHERE connection_id = ? AND subject = ? AND event_type = 'st0r.backup.health' AND state = 'pending' AND attempts = 0", [conn.id, asset]);
  if (await pendingCount(q, conn.id) >= MAX_PENDING) return false;
  await enqueue(host, q, conn, 'st0r.backup.health', customerId, assignmentId, asset, healthData(asset, revision, state, observedAt));
  return true;
}

// --- collection -----------------------------------------------------------------------------------

export interface CollectResult { connections: number; assets: number; queued: number; skipped?: string }

/**
 * One health check: reads UrBackup once, then for every connection that negotiated the profile updates its assets
 * and incidents and queues the events, each connection in one transaction. If UrBackup cannot be read nothing
 * changes: missing data is never taken as recovery.
 */
export async function collect(host: ConnectHost, source: StatusSource, o: { reconcile?: boolean } = {}): Promise<CollectResult> {
  const conns = (await host.listConnections()).filter(usable);
  const result: CollectResult = { connections: 0, assets: 0, queued: 0 };
  if (!conns.length || await host.killSwitch()) return result;
  let clients: ClientSnapshot[];
  let rules: AlertRule[];
  try {
    [clients, rules] = await Promise.all([source.clients(), source.rules()]);
  } catch {
    return { ...result, skipped: 'urbackup_unavailable' };
  }
  const nowMs = host.now() * 1000;
  const byName = new Map(clients.map((c) => [c.name, c]));
  for (const c of conns) {
    const r = await withTransaction(host.pool, (q) => collectConnection(host, q, c.id, byName, rules, nowMs, !!o.reconcile));
    if (r) { result.connections++; result.assets += r.assets; result.queued += r.queued; }
  }
  return result;
}

async function collectConnection(host: ConnectHost, q: Query, connId: string, byName: Map<string, ClientSnapshot>,
  rules: AlertRule[], nowMs: number, reconcile: boolean): Promise<{ assets: number; queued: number } | null> {
  // The UrBackup snapshot is read before the transaction, but local authorization is not: serialize
  // against kill-switch, grant and customer mapping edits before queuing anything.
  const [installation] = await q('SELECT kill_switch FROM connect_installation WHERE id = 1 LOCK IN SHARE MODE');
  if (!installation || Number(installation.kill_switch) !== 0) return null;
  const conn = await host.getConnection(connId, q, true);
  if (!conn || !usable(conn)) return null;
  const routes = await approvedRoutes(q, conn.id, 'out');
  if (!routes.size) return null;
  const grants = new Set((await q('SELECT customer_id FROM connect_tenant_grant WHERE connection_id = ? AND active = 1', [conn.id])).map((g) => Number(g.customer_id)));
  if (!grants.size) return null;
  const mapped = await q(`SELECT cc.id AS assignment_id, cc.customer_id, cc.client_name, cc.client_id FROM customer_clients cc
    JOIN customers c ON c.id = cc.customer_id AND c.is_active = 1
    JOIN connect_tenant_grant g ON g.connection_id = ? AND g.customer_id = cc.customer_id AND g.active = 1
    WHERE cc.server_id = ? LOCK IN SHARE MODE`, [conn.id, LOCAL_SERVER_ID]);
  let assets = 0;
  let queued = 0;
  for (const m of mapped) {
    const customerId = Number(m.customer_id);
    const assignmentId = Number(m.assignment_id);
    if (!grants.has(customerId)) continue;
    const client = byName.get(String(m.client_name));
    // customer_clients matches by name; a recorded client id must agree, so a reused name is not taken for the client.
    if (!client || (m.client_id && String(m.client_id) !== String(client.id))) continue;
    const cls = classify(client, rules, nowMs);
    if (!cls) continue;
    assets++;
    const asset = assetIdOf(LOCAL_SERVER_ID, Number(client.id));
    queued += await updateAsset(host, q, conn, routes, asset, Number(client.id), customerId, assignmentId, cls.health, reconcile);
    queued += await incidents(host, q, conn, routes, asset, customerId, assignmentId, cls.conditions, reconcile);
  }
  return { assets, queued };
}

/** Records one asset's health; a new revision only when the state changes (the daily reconciliation re-sends it). */
async function updateAsset(host: ConnectHost, q: Query, conn: Connection, routes: Set<string>, asset: string, clientId: number,
  customerId: number, assignmentId: number, health: Health, reconcile: boolean): Promise<number> {
  const now = host.now();
  const [row] = await q('SELECT * FROM connect_asset WHERE connection_id = ? AND asset_id = ? FOR UPDATE', [conn.id, asset]);
  if (!row) {
    await q('INSERT INTO connect_asset (connection_id, asset_id, server_id, client_id, customer_id, created_at, assignment_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [conn.id, asset, LOCAL_SERVER_ID, clientId, customerId, now, assignmentId]);
  } else if (Number(row.customer_id) !== customerId || Number(row.assignment_id) !== assignmentId) {
    await q('UPDATE connect_asset SET customer_id = ?, assignment_id = ? WHERE connection_id = ? AND asset_id = ?', [customerId, assignmentId, conn.id, asset]);
  }
  let revision = Number(row?.health_revision ?? 0);
  let changedAt = Number(row?.health_changed_at ?? now);
  const changed = row?.health_state !== health || Number(row?.customer_id) !== customerId || Number(row?.assignment_id) !== assignmentId;
  if (changed) {
    revision++;
    changedAt = now;
    await q('UPDATE connect_asset SET health_state = ?, health_revision = ?, health_changed_at = ? WHERE connection_id = ? AND asset_id = ?', [health, revision, now, conn.id, asset]);
  }
  if (!(changed || reconcile) || !routes.has('st0r.backup.health')) return 0;
  return await enqueueHealth(host, q, conn, customerId, assignmentId, asset, revision, health, changedAt) ? 1 : 0;
}

async function incidents(host: ConnectHost, q: Query, conn: Connection, routes: Set<string>, asset: string, customerId: number, assignmentId: number,
  active: Map<Condition, Severity>, reconcile: boolean): Promise<number> {
  const now = host.now();
  let queued = 0;
  const send = async (inc: Record<string, any>) => {
    if (routes.has(alertType(inc))) { await enqueue(host, q, conn, alertType(inc), customerId, assignmentId, inc.incident_id, alertData(inc)); queued++; }
  };
  const open = await q("SELECT * FROM connect_incident WHERE connection_id = ? AND asset_id = ? AND customer_id = ? AND assignment_id = ? AND state = 'open' FOR UPDATE", [conn.id, asset, customerId, assignmentId]);
  for (const inc of open) {
    const severity = active.get(inc.condition as Condition);
    if (!severity) {
      const next = { ...inc, state: 'resolved', revision: Number(inc.revision) + 1, updated_at: now };
      await q("UPDATE connect_incident SET state = 'resolved', revision = ?, updated_at = ?, resolved_at = ? WHERE incident_id = ?", [next.revision, now, now, inc.incident_id]);
      await send(next);
    } else if (severity !== inc.severity) {
      const next = { ...inc, severity, revision: Number(inc.revision) + 1, updated_at: now };
      await q('UPDATE connect_incident SET severity = ?, revision = ?, updated_at = ? WHERE incident_id = ?', [severity, next.revision, now, inc.incident_id]);
      await send(next);
    } else if (reconcile) await send(inc);
  }
  for (const [condition, severity] of active) {
    if (open.some((i) => i.condition === condition)) continue;
    // The primary key is installation-wide. A timestamp plus asset/condition collides across
    // connections and during two episodes in the same second; persist a unique opaque episode id.
    const inc = { incident_id: randomUUID(), asset_id: asset, condition, severity, state: 'open', revision: 1, updated_at: now };
    await q(`INSERT INTO connect_incident (incident_id, connection_id, asset_id, customer_id, \`condition\`, severity, state, revision, opened_at, updated_at, assignment_id)
      VALUES (?, ?, ?, ?, ?, ?, 'open', 1, ?, ?, ?)`, [inc.incident_id, conn.id, asset, customerId, condition, severity, now, now, assignmentId]);
    await send(inc);
  }
  return queued;
}

// --- delivery -------------------------------------------------------------------------------------

/** Exponential backoff with jitter: 30 s, 60 s, 120 s … capped at an hour, each ×0.5–1.5. */
export function backoff(attempt: number, random = Math.random): number {
  return Math.round(Math.min(3600, 30 * 2 ** Math.max(0, attempt - 1)) * (0.5 + random()));
}

export interface DeliverResult { sent: number; retried: number; dead: number; held: number }

/**
 * Sends due events in order. Per connection, the first failure stops that connection's batch so later revisions
 * never overtake earlier ones. Before each send the connection, the route and the customer mapping are checked
 * again; an event that is no longer approved is dead-lettered, never sent. A suspended connection holds its queue.
 */
export async function deliver(host: ConnectHost): Promise<DeliverResult> {
  const out: DeliverResult = { sent: 0, retried: 0, dead: 0, held: 0 };
  if (await host.killSwitch()) return out;
  const rows = await host.q()(`SELECT id, connection_id, event_type, envelope, attempts, assignment_id FROM connect_outbox
    WHERE state = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT ${BATCH}`, [host.now()]);
  const stopped = new Set<string>();
  for (const row of rows) {
    if (stopped.has(row.connection_id)) { out.held++; continue; }
    if (await host.killSwitch()) { out.held++; continue; }
    const conn = await host.getConnection(row.connection_id);
    if (!conn || ['revoked', 'failed'].includes(conn.state)) { await finish(host, row.id, 'dead', 'the connection has ended'); out.dead++; continue; }
    if (conn.state !== 'active') { stopped.add(row.connection_id); out.held++; continue; }
    const env = JSON.parse(row.envelope) as Envelope;
    const why = await stillApproved(host, conn, env, Number(row.assignment_id));
    if (why) { await finish(host, row.id, 'dead', why); out.dead++; continue; }
    const { outcome, stop } = await attempt(host, conn, env, Number(row.id), Number(row.attempts));
    out[outcome]++;
    if (stop) stopped.add(conn.id);
  }
  return out;
}

const retryableStatus = (status: number) => !(status >= 200 && status < 300) && !(status >= 400 && status < 500 && status !== 408 && status !== 429);

/** One send. A transport error, 408, 429 or 5xx is retried later and holds the connection's later events. */
async function attempt(host: ConnectHost, conn: Connection, env: Envelope, id: number, attempts: number): Promise<{ outcome: 'sent' | 'retried' | 'dead'; stop: boolean }> {
  let status = 0;
  let detail: string;
  try {
    const r = await sendEvent(host, conn, env);
    status = r.status;
    detail = String(r.body?.error?.code ?? r.body?.status ?? '');
  } catch (e) {
    detail = e instanceof Error ? e.message : String(e);
  }
  if (status >= 200 && status < 300) {
    await finish(host, id, 'sent', null);
    await host.updateConnection(host.q(), conn.id, { last_success_at: host.now() });
    return { outcome: 'sent', stop: false };
  }
  if (!retryableStatus(status)) {
    await finish(host, id, 'dead', `refused by the peer: HTTP ${status} ${detail}`.trim());
    return { outcome: 'dead', stop: false };
  }
  const n = attempts + 1;
  const reason = status ? `HTTP ${status} ${detail}`.trim() : detail;
  await host.recordFailure(conn.id, reason).catch(() => undefined);
  if (n >= MAX_ATTEMPTS) {
    await finish(host, id, 'dead', `gave up after ${n} attempts: ${reason}`);
    return { outcome: 'dead', stop: true };
  }
  await host.q()('UPDATE connect_outbox SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?', [n, host.now() + backoff(n), reason.slice(0, 500), id]);
  return { outcome: 'retried', stop: true };
}

async function stillApproved(host: ConnectHost, conn: Connection, env: Envelope, assignmentId: number): Promise<string | null> {
  if (!usable(conn)) return 'the connection no longer carries this profile';
  if (!(await approvedRoutes(host.q(), conn.id, 'out')).has(env.type)) return `${env.type} is no longer approved on this connection`;
  const m = /^st0r-customer-(\d{1,10})$/.exec(env.tenant);
  const [g] = m ? await host.q()('SELECT 1 AS ok FROM connect_tenant_grant WHERE connection_id = ? AND customer_id = ? AND active = 1', [conn.id, Number(m[1])]) : [];
  if (!g) return 'the customer is no longer mapped on this connection';
  if (!Number.isSafeInteger(assignmentId) || assignmentId <= 0 || typeof env.data.asset_id !== 'string') return 'the event has no verified client assignment';
  const [asset] = await host.q()(`SELECT 1 AS ok FROM connect_asset a
    JOIN customers c ON c.id = a.customer_id AND c.is_active = 1
    JOIN customer_clients cc ON cc.id = a.assignment_id AND cc.customer_id = a.customer_id AND cc.server_id = a.server_id
    WHERE a.connection_id = ? AND a.asset_id = ? AND a.customer_id = ? AND a.assignment_id = ?
    AND (cc.client_id IS NULL OR cc.client_id = '' OR cc.client_id = CAST(a.client_id AS CHAR))`,
    [conn.id, env.data.asset_id, Number(m![1]), assignmentId]);
  if (!asset) return 'the client assignment is no longer current';
  if (env.type.startsWith('alert.')) {
    const [incident] = await host.q()('SELECT 1 AS ok FROM connect_incident WHERE connection_id = ? AND asset_id = ? AND incident_id = ? AND customer_id = ? AND assignment_id = ?',
      [conn.id, env.data.asset_id, env.data.incident_id, Number(m![1]), assignmentId]);
    if (!incident) return 'the incident is no longer mapped to this client assignment';
  }
  return null;
}

async function finish(host: ConnectHost, id: number, state: 'sent' | 'dead', error: string | null) {
  await host.q()('UPDATE connect_outbox SET state = ?, sent_at = ?, last_error = ? WHERE id = ?', [state, state === 'sent' ? host.now() : null, error ? error.slice(0, 500) : null, id]);
}

/** Retry Failed: dead-lettered events of one connection go back to the queue (audited). */
export async function retryDead(host: ConnectHost, connId: string, adminId: number): Promise<{ requeued: number }> {
  return withTransaction(host.pool, async (q) => {
    const conn = await host.requireConnection(connId, q, true);
    if (['revoked', 'failed'].includes(conn.state)) throw new ConnectError('connection_inactive', 'the connection has ended', 409);
    const [n] = await q("SELECT COUNT(*) AS n FROM connect_outbox WHERE connection_id = ? AND state = 'dead'", [connId]);
    await q("UPDATE connect_outbox SET state = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL WHERE connection_id = ? AND state = 'dead'", [host.now(), connId]);
    await appendAudit(q, { op: 'outbox.retry', connection_id: connId, actor: adminId, count: Number(n.n) });
    return { requeued: Number(n.n) };
  });
}

export async function statusSummary(host: ConnectHost, connId: string) {
  const q = host.q();
  const counts = Object.fromEntries((await q('SELECT state, COUNT(*) AS n FROM connect_outbox WHERE connection_id = ? GROUP BY state', [connId])).map((r) => [r.state, Number(r.n)]));
  const [last] = await q("SELECT MAX(sent_at) AS t FROM connect_outbox WHERE connection_id = ? AND state = 'sent'", [connId]);
  const failed = await q("SELECT id, event_type, subject, attempts, last_error, created_at FROM connect_outbox WHERE connection_id = ? AND state = 'dead' ORDER BY id DESC LIMIT 50", [connId]);
  const incidents = await q(`SELECT incident_id, asset_id, customer_id, \`condition\`, severity, state, revision, opened_at, resolved_at, ticket_id, ticket_state, ticket_observed_at
    FROM connect_incident WHERE connection_id = ? ORDER BY (state = 'open') DESC, updated_at DESC LIMIT 200`, [connId]);
  const assets = await q('SELECT asset_id, client_id, customer_id, health_state, health_revision, health_changed_at FROM connect_asset WHERE connection_id = ? ORDER BY customer_id, client_id LIMIT 2000', [connId]);
  return {
    routes: { out: [...await approvedRoutes(q, connId, 'out')].sort(), in: [...await approvedRoutes(q, connId, 'in')].sort() },
    outbox: { pending: counts.pending ?? 0, sent: counts.sent ?? 0, dead: counts.dead ?? 0, lastSentAt: last?.t ? Number(last.t) : null },
    failed, incidents, assets,
  };
}

// --- inbound ticket status ------------------------------------------------------------------------

/**
 * clientst0r.ticket.status: records the ticket id and state on the incident it names, through the SDK's
 * prepareSync/applySync (newer revisions only; duplicates, stale and unchanged are no-ops). The incident must be
 * one St0r raised on this connection for the customer the hub's tenant maps to. Nothing else changes.
 */
export const ticketStatus: EventHandler = async ({ host, q, conn, envelope: env }) => {
  if (!host.profiles) throw new ConnectError('event_type_not_allowed', 'no catalog', 403);
  const inbound = await approvedRoutes(q, conn.id, 'in');
  const grant = await resolveGrant(q, conn.id, env.tenant);
  if (!grant) throw new ConnectError('tenant_not_granted', 'tenant not granted', 403);
  const change = prepareSync(host.profiles, {
    owner_id: host.installationId, connection_id: conn.id, peer_installation: conn.remoteInstallation,
    local_tenant: tenantIdOf(grant.customerId), remote_tenant: env.tenant, local_app: 'st0r', peer_app: conn.remoteAppType,
    negotiated: conn.negotiated, active: conn.state === 'active', scopes: grant.scopes, inbound_events: [...inbound],
  }, env);
  const data = change.data as { incident_id: string; ticket_id: string; state: string; observed_at: number };
  const [inc] = await q('SELECT incident_id FROM connect_incident WHERE incident_id = ? AND connection_id = ? AND customer_id = ? FOR UPDATE', [data.incident_id, conn.id, grant.customerId]);
  if (!inc) throw new ConnectError('invalid_request', 'unknown incident for this customer', 400);
  return applySync(q, 'mysql', change, async () => {
    await q('UPDATE connect_incident SET ticket_id = ?, ticket_state = ?, ticket_observed_at = ? WHERE incident_id = ?', [data.ticket_id, data.state, data.observed_at, data.incident_id]);
  });
};

/** Registers the inbound handler (the event type is advertised only when the profile is implemented). */
export function registerStatus(host: ConnectHost) {
  host.eventHandlers.set(TICKET_STATUS, ticketStatus);
}
