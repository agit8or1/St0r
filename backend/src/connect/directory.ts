// customer-directory/1 (roadmap INTG-6): reviewed exchange of customer IDs and display names with a ClientSt0r hub,
// following the upstream docs/CUSTOMER_DIRECTORY.md and the SDK's customerDirectory / previewCustomers /
// applyCustomer. Both directions:
//   - export: an administrator selects which St0r customers this connection may list (empty by default, at most
//     500); the hub reads them from GET /connect/v1/customer-directory with customers:discover;
//   - import: St0r reads the hub's selection, previews it (new / unchanged / rename / conflict) and applies the
//     administrator's decisions: create, link to an existing customer, rename, skip, or resolve a conflict.
// Never matches by name (name matches are only shown as suggestions), never grants access, never deletes a
// customer, never starts a backup or changes a policy. Decisions are audited with counts and IDs, not names.
import { ConnectError } from '../vendor/agit8or-connect/typescript/src/index.ts';
import { applyCustomer, customerDirectory, previewCustomers } from '../vendor/agit8or-connect/typescript/src/directory.ts';
import { API, type Connection, type ConnectHost } from './host.js';
import { withTransaction, type Query } from './db.js';
import { appendAudit } from './stores.js';
import { callPeer } from './outbound.js';
import { tenantIdOf } from './lifecycle.js';

export const DIRECTORY = 'customer-directory';
export const MAX_BATCH = 500;
/** How often the scheduler previews each connection's directory (the spec's "full reconciliation"). */
export const PREVIEW_INTERVAL = 24 * 3600;


/** The SDK's label rule: 1-200 Unicode scalar values, no ASCII controls or DEL, not only spaces. */
export function validLabel(v: unknown): v is string {
  if (typeof v !== 'string' || !/[^ ]/.test(v) || [...v].length > 200) return false;
  for (const ch of v) {
    const c = ch.codePointAt(0) as number;
    if (c < 0x20 || c === 0x7f || (c >= 0xd800 && c <= 0xdfff)) return false;
  }
  return true;
}

type Link = { local_id: string; local_label: string; last_label: string };
type LinkRow = Link & { customer_id: number; authority: 'remote' | 'local'; remote_id: string; active: boolean };
type Row = Awaited<ReturnType<typeof previewCustomers>>[number];

function binding(host: ConnectHost, conn: Connection) {
  return {
    owner_id: host.installationId, connection_id: conn.id, peer_installation: conn.remoteInstallation,
    active: conn.state === 'active', negotiated: conn.negotiated, scopes: conn.outboundScopes,
  };
}

// --- export (the hub reads St0r's selection) ------------------------------------------------------

/** GET /connect/v1/customer-directory: the selected, active customers, read fresh for every request. */
export async function serveDirectory(q: Query, conn: Connection, scopes: string[]) {
  if (conn.negotiated[DIRECTORY] !== 1 || !scopes.includes('customers:discover')) {
    throw new ConnectError('insufficient_scope', 'customer directory unavailable', 403);
  }
  const rows = await q(`SELECT c.id, c.name FROM connect_customer_export e JOIN customers c ON c.id = e.customer_id
    WHERE e.connection_id = ? AND c.is_active = 1 ORDER BY c.id LIMIT ${MAX_BATCH + 1}`, [conn.id]);
  // A name edited since it was selected may no longer be a valid label: refuse rather than drop it silently.
  if (rows.some((r) => !validLabel(r.name))) throw new ConnectError('directory_unavailable', 'a selected customer name is not a valid label', 503);
  return customerDirectory(conn.negotiated, scopes, rows.map((r) => ({ id: tenantIdOf(Number(r.id)), label: r.name })));
}

