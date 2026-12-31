import { Router, Response } from 'express';
import { authenticate, requireAdmin, AuthRequest } from '../middleware/auth.js';
import { audit } from '../utils/audit.js';
import { logger } from '../utils/logger.js';
import { createException, parseException, revokeException } from '../services/security/exceptions.js';
import { redactReport, securityReport } from '../services/security/report.js';

/**
 * The Security Center (SEC-19), administrators only: it names accounts, endpoints and customers across the whole
 * installation. Every route repeats nothing from the request in its errors, and views and exports are audited.
 */
const router = Router();
router.use(authenticate, requireAdmin);

const VIEW_WINDOW_MS = 10 * 60_000;
const lastView = new Map<number, number>();

/** Reloads of the page within ten minutes are one view. */
function auditView(req: AuthRequest): void {
  const user = req.user!.userId;
  if (Date.now() - (lastView.get(user) ?? 0) < VIEW_WINDOW_MS) return;
  lastView.set(user, Date.now());
  audit(req, 'security-center.view', {});
}

function handle(what: string, run: (req: AuthRequest, res: Response) => Promise<void>) {
  return async (req: AuthRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      await run(req, res);
    } catch (err) {
      logger.error(`[SecurityCenter] Failed to ${what}:`, err);
      if (!res.headersSent) res.status(500).json({ error: `Failed to ${what}` });
    }
  };
}

router.get('/', handle('build the security report', async (req, res) => {
  const report = await securityReport();
  auditView(req);
  res.json(report);
}));

router.post('/recheck', handle('run the checks', async (req, res) => {
  const report = await securityReport({ recheck: true });
  audit(req, 'security-center.recheck', {});
  res.json(report);
}));

/** Names are removed unless ?details=1 asks for them. */
router.get('/export.json', handle('export the security report', async (req, res) => {
  const details = req.query.details === '1';
  const report = await securityReport();
  audit(req, 'security-center.export', { format: 'json', redacted: !details });
  res.setHeader('Content-Disposition', `attachment; filename="st0r-security-report-${report.generated_at.slice(0, 10)}${details ? '-detailed' : ''}.json"`);
  res.json(details ? report : redactReport(report));
}));

router.post('/exceptions', handle('save the exception', async (req, res) => {
  const input = parseException(req.body);
  if (typeof input === 'string') { res.status(400).json({ error: input }); return; }
  const id = await createException(input, req.user!.username);
  audit(req, 'security-center.exception-create', { exceptionId: id, check: input.check_id, expires: input.expires_at });
  res.status(201).json({ id });
}));

router.delete('/exceptions/:id', handle('end the exception', async (req, res) => {
  const id = String(req.params.id);
  if (!await revokeException(id, req.user!.username)) { res.status(404).json({ error: 'Exception not found' }); return; }
  audit(req, 'security-center.exception-revoke', { exceptionId: id });
  res.json({ success: true });
}));

export default router;
