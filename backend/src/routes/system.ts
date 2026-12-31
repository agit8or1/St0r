import { Router } from 'express';
import { triggerUpdate, getUpdateLog, getSystemMetrics, getUrBackupServerVersion, triggerUrBackupServerUpdate, getUrBackupUpdateLog, getUrBackupClientVersions } from '../controllers/system.js';
import { authenticate, requireAdmin, AuthRequest } from '../middleware/auth.js';
import { logger } from '../utils/logger.js';
import { audit } from '../utils/audit.js';
import { runHelper } from '../utils/privileged.js';
import {
  getConfig as getAutoUpdateConfig, getState as getAutoUpdateState, setConfig as setAutoUpdateConfig,
  validateConfig as validateAutoUpdateConfig, installedVersion, packageSource,
} from '../services/urbackupAutoUpdate.js';
import { latestTransportReport, refreshTransportReport } from '../services/certificateMonitor.js';

const router = Router();

// All routes require authentication
// Note: JWT is stateless — the cookie remains valid through service restarts.
// If the cookie has expired, the user will need to log in again.
router.use(authenticate);

// System resource metrics (CPU, memory, network): administrators only (SEC-7)
router.get('/metrics', requireAdmin, getSystemMetrics);

// Trigger system update
router.post('/update', requireAdmin, triggerUpdate);

// Get update progress log
router.get('/update-log', requireAdmin, getUpdateLog);

// UrBackup server version check and update
router.get('/urbackup-version', getUrBackupServerVersion);
router.post('/urbackup-update', requireAdmin, triggerUrBackupServerUpdate);
router.get('/urbackup-update-log', requireAdmin, getUrBackupUpdateLog);

// Daily automatic UrBackup server update
router.get('/urbackup-auto-update', requireAdmin, async (_req, res) => {
  try {
    const [config, state, version, source] = await Promise.all([getAutoUpdateConfig(), getAutoUpdateState(), installedVersion(), packageSource()]);
    res.json({ ...config, ...state, installedVersion: version, windowHours: 3, packageSource: source });
  } catch (err) {
    logger.error('Failed to read UrBackup auto-update settings:', err);
    res.status(500).json({ error: 'Failed to read UrBackup auto-update settings' });
  }
});
router.put('/urbackup-auto-update', requireAdmin, async (req: AuthRequest, res) => {
  const error = validateAutoUpdateConfig(req.body || {});
  if (error) { res.status(400).json({ error }); return; }
  try {
    const config = await setAutoUpdateConfig({ enabled: req.body.enabled, hour: req.body.hour });
    logger.info(`UrBackup auto-update set to ${JSON.stringify(config)} by ${req.user?.username || 'unknown'}`);
    res.json(config);
  } catch (err) {
    logger.error('Failed to save UrBackup auto-update settings:', err);
    res.status(500).json({ error: 'Failed to save UrBackup auto-update settings' });
  }
});

// Add UrBackup's signed Debian package source. The helper takes no arguments: which source and key is fixed in it.
router.post('/urbackup-package-source', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await runHelper('urbackup-add-source', [], { timeout: 120_000 });
    audit(req, 'urbackup.package-source', {});
    res.json({ packageSource: await packageSource() });
  } catch (err: any) {
    logger.error("Failed to add UrBackup's package source:", err);
    res.status(500).json({ error: err?.message || "UrBackup's package source could not be added" });
  }
});

// HTTPS / transport configuration and certificate warnings (SEC-11). ?refresh=1 re-checks now.
router.get('/transport-security', requireAdmin, async (req, res) => {
  try {
    const cached = latestTransportReport();
    res.json(req.query.refresh === '1' || !cached ? await refreshTransportReport() : cached);
  } catch (err) {
    logger.error('Failed to check transport security:', err);
    res.status(500).json({ error: 'Failed to check transport security' });
  }
});

// UrBackup client versions
router.get('/client-versions', getUrBackupClientVersions);

export default router;