/** Replaces the export selection of one connection (re-authenticated administrator). */
export async function setExportSelection(host: ConnectHost, conn: Connection, adminId: number, customerIds: unknown) {
  if (!Array.isArray(customerIds) || customerIds.length > MAX_BATCH) throw new ConnectError('invalid_request', `select at most ${MAX_BATCH} customers`);
  const ids = customerIds.map(Number);
  if (ids.some((id) => !Number.isSafeInteger(id) || id < 1)) throw new ConnectError('invalid_request', 'customer ids must be positive integers');
  if (new Set(ids).size !== ids.length) throw new ConnectError('invalid_request', 'duplicate customer id');
  return withTransaction(host.pool, async (q) => {
    const live = await host.requireConnection(conn.id, q, true);
    if (['revoked', 'failed'].includes(live.state)) throw new ConnectError('connection_inactive', 'the connection has ended', 409);
    const found = ids.length ? await q(`SELECT id, name FROM customers WHERE is_active = 1 AND id IN (${ids.map(() => '?').join(',')}) FOR UPDATE`, ids) : [];
    if (found.length !== ids.length) throw new ConnectError('invalid_request', 'a selected customer does not exist', 400);
    const bad = found.filter((r) => !validLabel(r.name)).map((r) => Number(r.id));
    if (bad.length) throw new ConnectError('invalid_request', `customer ${bad.join(', ')} has a name that cannot be shared (control characters or over 200 characters)`);
    const [before] = await q('SELECT COUNT(*) AS n FROM connect_customer_export WHERE connection_id = ?', [conn.id]);
    await q('DELETE FROM connect_customer_export WHERE connection_id = ?', [conn.id]);
    for (const id of ids) await q('INSERT INTO connect_customer_export (connection_id, customer_id, selected_by, selected_at) VALUES (?, ?, ?, ?)', [conn.id, id, adminId, host.now()]);
    await appendAudit(q, { op: 'directory.export.select', connection_id: conn.id, actor: adminId, before: Number(before.n), after: ids.length });
    return { selected: ids.length };
  });
}

export async function exportSelection(host: ConnectHost, connId: string) {
  const rows = await host.q()('SELECT customer_id FROM connect_customer_export WHERE connection_id = ? ORDER BY customer_id', [connId]);
  return rows.map((r) => Number(r.customer_id));
}

// --- import (St0r reads the hub's selection) ------------------------------------------------------

/** Reads the hub's directory over the connection (customers:discover, negotiated customer-directory/1). */
export async function fetchDirectory(host: ConnectHost, conn: Connection): Promise<{ customers: unknown }> {
  if (conn.state !== 'active') throw new ConnectError('connection_inactive', 'the connection is not active', 409);
  if (conn.negotiated[DIRECTORY] !== 1) throw new ConnectError('extension_not_negotiated', 'the hub does not offer customer-directory/1', 409);
  if (!conn.outboundScopes.includes('customers:discover')) throw new ConnectError('insufficient_scope', 'the hub has not granted customers:discover', 403);
  const base = conn.remoteEndpoints.api_base;
  if (!base) throw new ConnectError('connection_inactive', 'the hub has no API base', 409);
  const r = await callPeer(host, conn, 'GET', `${base.replace(/\/$/, '')}/${DIRECTORY}`);
  if (r.status !== 200) throw new ConnectError('directory_unavailable', `the hub answered ${r.status} (${String(r.body?.error?.code ?? 'no code')})`, 502);
  return { customers: r.body?.customers };
}

/** All links of a connection, keyed by link key (locked when `lock`). */
async function loadLinks(q: Query, connId: string, lock: boolean): Promise<Map<string, LinkRow>> {
  const rows = await q(`SELECT l.link_key, l.remote_id, l.customer_id, l.last_label, l.authority, c.name, c.is_active
    FROM connect_customer_link l JOIN customers c ON c.id = l.customer_id WHERE l.connection_id = ?${lock ? ' FOR UPDATE' : ''}`, [connId]);
  return new Map(rows.map((r) => [r.link_key, {
    local_id: String(r.customer_id), local_label: String(r.name), last_label: String(r.last_label), customer_id: Number(r.customer_id),
    authority: r.authority === 'local' ? 'local' : 'remote', remote_id: String(r.remote_id), active: Number(r.is_active) === 1,
  }]));
}

const asLink = (l: LinkRow | undefined): Link | null => (l ? { local_id: l.local_id, local_label: l.local_label, last_label: l.last_label } : null);

export interface PreviewRow {
  id: string; label: string; review: string;
  /** new, unchanged, rename, conflict (the SDK's), or kept_local (a rename St0r keeps its own name for). */
  action: string;
  customer: { id: number; name: string; active: boolean } | null;
  lastLabel: string | null;
  /** Active St0r customers with the same name (case-insensitive). Shown to the administrator; never applied. */
  suggestions: { id: number; name: string }[];
}

function presented(row: Row, link: LinkRow | undefined): string {
  return link?.authority === 'local' && (row.action === 'rename' || row.action === 'conflict') ? 'kept_local' : row.action;
}

