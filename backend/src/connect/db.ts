// MariaDB access for Agit8or Connect: one helper for a transaction on one connection, and a query function in the
// shape the SDK's applySync expects ((sql, args) => rows, [] for writes).
import type { Pool, PoolConnection } from 'mysql2/promise';

export type Query = (sql: string, args?: unknown[]) => Promise<Record<string, any>[]>;

export function queryOn(conn: Pool | PoolConnection): Query {
  return async (sql, args = []) => {
    const [rows] = await conn.query(sql, args);
    return Array.isArray(rows) ? (rows as Record<string, any>[]) : [];
  };
}

/** Runs fn inside one transaction on one pooled connection; commits on success, rolls back on any error. */
export async function withTransaction<T>(pool: Pool, fn: (q: Query) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    try {
      const out = await fn(queryOn(conn));
      await conn.commit();
      return out;
    } catch (err) {
      try { await conn.rollback(); } catch { /* the connection is released either way */ }
      throw err;
    }
  } finally {
    conn.release();
  }
}

export const seconds = () => Math.floor(Date.now() / 1000);

/** JSON column helpers: invalid or missing JSON reads as the fallback rather than throwing in a list view. */
export function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== 'string' || !text) return fallback;
  try { return JSON.parse(text) as T; } catch { return fallback; }
}
