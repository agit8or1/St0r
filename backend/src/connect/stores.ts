// MariaDB implementations of the SDK's stores (the SDK ships only SQLite and PostgreSQL ones):
// replay (single-use ids), rate limits, approved destinations and the hash-chained audit log.
import type { Pool } from 'mysql2/promise';
import {
  ConnectError, canonicalJson, entryHash, GENESIS, verifyChain, type ReplayStore,
} from '../vendor/agit8or-connect/typescript/src/index.ts';
import { type AsyncRateLimitStore, MAX_REPLAY_TTL } from '../vendor/agit8or-connect/typescript/src/stores.ts';
import {
  destinationDigest, destinationRecord, loadCheckedDestination, validateDestination,
  type ApprovedDestination, type DestinationPolicy,
} from '../vendor/agit8or-connect/typescript/src/destinations.ts';
import { redactAudit } from '../vendor/agit8or-connect/typescript/src/audit.ts';
import { queryOn, seconds, type Query } from './db.js';

/**
 * The SDK's verifiers call ReplayStore.add synchronously, but MariaDB is asynchronous. RecordingReplay accepts the
 * ids during verification (refusing one seen twice in the same request) and commit() then inserts them all; the
 * primary key makes the first insert win, so a concurrent or later reuse is refused with `replayed`. A request
 * is only acted on after commit() succeeded.
 */
export class RecordingReplay implements ReplayStore {
  entries: { namespace: string; key: string; expiresAt: number }[] = [];
  add(namespace: string, key: string, expiresAt: number): boolean {
    if (this.entries.some((e) => e.namespace === namespace && e.key === key)) return false;
    this.entries.push({ namespace, key, expiresAt: Math.min(expiresAt, seconds() + MAX_REPLAY_TTL) });
    return true;
  }
  async commit(q: Query, now = seconds()): Promise<void> {
    for (const e of this.entries) {
      // An expired record does not block: delete it first (ids are random; this only matters for clock skew).
      await q('DELETE FROM connect_replay WHERE namespace = ? AND rkey = ? AND expires_at <= ?', [e.namespace, e.key.slice(0, 255), now]);
      try {
        await q('INSERT INTO connect_replay (namespace, rkey, expires_at) VALUES (?, ?, ?)', [e.namespace, e.key.slice(0, 255), e.expiresAt]);
      } catch (err: any) {
        if (err?.code === 'ER_DUP_ENTRY') throw new ConnectError('replayed', 'identifier already used', 401);
        throw new ConnectError('replay_store_unavailable', 'replay store unavailable', 503);
      }
    }
    this.entries = [];
  }
}

export async function pruneReplay(pool: Pool, now = seconds()): Promise<void> {
  await pool.query('DELETE FROM connect_replay WHERE expires_at <= ? LIMIT 5000', [now]);
  await pool.query('DELETE FROM connect_ratelimit WHERE expires_at <= ? LIMIT 5000', [now]);
}

export class MariaRateLimitStore implements AsyncRateLimitStore {
  constructor(private pool: Pool) {}
  async hit(bucket: string, start: number, window: number, amount = 1): Promise<number> {
    await this.pool.query(
      'INSERT INTO connect_ratelimit (bucket, window_start, count, expires_at) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE count = count + VALUES(count)',
      [bucket, start, amount, start + 2 * window]);
    return this.get(bucket, start);
  }
  async get(bucket: string, start: number): Promise<number> {
    const [rows] = await this.pool.query('SELECT count FROM connect_ratelimit WHERE bucket = ? AND window_start = ?', [bucket, start]);
    const r = (rows as any[])[0];
    return r ? Number(r.count) : 0;
  }
}

/** Approved outbound destinations, integrity-checked on every load (a changed row is refused). */
export class MariaDestinationStore implements DestinationPolicy {
  constructor(private pool: Pool) {}
  async get(connectionId: string): Promise<ApprovedDestination> {
    const [rows] = await this.pool.query('SELECT record, digest FROM connect_destination WHERE connection_id = ?', [connectionId]);
    const r = (rows as any[])[0];
    if (!r) throw new ConnectError('destination_policy_unavailable', 'no approved destination for this connection', 503);
    let record: unknown;
    try { record = JSON.parse(r.record); } catch { throw new ConnectError('destination_policy_unavailable', 'approved destination record unreadable', 503); }
    return loadCheckedDestination(record, r.digest, connectionId);
  }
  static async put(q: Query, d: ApprovedDestination): Promise<void> {
    validateDestination(d);
    await q(
      `INSERT INTO connect_destination (connection_id, version, record, digest, updated_at) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE version = VALUES(version), record = VALUES(record), digest = VALUES(digest), updated_at = VALUES(updated_at)`,
      [d.connection_id, d.version ?? 1, JSON.stringify(destinationRecord(d)), destinationDigest(d), seconds()]);
  }
}

/** Appends one redacted record to the audit chain. Runs in the caller's transaction (or on its own). */
export async function appendAudit(q: Query, record: Record<string, unknown>, now = seconds()): Promise<number> {
  const clean = redactAudit({ ...record, at: now });
  const [head] = await q('SELECT seq, hash FROM connect_audit ORDER BY seq DESC LIMIT 1 FOR UPDATE');
  const seq = head ? Number(head.seq) + 1 : 1;
  const prev = head ? String(head.hash) : GENESIS;
  await q('INSERT INTO connect_audit (seq, record, prev_hash, hash, created_at) VALUES (?, ?, ?, ?, ?)',
    [seq, canonicalJson(clean), prev, entryHash(prev, clean), now]);
  return seq;
}

export async function auditOn(pool: Pool, record: Record<string, unknown>): Promise<void> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await appendAudit(queryOn(conn), record);
    await conn.commit();
  } catch {
    try { await conn.rollback(); } catch { /* released below */ }
  } finally {
    conn.release();
  }
}

/** Recomputes the chain; returns the seq of the first changed, missing or reordered entry, or null. */
export async function verifyAuditChain(pool: Pool): Promise<{ entries: number; firstBad: number | null }> {
  const [rows] = await pool.query('SELECT seq, record, prev_hash, hash FROM connect_audit ORDER BY seq');
  const list = rows as any[];
  for (let i = 0; i < list.length; i++) if (Number(list[i].seq) !== i + 1) return { entries: list.length, firstBad: i + 1 };
  const bad = verifyChain(list.map((r) => ({ record: JSON.parse(r.record), prev_hash: r.prev_hash, hash: r.hash })));
  return { entries: list.length, firstBad: bad === null ? null : Number(list[bad].seq) };
}