/** Fetches and previews the hub's directory. Nothing is written except the counts. */
export async function previewDirectory(host: ConnectHost, conn: Connection) {
  const response = await fetchDirectory(host, conn);
  const links = await loadLinks(host.q(), conn.id, false);
  const rows = await previewCustomers(binding(host, conn), response, async (key) => asLink(links.get(key)));
  const unlinkedNames = [...new Set(rows.filter((r) => r.action === 'new').map((r) => r.label.toLowerCase()))];
  const byName = new Map<string, { id: number; name: string }[]>();
  for (let i = 0; i < unlinkedNames.length; i += 100) {
    const part = unlinkedNames.slice(i, i + 100);
    const found = await host.q()(`SELECT id, name FROM customers WHERE is_active = 1 AND LOWER(name) IN (${part.map(() => '?').join(',')}) ORDER BY id LIMIT 1000`, part);
    for (const f of found) {
      const k = String(f.name).toLowerCase();
      byName.set(k, [...(byName.get(k) ?? []), { id: Number(f.id), name: String(f.name) }]);
    }
  }
  const seen = new Set(rows.map((r) => r.key));
  const out: PreviewRow[] = rows.map((r) => {
    const link = links.get(r.key);
    return {
      id: r.id, label: r.label, review: r.review, action: presented(r, link),
      customer: link ? { id: link.customer_id, name: link.local_label, active: link.active } : null,
      lastLabel: link?.last_label ?? null,
      suggestions: r.action === 'new' ? (byName.get(r.label.toLowerCase()) ?? []).slice(0, 5) : [],
    };
  });
  const counts: Record<string, number> = { offered: out.length, linked: links.size, no_longer_offered: [...links.keys()].filter((k) => !seen.has(k)).length };
  for (const r of out) counts[r.action] = (counts[r.action] ?? 0) + 1;
  await recordStatus(host.q(), conn.id, host.now(), counts, null);
  return { rows: out, counts };
}

async function recordStatus(q: Query, connId: string, now: number, counts: Record<string, number>, error: string | null) {
  await q(`INSERT INTO connect_directory_status (connection_id, checked_at, counts, error) VALUES (?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE checked_at = VALUES(checked_at), counts = VALUES(counts), error = VALUES(error)`,
  [connId, now, JSON.stringify(counts), error ? error.slice(0, 500) : null]);
}

export interface Decision { review: string; action: 'create' | 'link' | 'rename' | 'skip' | 'use_remote' | 'keep_local'; customer_id?: number }
export type DecisionResult = { review: string; result: 'applied' | 'skipped' | 'stale' | 'refused'; customer_id?: number; message?: string };

function checkDecisions(input: unknown): Decision[] {
  if (!Array.isArray(input) || !input.length || input.length > MAX_BATCH) throw new ConnectError('invalid_request', `send 1 to ${MAX_BATCH} decisions`);
  const reviews = new Set<string>();
  return input.map((d) => {
    const action = d?.action;
    if (typeof d?.review !== 'string' || !/^[0-9a-f]{64}$/.test(d.review)) throw new ConnectError('invalid_request', 'each decision needs the review digest from the preview');
    if (!['create', 'link', 'rename', 'skip', 'use_remote', 'keep_local'].includes(action)) throw new ConnectError('invalid_request', `unknown action ${String(action)}`);
    if (reviews.has(d.review)) throw new ConnectError('invalid_request', 'duplicate decision');
    reviews.add(d.review);
    const customerId = d.customer_id === undefined ? undefined : Number(d.customer_id);
    if (action === 'link' && (!Number.isSafeInteger(customerId) || (customerId as number) < 1)) throw new ConnectError('invalid_request', 'link needs customer_id');
    return { review: d.review, action, customer_id: customerId };
  });
}

/**
 * Applies reviewed decisions. The hub's selection is fetched again, the connection and the links are locked, and
 * every decision is re-checked against that fresh state with the SDK (a stale review digest is refused); each one
 * runs under its own savepoint, so one stale or refused decision does not undo the others. Customer, link and
 * audit entry are written atomically. Conflicts are resolved here (use_remote / keep_local): applyCustomer has no
 * conflict action, so the same digest check is done with previewCustomers.
 */
export async function applyDecisions(host: ConnectHost, connId: string, adminId: number, input: unknown): Promise<DecisionResult[]> {
  const decisions = checkDecisions(input);
  const response = await fetchDirectory(host, await host.requireConnection(connId));
  return withTransaction(host.pool, async (q) => {
    const conn = await host.requireConnection(connId, q, true);
    if (conn.state !== 'active') throw new ConnectError('connection_inactive', 'the connection is not active', 409);
    const b = binding(host, conn);
    const links = await loadLinks(q, conn.id, true);
    const lookup = async (key: string) => asLink(links.get(key));
    const results: DecisionResult[] = [];
    const counts: Record<string, number> = {};
    for (const d of decisions) {
      const snapshot = new Map(links);
      await q('SAVEPOINT decision');
      try {
        const r = await applyOne(host, q, conn, b, response, links, lookup, d, adminId);
        results.push(r);
        await q('RELEASE SAVEPOINT decision');
      } catch (e) {
        await q('ROLLBACK TO SAVEPOINT decision');
        links.clear();
        for (const [k, v] of snapshot) links.set(k, v);
        const err = e instanceof ConnectError ? e : null;
        if (!err) throw e;
        results.push({ review: d.review, result: err.code === 'conflict' ? 'stale' : 'refused', message: err.message });
      }
      const last = results[results.length - 1];
      const tag = last.result === 'applied' ? d.action : last.result;
      counts[tag] = (counts[tag] ?? 0) + 1;
    }
    await appendAudit(q, { op: 'directory.import.apply', connection_id: conn.id, actor: adminId, counts });
    return results;
  });
}

