import 'dotenv/config';
import express from 'express';
import { readFileSync } from 'fs';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { testConnection } from './config/database.js';
import { logger } from './utils/logger.js';
import { requireWriteAccess } from './middleware/auth.js';
import { fileURLToPath } from 'url';
import { dirname, resolve, sep } from 'path';

// Import routes
import authRoutes from './routes/auth.js';
import auditRoutes from './routes/audit.js';
import securityCenterRoutes from './routes/securityCenter.js';
import { corsOriginAllowed } from './utils/cors.js';
import { transportConfig, trustProxyValue, transportGuard, migrateLegacyTransportEnv, probeTls } from './utils/transport.js';
import { auditChanges } from './utils/audit.js';
import urbackupRoutes from './routes/urbackup.js';
import logsRoutes from './routes/logs.js';
import clientSettingsRoutes from './routes/clientSettings.js';
import serverSettingsRoutes from './routes/serverSettings.js';
import usersRoutes from './routes/users.js';
import customersRoutes from './routes/customers.js';
import twofaRoutes from './routes/twofa.js';
import versionRoutes from './routes/version.js';
import profileRoutes from './routes/profile.js';
import systemRoutes from './routes/system.js';
import documentationRoutes from './routes/documentation.js';
import databaseBackupRoutes from './routes/databaseBackup.js';
import settingsRoutes from './routes/settings.js';
import clientInstallerRoutes from './routes/clientInstaller.js';
import endpointHistoryRoutes from './routes/endpointHistory.js';
import storageRoutes from './routes/storage.js';
import browseRoutes from './routes/browse.js';
import replicationRoutes from './routes/replication.js';
import storageLimitsRoutes from './routes/storageLimits.js';
import diskGuardRoutes from './routes/diskGuard.js';
import serversRoutes from './routes/servers.js';
import groupsRoutes from './routes/groups.js';
import recoveryRoutes from './routes/recovery.js';
import alertsRoutes from './routes/alerts.js';
import { serveArtifact } from './services/drills/artifacts.js';
import { serveInstallScript, serveAgentPackage, agentRegister } from './controllers/servers.js';
import { precompressedAssets } from './utils/precompressed.js';
import { connectConfig } from './connect/config.js';
import { connectAdmin, connectInbound } from './connect/routes.js';
import { createRuntime } from './connect/runtime.js';

const app = express();
const PORT = process.env.PORT || 3000;

// Transport security (SEC-11): HTTPS is required unless plain HTTP is explicitly
// allowed, forwarded headers are believed only from nginx on loopback and the
// configured ST0R_TRUSTED_PROXIES, and nobody else may talk to the backend directly.
{
  const { readFileSync, appendFileSync } = await import('fs');
  const envFile = resolve(dirname(fileURLToPath(import.meta.url)), '../.env');
  const migrated = await migrateLegacyTransportEnv(process.env, envFile, () => probeTls(), { readFileSync, appendFileSync });
  if (migrated !== 'none') logger.warn(`[Transport] Upgrade: recorded ${migrated === 'https' ? 'ST0R_TRANSPORT=https' : 'ST0R_ALLOW_INSECURE_HTTP=legacy (plain HTTP before the upgrade)'} in ${envFile}`);
}
const transport = transportConfig(process.env);
if (transport.errors.length) {
  for (const e of transport.errors) {
    logger.error(`[Transport] ${e.message}`);
    if (e.remediation) logger.error(`[Transport]   Fix: ${e.remediation}`);
  }
  logger.error('[Transport] Refusing to start with an insecure or invalid transport configuration (docs/installation.md#https-and-transport-security).');
  process.exit(1);
}
for (const w of transport.warnings) {
  const line = `[Transport] ${w.message}${w.remediation ? ` — ${w.remediation}` : ''}`;
  if (w.level === 'info') logger.info(line); else logger.warn(line);
}
app.set('trust proxy', trustProxyValue(transport));

// Agit8or Connect (INTG-5): off unless AGIT8OR_CONNECT_ENABLED=true. A request that cannot be met (no public
// HTTPS address, a vendored kit that fails its checksums) leaves it off and says why, without stopping St0r.
const connect = connectConfig(process.env, transport.publicUrl);
const connectRuntime = createRuntime(connect);
if (connect.requested && !connect.enabled) {
  for (const p of connect.problems) logger.error(`[Connect] Not enabled: ${p}`);
} else if (connect.enabled) {
  logger.info('[Connect] Enabled; no connection is active until an administrator approves one');
}
app.use(transportGuard(transport));

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"], // Vite requires this
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'", "data:"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false, // needed for some browser features
}));

