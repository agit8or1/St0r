import { Router, Response } from 'express';
import { authenticate, requireAdmin, AuthRequest } from '../middleware/auth.js';
import { logger } from '../utils/logger.js';
import { listAudit, auditCsv, AuditFilter, AUDIT_EXPORT_MAX } from '../services/auditLog.js';

/** The audit log, administrators only: GET /api/audit (JSON pages) and /api/audit/export.csv. */
const router = Router();
router.use(authenticate, requireAdmin);

function filterOf(q: Record<string, unknown>): AuditFilter {
  const s = (k: string) => (typeof q[k] === 'string' && (q[k] as string).trim() ? (q[k] as string).trim().slice(0, 255) : undefined);
  const n = (k: string) => (s(k) && /^\d+$/.test(s(k)!) ? Number(s(k)) : undefined);
  return { action: s('action'), user: s('user'), q: s('q'), since: s('since'), until: s('until'), before: n('before'), limit: n('limit') };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    res.json(await listAudit(filterOf(req.query as Record<string, unknown>)));
  } catch (err) {
    logger.error('Failed to read the audit log:', err);
    res.status(500).json({ error: 'Failed to read the audit log' });
  }
});

router.get('/export.csv', async (req: AuthRequest, res: Response) => {
  try {
    const { entries } = await listAudit({ ...filterOf(req.query as Record<string, unknown>), limit: AUDIT_EXPORT_MAX }, AUDIT_EXPORT_MAX);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="st0r-audit-log.csv"');
    res.send(auditCsv(entries));
  } catch (err) {
    logger.error('Failed to export the audit log:', err);
    res.status(500).json({ error: 'Failed to export the audit log' });
  }
});

export default router;
