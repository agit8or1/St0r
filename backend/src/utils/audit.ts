import type { Request, Response, NextFunction } from 'express';
import { logger } from './logger.js';
import type { AuthRequest } from '../middleware/auth.js';
import { recordAudit } from '../services/auditLog.js';

/**
 * Audit records: who did what, to which entity, from where. Each event is written
 * to the `audit_logs` table (queryable at /api/audit and on the Audit log page)
 * and, as before, as a `[audit]` line in the service journal:
 *   journalctl -u urbackup-gui | grep '\[audit\]'
 * A database outage does not lose the event: the journal line is written first.
 */

type Audited = Request & { auditRecorded?: boolean };

// Which details field names the entity an action applies to.
const ENTITY_FIELDS: [string, string][] = [
  ['clientId', 'client'], ['customerId', 'customer'], ['targetUserId', 'user'], ['backupId', 'backup'],
  ['ruleType', 'alert-rule'], ['file', 'file'],
];

function entityOf(details: Record<string, unknown>): { entityType: string | null; entityId: string | null } {
  for (const [field, type] of ENTITY_FIELDS) {
    const v = details[field];
    if (v !== undefined && v !== null && v !== '') return { entityType: type, entityId: String(v) };
  }
  return { entityType: null, entityId: null };
}

// Keep the journal fallback useful even with a failed database. Escape line
// boundaries and terminal controls only in the journal, never the stored event.
function journalLine(text: string): string {
  return text.replace(/[\r\n]/g, c => c === '\r' ? '\\r' : '\\n')
    .replace(/[\p{Cc}\u2028\u2029]/gu, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

function write(action: string, actor: { userId: number | null; username: string | null }, ip: string | null,
  details: Record<string, unknown>, entity = entityOf(details)): void {
  const fields = Object.entries(details)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(' ');
  const who = actor.username ? `${actor.username}${actor.userId ? ` (id ${actor.userId})` : ''}` : 'unknown';
  logger.info(journalLine(`[audit] ${action} by ${who} from ${ip ?? '?'} ${fields}`.trimEnd()));
  const clean = Object.fromEntries(Object.entries(details).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  recordAudit({ ...actor, action, ...entity, details: clean, ip }).catch(() => {
    logger.error(journalLine(`[audit] could not store ${action} in audit_logs (the journal line above is the record)`));
  });
}

/** Record an action by the signed-in user of this request. */
export function audit(req: AuthRequest, action: string, details: Record<string, unknown>): void {
  (req as Audited).auditRecorded = true;
  write(action, { userId: req.user?.userId ?? null, username: req.user?.username ?? null }, req.ip ?? null, details);
}

/** Record an action whose actor is not (yet) signed in, such as a sign-in attempt. */
export function auditAs(req: Request, username: string | null, userId: number | null, action: string, details: Record<string, unknown> = {}): void {
  (req as Audited).auditRecorded = true;
  write(action, { userId, username }, req.ip ?? null, details);
}

// POST endpoints that only read, and session plumbing that changes nothing worth recording.
const NOT_CHANGES: RegExp[] = [
  /^\/api\/auth\/(login|me|refresh)$/,
  /^\/api\/storage-limits\/status$/,
];
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Every successful change made through the API is audited, even by handlers that
 * do not call audit() themselves: method, path and status, never the request body.
 * Handlers that record a more specific event are not recorded twice.
 */
export function auditChanges(req: Request, res: Response, next: NextFunction): void {
  if (!MUTATING.has(req.method)) { next(); return; }
  res.on('finish', () => {
    const r = req as Audited & AuthRequest;
    const path = (req.originalUrl || req.url).split('?')[0];
    if (r.auditRecorded || !r.user || res.statusCode >= 400 || NOT_CHANGES.some((re) => re.test(path))) return;
    write(`api.${req.method.toLowerCase()}`, { userId: r.user.userId, username: r.user.username }, req.ip ?? null,
      { method: req.method, path, status: res.statusCode }, { entityType: 'api', entityId: path });
  });
  next();
}