// CORS is locked unless CORS_LOCK=false (SEC-8). St0r's own pages call the API from the same
// origin and need no CORS headers, so the lock only stops other websites from making signed-in
// requests from a visitor's browser. Read per request, so Settings changes apply without a restart.
app.use(cors({
  credentials: true,
  origin: (origin, cb) => cb(null, corsOriginAllowed(origin, process.env)),
}));
if (process.env.CORS_LOCK === 'false') logger.warn('[Security] CORS_LOCK=false — any website may call the St0r API from a signed-in browser. Lock it in Settings → Security.');

// Brute-force protection on login: 10 FAILED attempts per IP per 15 minutes.
// Successful sign-ins are not counted, so people behind one NAT signing in
// normally never trip it. Keep SECURITY.md in step with these numbers.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  message: 'Too many failed login attempts, please try again later.',
});

// Stricter rate limit for sensitive endpoints (password change, 2FA, user management)
const sensitiveLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  message: 'Too many requests, please try again later.',
});

// More generous rate limit for authenticated API endpoints: 200 requests per minute (plenty for
// auto-refresh) unless STOR_API_RATE_LIMIT says otherwise (browser tests load dozens of pages a minute).
const apiRateLimit = Number(process.env.STOR_API_RATE_LIMIT);
const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: Number.isInteger(apiRateLimit) && apiRateLimit > 0 ? apiRateLimit : 200,
  message: 'Too many requests from this IP, please try again later.',
});

app.use('/api/auth/login', authLimiter);
app.use('/api/profile/change-password', sensitiveLimiter);
app.use('/api/2fa', sensitiveLimiter);
app.use('/api/', apiLimiter);

// Cookie parsing middleware
// Peer-facing Connect paths sit outside /api and before the body parsers: signed requests are verified over their
// raw bytes. They answer 404 while Connect is off.
app.use('/.well-known/agit8or-connect', connectInbound(connectRuntime));
app.use('/connect/v1', connectInbound(connectRuntime));

app.use(cookieParser());