async function applyOne(host: ConnectHost, q: Query, conn: Connection, b: ReturnType<typeof binding>, response: { customers: unknown },
  links: Map<string, LinkRow>, lookup: (key: string) => Promise<Link | null>, d: Decision, adminId: number): Promise<DecisionResult> {
  const now = host.now();
  if (d.action === 'skip') return { review: d.review, result: 'skipped' };
  if (d.action === 'use_remote' || d.action === 'keep_local') {
    const row = (await previewCustomers(b, response, lookup)).find((r) => r.review === d.review);
    const link = row && links.get(row.key);
    const resolvable = row && link && (row.action === 'conflict' || (d.action === 'use_remote' && link.authority === 'local' && row.action === 'rename'));
    if (!row || !link || !resolvable) throw new ConnectError('conflict', 'refresh customer preview', 409);
    if (d.action === 'use_remote') {
      await q('UPDATE customers SET name = ? WHERE id = ?', [row.label, link.customer_id]);
      await q("UPDATE connect_customer_link SET last_label = ?, authority = 'remote', updated_at = ? WHERE link_key = ?", [row.label, now, row.key]);
      links.set(row.key, { ...link, local_label: row.label, last_label: row.label, authority: 'remote' });
    } else {
      await q("UPDATE connect_customer_link SET last_label = ?, authority = 'local', updated_at = ? WHERE link_key = ?", [link.local_label, now, row.key]);
      links.set(row.key, { ...link, last_label: link.local_label, authority: 'local' });
    }
    await appendAudit(q, { op: `directory.import.${d.action}`, connection_id: conn.id, actor: adminId, customer_id: link.customer_id, link_key: row.key });
    return { review: d.review, result: 'applied', customer_id: link.customer_id };
  }
  let customerId = 0;
  const sdkDecision = { action: d.action, review: d.review, local_id: d.customer_id === undefined ? undefined : String(d.customer_id) };
  await applyCustomer(b, response, lookup, sdkDecision, async (action, row, target) => {
    if (action === 'create') {
      await q('INSERT INTO customers (name, is_active) VALUES (?, 1)', [row.label]);
      const [created] = await q('SELECT LAST_INSERT_ID() AS id');
      customerId = Number(created.id);
      await insertLink(q, conn, row, customerId, row.label, adminId, now);
      links.set(row.key, { local_id: String(customerId), local_label: row.label, last_label: row.label, customer_id: customerId, authority: 'remote', remote_id: row.id, active: true });
    } else if (action === 'link') {
      customerId = Number(target);
      const [c] = await q('SELECT id, name FROM customers WHERE id = ? AND is_active = 1 FOR UPDATE', [customerId]);
      if (!c) throw new ConnectError('invalid_request', 'that customer does not exist', 400);
      const [taken] = await q('SELECT link_key FROM connect_customer_link WHERE connection_id = ? AND customer_id = ?', [conn.id, customerId]);
      if (taken) throw new ConnectError('invalid_request', 'that customer is already linked on this connection', 400);
      // Linking keeps St0r's name; if the hub's differs, the next preview offers it as a rename.
      await insertLink(q, conn, row, customerId, String(c.name), adminId, now);
      links.set(row.key, { local_id: String(customerId), local_label: String(c.name), last_label: String(c.name), customer_id: customerId, authority: 'remote', remote_id: row.id, active: true });
    } else if (action === 'rename') {
      const link = links.get(row.key) as LinkRow;
      customerId = link.customer_id;
      if (link.authority === 'local') throw new ConnectError('invalid_request', 'St0r keeps its own name for this customer (choose use_remote to change that)', 400);
      await q('UPDATE customers SET name = ? WHERE id = ?', [row.label, customerId]);
      await q('UPDATE connect_customer_link SET last_label = ?, updated_at = ? WHERE link_key = ?', [row.label, now, row.key]);
      links.set(row.key, { ...link, local_label: row.label, last_label: row.label });
    }
    await appendAudit(q, { op: `directory.import.${action}`, connection_id: conn.id, actor: adminId, customer_id: customerId, link_key: row.key });
  });
  return { review: d.review, result: 'applied', customer_id: customerId };
}

