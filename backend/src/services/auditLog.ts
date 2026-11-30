import { query } from '../config/database.js';
import { redactSecrets } from '../utils/redact.js';

/**
 * The persistent audit log (SEC-9): one row per audited event in `audit_logs`.
 *
 * Rows record who (user id and username, kept even if the account is deleted
 * later), what (an action name and the entity it applies to), when, from which
 * address, and action-specific details as JSON. Request bodies are never stored,
 * and details pass through the same secret masking as the service log.
 */

export interface AuditEntry {
  userId: number | null;
  username: string | null;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  details?: Record<string, unknown>;
  ip?: string | null;
}

export interface AuditRow {
  id: number;
  created_at: string | Date;
  user_id: number | null;
  username: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  details: Record<string, unknown> | null;
  ip_address: string | null;
}

export interface AuditFilter {
  action?: string;
  user?: string;
  q?: string;
  since?: string;
  until?: string;
  before?: number;
  limit?: number;
}

export const AUDIT_PAGE_MAX = 500;
export const AUDIT_EXPORT_MAX = 10000;

export async function ensureAuditTable(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT,
      username VARCHAR(255) NULL,
      action VARCHAR(255) NOT NULL,
      entity_type VARCHAR(100),
      entity_id VARCHAR(255),
      details TEXT,
      ip_address VARCHAR(45),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_user_id (user_id),
      INDEX idx_action (action),
      INDEX idx_created_at (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  // Installs created from the original schema have no username column.
  await query('ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS username VARCHAR(255) NULL AFTER user_id');
}

const clip = (v: unknown, n: number): string | null => (v === undefined || v === null || v === '' ? null : String(v).slice(0, n));

export async function recordAudit(e: AuditEntry): Promise<void> {
  const details = e.details && Object.keys(e.details).length ? redactSecrets(JSON.stringify(e.details)) : null;
  await query(
    'INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details, ip_address) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [e.userId ?? null, clip(e.username, 255), e.action.slice(0, 255), clip(e.entityType, 100), clip(e.entityId, 255), details, clip(e.ip, 45)],
  );
}

const DATE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/;

/** Newest first. `before` is the id of the last row of the previous page. */
export async function listAudit(f: AuditFilter, max = AUDIT_PAGE_MAX): Promise<{ entries: AuditRow[]; nextBefore: number | null }> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.action) { where.push('action LIKE ?'); params.push(`${like(f.action)}%`); }
  if (f.user) { where.push('username = ?'); params.push(f.user); }
  if (f.q) {
    where.push('(action LIKE ? OR entity_id LIKE ? OR details LIKE ? OR username LIKE ? OR ip_address LIKE ?)');
    const p = `%${like(f.q)}%`;
    params.push(p, p, p, p, p);
  }
  if (f.since && DATE.test(f.since)) { where.push('created_at >= ?'); params.push(f.since); }
  // A bare date for `until` means the whole of that day.
  if (f.until && DATE.test(f.until)) {
    where.push(f.until.length === 10 ? 'created_at < DATE_ADD(?, INTERVAL 1 DAY)' : 'created_at <= ?');
    params.push(f.until);
  }
  if (f.before && Number.isInteger(f.before) && f.before > 0) { where.push('id < ?'); params.push(f.before); }
  const limit = Math.min(Math.max(Number.isInteger(f.limit) ? (f.limit as number) : 100, 1), max);
  const rows = await query<any[]>(
    `SELECT id, created_at, user_id, username, action, entity_type, entity_id, details, ip_address FROM audit_logs`
    + (where.length ? ` WHERE ${where.join(' AND ')}` : '')
    + ` ORDER BY id DESC LIMIT ${limit + 1}`,
    params,
  );
  const page = rows.slice(0, limit).map((r) => ({ ...r, details: parseDetails(r.details) }));
  return { entries: page, nextBefore: rows.length > limit ? page[page.length - 1].id : null };
}

// LIKE wildcards in user input are matched literally.
const like = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function parseDetails(v: unknown): Record<string, unknown> | null {
  if (typeof v !== 'string' || !v) return null;
  try { return JSON.parse(v); } catch { return { text: v }; }
}

// Spreadsheet programs run cells that start with these as formulas.
const csvCell = (v: unknown): string => {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function auditCsv(rows: AuditRow[]): string {
  const head = ['id', 'time', 'user_id', 'username', 'action', 'entity_type', 'entity_id', 'details', 'ip_address'];
  const lines = rows.map((r) => [r.id, r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at, r.user_id,
    r.username, r.action, r.entity_type, r.entity_id, r.details, r.ip_address].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\r\n') + '\r\n';
}