// Body parsing middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Log the operation without capturing a URL that may contain names or credentials.
const requestMethods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
app.use((req, _res, next) => {
  const method = requestMethods.find(verb => verb === req.method) ?? 'OTHER';
  logger.info(`HTTP ${method} request`);
  next();
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Drill disk images, fetched by the drill hypervisor. No session: each URL
// carries a random token that exists only while one import runs.
app.get('/api/recovery/artifacts/:token/:filename', serveArtifact);
app.head('/api/recovery/artifacts/:token/:filename', serveArtifact);

// Every successful change through the API, and every request refused for lack of
// access, lands in the audit log (SEC-9). Before requireWriteAccess, so that its
// refusals are recorded as well.
app.use('/api/', auditChanges);

// Read-only enforcement for non-admin accounts (defence in depth — individual
// routes carry `requireAdmin` as well).
app.use('/api/', requireWriteAccess);

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/urbackup', urbackupRoutes);
app.use('/api/logs', logsRoutes);
app.use('/api/client-settings', clientSettingsRoutes);
app.use('/api/server-settings', serverSettingsRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/customers', customersRoutes);
app.use('/api/2fa', twofaRoutes);
app.use('/api/version', versionRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/system-update', systemRoutes);
app.use('/api/documentation', documentationRoutes);
app.use('/api/database-backup', databaseBackupRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/client-installer', clientInstallerRoutes);
app.use('/api/endpoint-history', endpointHistoryRoutes);
app.use('/api/storage', storageRoutes);
app.use('/api/browse', browseRoutes);
app.use('/api/replication', replicationRoutes);
app.use('/api/recovery', recoveryRoutes);
app.use('/api/alerts', alertsRoutes);
app.use('/api/storage-limits', storageLimitsRoutes);
app.use('/api/groups', groupsRoutes);
app.use('/api/disk-guard', diskGuardRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/security-center', securityCenterRoutes);
app.use('/api/connect', connectAdmin(connectRuntime));
// Public agent install endpoints (no auth — token-protected)
app.get('/api/agent-install/:token', serveInstallScript);
app.get('/api/agent-package/:token', serveAgentPackage);
app.post('/api/agent-register', agentRegister);

app.use('/api/servers', serversRoutes);

// Serve frontend static files in production
const __dirname = dirname(fileURLToPath(import.meta.url));
const frontendDist = resolve(__dirname, '../../frontend/dist');
// Compressed copies of the JS/CSS bundles, written at build time, for browsers that accept them.
app.use('/assets', precompressedAssets(resolve(frontendDist, 'assets')));
// Hashed assets (JS/CSS) get long-lived cache; index.html must never be cached
// so browsers always fetch the latest version with correct asset hashes.
app.use(express.static(frontendDist, {
  setHeaders(res, filePath) {
    if (filePath.endsWith('index.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (filePath.startsWith(resolve(frontendDist, 'assets') + sep)) {
      // File names carry a content hash, so a cached copy never goes stale; without this every
      // page load revalidated every chunk.
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  }
}));

// A hashed asset that does not exist (a tab still running the previous release asks for a chunk the
// update replaced) is a 404, not the SPA's index.html: the frontend then offers a reload instead of
// failing to parse HTML as JavaScript.
app.use('/assets', (_req, res) => {
  res.status(404).end();
});

// Unmatched API paths must 404 as JSON. Without this they fall through to the
// SPA fallback below and return index.html with a 200, so the frontend parses
// HTML as JSON and a mistyped or removed endpoint looks like a broken page
// rather than a missing route.
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// SPA fallback — serve index.html for all non-API routes. It is read once at startup (every update
// rebuilds the frontend and restarts the service), so navigations never touch the file system.
// Express 5 path syntax: a named wildcard, optional so '/' matches too.
let indexHtml: string | null = null;
try {
  indexHtml = readFileSync(resolve(frontendDist, 'index.html'), 'utf-8');
} catch {
  logger.warn(`No frontend build at ${frontendDist}: only the API is served (run "npm run build" in frontend/ and restart)`);
}
app.get('/{*splat}', (_req, res) => {
  if (indexHtml === null) {
    res.status(503).type('text/plain').send('The St0r web interface is not built on this server.');
    return;
  }
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.type('html').send(indexHtml);
});

// Error handler — only expose message for client errors (4xx), use generic for server errors
// Express recognises an error handler by its four parameters, so _next must stay.
app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error('Unhandled error:', err);
  const status = err.status || err.statusCode || 500;
  const message = status < 500 ? (err.message || 'Bad request') : 'Internal server error';
  res.status(status).json({ error: message });
});

// Ensure ancillary tables exist (idempotent)
async function ensureTables() {
  const { query } = await import('./config/database.js');
  await query(`
    CREATE TABLE IF NOT EXISTS client_managed_mode (
      client_id VARCHAR(20) NOT NULL,
      managed TINYINT(1) NOT NULL DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (client_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS client_storage_limits (
      id INT AUTO_INCREMENT PRIMARY KEY,
      client_name VARCHAR(255) NOT NULL UNIQUE,
      limit_bytes BIGINT NOT NULL,
      warn_threshold_pct TINYINT NOT NULL DEFAULT 80,
      critical_threshold_pct TINYINT NOT NULL DEFAULT 95,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_client_name (client_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS disk_guard_events (
      id INT AUTO_INCREMENT PRIMARY KEY,
      level VARCHAR(16) NOT NULL,
      used_pct DECIMAL(5,2) NOT NULL,
      free_bytes BIGINT NOT NULL,
      total_bytes BIGINT NOT NULL,
      action VARCHAR(64) NOT NULL,
      detail TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_created_at (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS disk_guard_state (
      k VARCHAR(64) NOT NULL PRIMARY KEY,
      v TEXT,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  const { ensureAlertTables } = await import('./services/alertRules.js');
  await ensureAlertTables();
  const { ensureSettingsTable } = await import('./services/urbackupAutoUpdate.js');
  await ensureSettingsTable();
  const { ensureEndpointStateTables } = await import('./services/endpointDisabledStore.js');
  await ensureEndpointStateTables();
  const { ensureExclusionTable } = await import('./services/exclusionSync.js');
  await ensureExclusionTable();
  const { ensureAuditTable } = await import('./services/auditLog.js');
  await ensureAuditTable();
  const { ensureSecurityTables } = await import('./services/security/exceptions.js');
  await ensureSecurityTables();
}

// Where the generated first-run password is written for the installer to read.
const INITIAL_PASSWORD_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../initial-admin-password.txt');

async function initializeDefaultUser() {
  try {
    const { getAllUsers } = await import('./models/user.js');
    const { hashPassword, comparePassword } = await import('./utils/auth.js');
    const { query } = await import('./config/database.js');
    const { ensureInitialAdmin } = await import('./services/initialAdmin.js');
    await ensureInitialAdmin(INITIAL_PASSWORD_FILE, { getAllUsers, hashPassword, comparePassword, query });
  } catch (error) {
    logger.error('Failed to initialize default user:', error);
  }
}

// Start server
async function startServer() {
  try {
    // Test database connection — retry for up to 30s to handle slow MariaDB start at boot
    let dbConnected = false;
    for (let attempt = 1; attempt <= 6; attempt++) {
      dbConnected = await testConnection();
      if (dbConnected) break;
      if (attempt < 6) {
        logger.warn(`Database not ready (attempt ${attempt}/6), retrying in 5s...`);
        await new Promise(r => setTimeout(r, 5000));
      }
    }
    if (!dbConnected) {
      logger.error('Failed to connect to database after 6 attempts. Exiting...');
      process.exit(1);
    }

    // Ensure ancillary tables exist
    await ensureTables();

    // Initialize default user if needed
    await initializeDefaultUser();

    // Agit8or Connect (off unless AGIT8OR_CONNECT_ENABLED=true)
    if (connect.enabled) {
      const { pool } = await import('./config/database.js');
      let appVersion = '0.0.0';
      try { appVersion = String(JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../version.json'), 'utf8')).version ?? appVersion); } catch { /* unknown */ }
      // Backup status for st0r-clientst0r/1 comes from the same reads as the Alerts page (UrBackup is only read).
      const { UrBackupService } = await import('./services/urbackup.js');
      const { getAlertRules } = await import('./services/alertRules.js');
      const urbackupForConnect = new UrBackupService();
      await connectRuntime.start({ pool, appVersion, env: process.env, source: { clients: () => urbackupForConnect.getClients(), rules: getAlertRules } });
    }

    // Start replication services
    const { replicationScheduler } = await import('./services/replicationScheduler.js');
    const { replicationTrigger } = await import('./services/replicationTrigger.js');
    await replicationScheduler.start();
    replicationTrigger.start();

    // Scheduled recovery drills, and cleanup of anything an interrupted drill left behind
    const { startRecoveryDrills } = await import('./services/drills/index.js');
    await startRecoveryDrills();

    app.listen(Number(PORT), transport.bindHost, () => {
      logger.info(`Server running on ${transport.bindHost}:${PORT} (transport: ${transport.mode}${transport.legacyHttp ? ', legacy plain HTTP allowed' : ''})`);
      logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });

    // Start automatic stale job cleanup (runs every hour)
    startAutomaticStaleJobCleanup();

    // Keep server exclusions applied on every endpoint (clients report their own list)
    const { startExclusionSync } = await import('./services/exclusionSync.js');
    const { UrBackupService } = await import('./services/urbackup.js');
    startExclusionSync(new UrBackupService());

    // Start disk space guard — stops backups before the storage volume fills
    const { diskGuard } = await import('./services/diskGuard.js');
    diskGuard.start();

    // Alert rules from the Alerts page — evaluate and notify (issue #27)
    const { alertMonitor } = await import('./services/alertRules.js');
    alertMonitor.start();

    // HTTPS certificate expiry and configuration warnings
    const { startCertificateMonitor } = await import('./services/certificateMonitor.js');
    startCertificateMonitor();

    // Daily automatic UrBackup server package update
    const { urbackupAutoUpdater } = await import('./services/urbackupAutoUpdate.js');
    urbackupAutoUpdater.start();
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Automatic stale job cleanup
async function startAutomaticStaleJobCleanup() {
  const { UrBackupService } = await import('./services/urbackup.js');

  // Run cleanup every hour
  const CLEANUP_INTERVAL = 60 * 60 * 1000; // 1 hour in milliseconds

  logger.info('[AutoCleanup] Starting automatic stale job cleanup (runs every hour)');

  // Run initial cleanup after 5 minutes
  setTimeout(async () => {
    try {
      logger.info('[AutoCleanup] Running initial stale job cleanup...');
      const service = new UrBackupService();
      const result = await service.clearStaleJobs();
      logger.info(`[AutoCleanup] Cleared ${result.staleJobsStopped}/${result.staleJobsFound} stale jobs`);
    } catch (error) {
      logger.error('[AutoCleanup] Failed to run initial cleanup:', error);
    }
  }, 5 * 60 * 1000);

  // Then run every hour
  setInterval(async () => {
    try {
      logger.info('[AutoCleanup] Running scheduled stale job cleanup...');
      const service = new UrBackupService();
      const result = await service.clearStaleJobs();
      if (result.staleJobsFound > 0) {
        logger.info(`[AutoCleanup] Cleared ${result.staleJobsStopped}/${result.staleJobsFound} stale jobs`);
      } else {
        logger.info('[AutoCleanup] No stale jobs found');
      }
    } catch (error) {
      logger.error('[AutoCleanup] Failed to run scheduled cleanup:', error);
    }
  }, CLEANUP_INTERVAL);
}

// Handle shutdown gracefully — close DB pool before exiting
process.on('SIGTERM', async () => {
  logger.info('SIGTERM received, shutting down gracefully...');
  try { const { pool } = await import('./config/database.js'); await pool.end(); } catch {}
  process.exit(0);
});

process.on('SIGINT', async () => {
  logger.info('SIGINT received, shutting down gracefully...');
  try { const { pool } = await import('./config/database.js'); await pool.end(); } catch {}
  process.exit(0);
});

startServer();
