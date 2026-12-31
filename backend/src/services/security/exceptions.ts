import { randomUUID } from 'node:crypto';
import { query } from '../../config/database.js';
import { CHECK_IDS } from './checks.js';
import type { SecurityException } from './types.js';

/** Longest an exception may run before someone has to look again. */
export const MAX_EXCEPTION_DAYS = 365;

export async function ensureSecurityTables(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS security_exceptions (
      id CHAR(36) NOT NULL PRIMARY KEY,
      check_id VARCHAR(64) NOT NULL,
      scope VARCHAR(255) NOT NULL,
      reason TEXT NOT NULL,
      owner VARCHAR(255) NOT NULL,
      expires_at DATE NOT NULL,
      created_by VARCHAR(255) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      revoked_at TIMESTAMP NULL DEFAULT NULL,
      revoked_by VARCHAR(255) NULL,
      INDEX idx_check_id (check_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

export interface ExceptionInput { check_id: string; scope: string; reason: string; owner: string; expires_at: string }

/** The cleaned input, or what is wrong with it. */
export function parseException(body: unknown, now = new Date()): ExceptionInput | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const text = (key: string, max: number): string | null => {
    const v = typeof b[key] === 'string' ? (b[key] as string).trim() : '';
    return v && v.length <= max ? v : null;
  };
  const check_id = text('check_id', 64);
  if (!check_id || !CHECK_IDS.has(check_id)) return 'Unknown check';
  const scope = text('scope', 255);
  const reason = text('reason', 2000);
  const owner = text('owner', 255);
  if (!scope || !reason || !owner) return 'Scope, reason and owner are required (scope and owner up to 255 characters, reason up to 2000)';
  const expires_at = text('expires_at', 10);
  const until = expires_at && /^\d{4}-\d{2}-\d{2}$/.test(expires_at) ? new Date(`${expires_at}T00:00:00Z`) : null;
  if (!until || Number.isNaN(until.getTime()) || until.toISOString().slice(0, 10) !== expires_at) return 'The end date must be a date (YYYY-MM-DD)';
  const ahead = (until.getTime() - now.getTime()) / 86_400_000;
  if (ahead <= 0 || ahead > MAX_EXCEPTION_DAYS) return `The end date must be within the next ${MAX_EXCEPTION_DAYS} days`;
  return { check_id, scope, reason, owner, expires_at: expires_at! };
}

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

export async function listExceptions(): Promise<SecurityException[]> {
  const rows = await query<any[]>(
    "SELECT id, check_id, scope, reason, owner, DATE_FORMAT(expires_at, '%Y-%m-%d') AS expires_at, created_by, created_at, revoked_at, revoked_by FROM security_exceptions ORDER BY created_at DESC, id LIMIT 500");
  return rows.map((r) => ({ ...r, created_at: iso(r.created_at)!, revoked_at: iso(r.revoked_at) }));
}

/** In force: not revoked, and the end date (UTC) has not been reached. */
export const inForce = (e: SecurityException, now = new Date()): boolean => !e.revoked_at && e.expires_at > now.toISOString().slice(0, 10);

export async function createException(input: ExceptionInput, by: string): Promise<string> {
  const id = randomUUID();
  await query('INSERT INTO security_exceptions (id, check_id, scope, reason, owner, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, input.check_id, input.scope, input.reason, input.owner, input.expires_at, by]);
  return id;
}

export async function revokeException(id: string, by: string): Promise<boolean> {
  const r = await query<{ affectedRows: number }>('UPDATE security_exceptions SET revoked_at = NOW(), revoked_by = ? WHERE id = ? AND revoked_at IS NULL', [by, id]);
  return r.affectedRows > 0;
}