async function insertLink(q: Query, conn: Connection, row: Row, customerId: number, lastLabel: string, adminId: number, now: number) {
  try {
    await q(`INSERT INTO connect_customer_link (link_key, connection_id, peer_installation, remote_id, customer_id, last_label, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [row.key, conn.id, conn.remoteInstallation, row.id, customerId, lastLabel, adminId, now, now]);
  } catch (e) {
    if ((e as { code?: string }).code === 'ER_DUP_ENTRY') throw new ConnectError('conflict', 'refresh customer preview', 409);
    throw e;
  }
}

export async function listLinks(host: ConnectHost, connId: string) {
  const rows = await host.q()(`SELECT l.remote_id, l.customer_id, l.authority, l.created_at, l.updated_at, c.name, c.is_active
    FROM connect_customer_link l JOIN customers c ON c.id = l.customer_id WHERE l.connection_id = ? ORDER BY c.name LIMIT 5000`, [connId]);
  return rows.map((r) => ({ remoteId: r.remote_id, customerId: Number(r.customer_id), name: r.name, active: Number(r.is_active) === 1, authority: r.authority, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at) }));
}

/** Removes one link (the customer stays). */
export async function unlink(host: ConnectHost, connId: string, adminId: number, customerId: number) {
  return withTransaction(host.pool, async (q) => {
    const [l] = await q('SELECT link_key FROM connect_customer_link WHERE connection_id = ? AND customer_id = ? FOR UPDATE', [connId, customerId]);
    if (!l) throw new ConnectError('not_found', 'no such link', 404);
    await q('DELETE FROM connect_customer_link WHERE link_key = ?', [l.link_key]);
    await appendAudit(q, { op: 'directory.unlink', connection_id: connId, actor: adminId, customer_id: customerId, link_key: l.link_key });
  });
}

export async function setAutoRename(host: ConnectHost, connId: string, adminId: number, on: boolean) {
  await host.q()(`INSERT INTO connect_directory_status (connection_id, checked_at, counts, auto_rename) VALUES (?, 0, '{}', ?)
    ON DUPLICATE KEY UPDATE auto_rename = VALUES(auto_rename)`, [connId, on ? 1 : 0]);
  await host.audit({ op: 'directory.auto_rename', connection_id: connId, actor: adminId, enabled: on });
}

export async function directoryStatus(host: ConnectHost, connId: string) {
  const [s] = await host.q()('SELECT checked_at, counts, error, auto_rename FROM connect_directory_status WHERE connection_id = ?', [connId]);
  const selected = await exportSelection(host, connId);
  return {
    checkedAt: s && Number(s.checked_at) ? Number(s.checked_at) : null, counts: s ? JSON.parse(s.counts) : {}, error: s?.error ?? null,
    autoRename: s ? Number(s.auto_rename) === 1 : false, exportSelected: selected.length,
  };
}

/**
 * The scheduled preview (daily, and from Sync Now): records counts for every active connection that negotiated
 * the directory. Where an administrator turned on automatic renames for a connection, pure renames of linked
 * customers whose name authority is the hub are applied; nothing else is ever applied without a decision.
 */
export const directoryUsable = (conn: Connection) =>
  conn.state === 'active' && conn.negotiated[DIRECTORY] === 1 && conn.outboundScopes.includes('customers:discover');

export async function scheduledPreview(host: ConnectHost, conn: Connection): Promise<void> {
  if (!directoryUsable(conn)) return;
  try {
    const { rows } = await previewDirectory(host, conn);
    const [s] = await host.q()('SELECT auto_rename FROM connect_directory_status WHERE connection_id = ?', [conn.id]);
    const renames = rows.filter((r) => r.action === 'rename').map((r) => ({ review: r.review, action: 'rename' as const }));
    if (s && Number(s.auto_rename) === 1 && renames.length) await applyDecisions(host, conn.id, 0, renames.slice(0, MAX_BATCH));
  } catch (e) {
    await recordStatus(host.q(), conn.id, host.now(), {}, e instanceof Error ? e.message : String(e)).catch(() => undefined);
  }
}

/** The inbound resource handler for GET /connect/v1/customer-directory. */
export function registerDirectory(host: ConnectHost) {
  host.resources.set(`GET ${API}/${DIRECTORY}`, async ({ q, conn, scopes }) => ({ status: 200, body: await serveDirectory(q, conn, scopes) }));
}

