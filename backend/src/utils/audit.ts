import { createHash } from 'node:crypto';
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

let storeFailures = 0;
/** Events since start that reached the journal but not the audit_logs table (Security Center, SEC-19). */
export const auditStoreFailures = (): number => storeFailures;

function write(action: string, actor: { userId: number | null; username: string | null }, ip: string | null,
  details: Record<string, unknown>, entity = entityOf(details)): void {
  const clean = Object.fromEntries(Object.entries(details).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  const event = { ...actor, action, ...entity, details: clean, ip };
  // JSON quotes keys and values and escapes ASCII controls. Encode the other
  // journal separators too, so a single line round-trips to the stored event.
  const line = JSON.stringify(event)
    .replace(/[\p{Cc}\u2028\u2029]/gu, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  logger.info(`[audit] ${line}`);
  recordAudit(event).catch(() => {
    storeFailures++;
    // Only a bounded action identifier belongs in the plain-text failure notice.
    const label = action.slice(0, 64).replace(/[^a-z0-9.-]/g, '');
    logger.error(`[audit] could not store ${label && label === action ? label : 'event'} in audit_logs (the journal line above is the record)`);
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

// The write guard can refuse a request before Express selects a route. Remove
// token-bearing suffixes before building the event, entity ID or repeat key.
function auditPath(url: string): string {
  const path = url.split('?')[0];
  const route = /\/api\/+(?:agent-install|agent-package|recovery\/+artifacts)\//i.exec(path);
  return route ? route[0] + '[redacted]' : path;
}

// Pages poll, and a page the user may not open would add a row on every poll. The same refusal (user,
// address, request and target) is recorded at most once per window.
export const REFUSAL_WINDOW_MS = 10 * 60_000;
const REFUSALS_MAX = 5000;
const recentRefusals = new Map<string, number>();

function firstInWindow(key: string): boolean {
  const now = Date.now();
  const last = recentRefusals.get(key);
  if (last !== undefined && now - last < REFUSAL_WINDOW_MS) return false;
  // Insertion order is time order, so the oldest entries come first.
  recentRefusals.delete(key);
  recentRefusals.set(key, now);
  for (const [k, at] of recentRefusals) {
    if (now - at < REFUSAL_WINDOW_MS && recentRefusals.size <= REFUSALS_MAX) break;
    recentRefusals.delete(k);
  }
  return true;
}

// These come from the request: bound their size, and drop objects, whose toString() the sender controls.
const clip = (v: unknown): string | undefined =>
  (typeof v === 'string' && v) || typeof v === 'number' ? String(v).slice(0, 500) : undefined;

function writeRefusal(req: AuthRequest, user: NonNullable<AuthRequest['user']>, path: string): void {
  const { reason, clientId, client, backupId, path: file } = req.refusal || {};
  const details = {
    method: req.method, path: clip(path), status: 403, reason,
    clientId: clip(clientId), client: clip(client), backupId: clip(backupId), file: clip(file),
  };
  const ip = req.ip ?? null;
  if (!firstInWindow(createHash('sha256').update(JSON.stringify([user.userId, ip, details])).digest('base64'))) return;
  write('access.refused', { userId: user.userId, username: user.username }, ip, details,
    details.clientId ? { entityType: 'client', entityId: details.clientId } : { entityType: 'api', entityId: details.path ?? null });
}

/**
 * Every successful change made through the API is audited, even by handlers that
 * do not call audit() themselves: method, path and status, never the request body.
 * Handlers that record a more specific event are not recorded twice.
 * A 403 given to a signed-in user is audited too, whatever the method. This must
 * run before requireWriteAccess, which answers some of those itself.
 */
export function auditChanges(req: Request, res: Response, next: NextFunction): void {
  res.on('finish', () => {
    const r = req as Audited & AuthRequest;
    const path = auditPath(req.originalUrl || req.url);
    if (res.statusCode === 403 && r.user && r.refusal !== false && !r.auditRecorded) { writeRefusal(r, r.user, path); return; }
    if (!MUTATING.has(req.method)) return;
    if (r.auditRecorded || !r.user || res.statusCode >= 400 || NOT_CHANGES.some((re) => re.test(path))) return;
    write(`api.${req.method.toLowerCase()}`, { userId: r.user.userId, username: r.user.username }, req.ip ?? null,
      { method: req.method, path, status: res.statusCode }, { entityType: 'api', entityId: path });
  });
  next();
}
