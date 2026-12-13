import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.js';
import { UrBackupDbService } from '../services/urbackupDb.js';
import { UrBackupService } from '../services/urbackup.js';
import { logger } from '../utils/logger.js';
import { readFile, writeFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { syncAllExclusionsSoon } from '../services/exclusionSync.js';
import { audit } from '../utils/audit.js';

const dbService = new UrBackupDbService();
const urbackupService = new UrBackupService();

// Resolve .env relative to this file so it works in both dev (src/controllers/)
// and production (dist/controllers/) without hardcoding the install path.
const ENV_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../.env');

/**
 * Default UrBackup settings (used when settings are not in database)
 * These match UrBackup's built-in defaults
 */
const DEFAULT_URBACKUP_SETTINGS: Record<string, any> = {
  // Server settings
  port: '55414',
  max_active_clients: 20,
  // Keep UrBackup's own cleanup ahead of a full disk. At the stock 95% there is
  // too little headroom for cleanup to finish before the volume fills.
  global_soft_fs_quota: '85%',
  // Weekdays 1-7 / hours 1-7 — cleanup gets seven hours every night, not one.
  cleanup_window: '1-7/1-7',

  // Network / internet settings
  internet_server_port: '55415',
  internet_mode_enabled: false,
  internet_server: '',
  internet_image_backups: false,

  // Options
  autoshutdown: false,
  allow_restore: true,
  no_images: false,
  no_file_backups: false,

  // File backup retention. max_* is the normal ceiling; min_* is the floor that
  // even an out-of-space emergency cleanup will not delete below. A min_* above
  // its max_* leaves an emergency cleanup nothing it may delete.
  max_file_full: 3,
  max_file_incr: 20,
  min_file_full: 2,
  min_file_incr: 10,
  interval_full: 30, // days
  interval_incr: 5,  // hours
  min_file_full_age: 7,
  min_file_incr_age: 1,

  // Image backup retention — images (VHDs) are by far the largest consumer of
  // backup storage, so these ceilings are deliberately tighter than the file ones.
  max_image_full: 2,
  max_image_incr: 10,
  min_image_full: 1,
  min_image_incr: 4,
  interval_full_image: 60,  // days
  interval_incr_image: 7,   // days
  min_image_full_age: 30,
  min_image_incr_age: 7,

  // Email settings
  mail_server: '',
  mail_serverport: 25,
  mail_username: '',
  mail_password: '',
  mail_from: '',
  mail_admin: '',
  mail_ssl: false,
  send_reports: false,
  report_mail_freq: 7,

  // Pushover settings
  pushover_user_key: '',
  pushover_api_token: '',
  pushover_enabled: false,
  pushover_alert_failures: false,
};

/**
 * St0r-specific Email & Alerts settings that UrBackup has no storage for.
 * Persisted in St0r's .env (issue #13: they were posted to UrBackup, which
 * silently dropped them, so they vanished on reload). Maps the field name the
 * frontend uses to the .env key it is stored under.
 */
const LOCAL_ALERT_ENV_MAP: Record<string, string> = {
  send_reports: 'ST0R_SEND_REPORTS',
  report_mail_freq: 'ST0R_REPORT_MAIL_FREQ',
  pushover_user_key: 'ST0R_PUSHOVER_USER_KEY',
  pushover_api_token: 'ST0R_PUSHOVER_API_TOKEN',
  pushover_enabled: 'ST0R_PUSHOVER_ENABLED',
  pushover_alert_failures: 'ST0R_PUSHOVER_ALERT_FAILURES',
};
const BOOL_ALERT_KEYS = new Set(['pushover_enabled', 'pushover_alert_failures', 'send_reports']);

/**
 * Retention floor/ceiling pairs. UrBackup treats min_* as a hard floor that even
 * an out-of-space cleanup will not delete below. If a floor is raised above its
 * ceiling, retention silently stops pruning and the volume fills — this is what
 * caused the 2026-08-01 disk-full incident (min_file_incr was 40 vs max of 20).
 */
const RETENTION_PAIRS: { min: string; max: string; label: string }[] = [
  { min: 'min_file_full', max: 'max_file_full', label: 'full file backups' },
  { min: 'min_file_incr', max: 'max_file_incr', label: 'incremental file backups' },
  { min: 'min_image_full', max: 'max_image_full', label: 'full image backups' },
  { min: 'min_image_incr', max: 'max_image_incr', label: 'incremental image backups' },
];

/**
 * Reject a settings save that would leave any retention floor at or above its
 * ceiling. Incoming values are merged over the current ones first, so changing
 * just one side of a pair is still validated against the other.
 */
function validateRetention(
  incoming: Record<string, any>,
  current: Record<string, any>
): string | null {
  const num = (v: any): number | null => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  for (const { min, max, label } of RETENTION_PAIRS) {
    const minVal = num(min in incoming ? incoming[min] : current[min]);
    const maxVal = num(max in incoming ? incoming[max] : current[max]);
    if (minVal === null || maxVal === null) continue;
    if (minVal < 0 || maxVal < 0) {
      return `Retention counts for ${label} cannot be negative`;
    }
    // Equal is fine: UrBackup's emergency cleanup uses min_* in place of max_*
    // (server_cleanup.cpp), so min = max = 1 keeps exactly one (issue #57).
    if (minVal > maxVal) {
      return `Minimum ${label} (${min}=${minVal}) cannot be more than the maximum ` +
        `(${max}=${maxVal}), otherwise an out-of-space cleanup cannot free ` +
        `any space and the storage volume will fill up.`;
    }
  }
  return null;
}

/**
 * Read settings from UrBackup settings database
 */
async function getUrBackupSettings(): Promise<Record<string, string>> {
  try {
    const sqlite3 = await import('sqlite3');
    const { open } = await import('sqlite');

    const settingsDb = await open({
      filename: process.env.URBACKUP_DB_PATH?.replace('backup_server.db', 'backup_server_settings.db') || '/var/urbackup/backup_server_settings.db',
      driver: sqlite3.default.Database,
      mode: sqlite3.default.OPEN_READONLY
    });

    let rows: unknown[];
    try {
      rows = await settingsDb.all(
        'SELECT key, value FROM settings WHERE clientid = 0 OR clientid IS NULL'
      );
    } finally {
      await settingsDb.close().catch(() => undefined);
    }

    const settings: Record<string, string> = {};
    for (const row of rows as any[]) {
      settings[row.key] = row.value || '';
    }

    return settings;
  } catch (error) {
    logger.error('Failed to read UrBackup settings:', error);
    return {};
  }
}

/**
 * Update .env file with new values
 */
async function updateEnvFile(updates: Record<string, string>): Promise<void> {
  const content = await readFile(ENV_FILE, 'utf-8');
  let newContent = content;

  for (const [key, value] of Object.entries(updates)) {
    // Strip newlines to prevent .env injection (a value with \n could inject new KEY=val lines)
    const safeValue = String(value).replace(/[\r\n]/g, '');
    // Escape key so it is safe to embed in a RegExp
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`^${escapedKey}=.*$`, 'm');
    if (regex.test(newContent)) {
      // Use a function replacer so special $ sequences in value are treated literally
      newContent = newContent.replace(regex, () => `${key}=${safeValue}`);
    } else {
      // Add new key if it doesn't exist
      newContent += `\n${key}=${safeValue}`;
    }
  }

  await writeFile(ENV_FILE, newContent, 'utf-8');
}

/**
 * Get UrBackup server settings
 * Tries to fetch from API first, falls back to database-only if API fails
 */
export async function getServerSettings(req: AuthRequest, res: Response): Promise<void> {
  try {
    // Get basic server stats from database
    const stats = await dbService.getServerStats();

    // Get settings from database
    const dbSettings = await getUrBackupSettings();

    // Try to get settings from API, but don't fail if it's not available
    // getSettings() now returns a flat {key: value} map (booleans are JS booleans)
    let urbackupSettings: Record<string, any> = {};
    try {
      urbackupSettings = await urbackupService.getSettings();
      logger.info(`Settings fetched from UrBackup API: ${Object.keys(urbackupSettings).length} settings`);
    } catch (apiError) {
      logger.warn('Could not fetch settings from UrBackup API, using database values only:', apiError);
      // Continue with database-only settings
    }

    // St0r-local Email & Alerts settings, read back from .env (issue #13)
    const localAlertSettings: Record<string, any> = {};
    for (const [field, envKey] of Object.entries(LOCAL_ALERT_ENV_MAP)) {
      const raw = process.env[envKey];
      if (raw === undefined) continue;
      if (BOOL_ALERT_KEYS.has(field)) {
        localAlertSettings[field] = raw === '1' || raw === 'true';
      } else if (field === 'report_mail_freq') {
        const n = parseInt(raw, 10);
        if (!isNaN(n)) localAlertSettings[field] = n;
      } else {
        localAlertSettings[field] = raw;
      }
    }

    // Return settings in the format the frontend expects
    const fqdn = process.env.URBACKUP_SERVER_FQDN || '';
    const settings = {
      // Start with default values
      ...DEFAULT_URBACKUP_SETTINGS,

      // Server configuration from environment
      backupPath: dbSettings.backupfolder || urbackupSettings.backupfolder || process.env.URBACKUP_DB_PATH?.replace('/backup_server.db', '') || '/var/urbackup',
      serverPort: process.env.URBACKUP_SERVER_PORT || '55414',
      serverFqdn: fqdn,
      internet_server: fqdn,  // Frontend uses this field name

      // Stats from database
      totalClients: stats.total_clients || 0,
      onlineClients: stats.online_clients || 0,
      failedClients: stats.failed_clients || 0,

      // Direct SQLite settings as fallback (may include stale/empty values)
      ...dbSettings,

      // UrBackup API settings take priority — authoritative source for settings
      // saved via the API (e.g. mail_server, mail_ssl). Direct SQLite reads can
      // contain stale empty-string rows that would otherwise overwrite API values.
      ...urbackupSettings,

      // Re-pin env-managed fields so they always win over UrBackup's own values
      ...(fqdn ? { serverFqdn: fqdn, internet_server: fqdn } : {}),

      // St0r-local Email & Alerts settings (pushover, report cadence)
      ...localAlertSettings,

      // Note for users
      note: 'Settings shown are defaults or database values. Configure via UrBackup web interface at http://localhost:55414'
    };

    const settingsCount = Object.keys(urbackupSettings).length || Object.keys(dbSettings).length;
    logger.info(`Server settings retrieved: FQDN=${settings.serverFqdn || 'not set'}, Port=${settings.serverPort}, Settings count=${settingsCount}`);
    res.json(settings);
  } catch (error) {
    logger.error('Failed to get server settings:', error);
    res.status(500).json({ error: 'Failed to get server settings' });
  }
}

/**
 * Update server settings
 * Saves settings to UrBackup and st0r-specific settings to .env
 */
export async function setServerSettings(req: AuthRequest, res: Response): Promise<void> {
  try {
    const user = req.user;

    // Only admins can update settings
    if (!user || !user.isAdmin) {
      res.status(403).json({ error: 'Only administrators can update settings' });
      return;
    }

    // Field names only: the body can carry the UrBackup password and Pushover keys.
    logger.debug(`setServerSettings fields: ${Object.keys(req.body || {}).join(', ')}`);

    const { serverFqdn, serverPort, internetServerName, internet_server, urbackup_password, ...urbackupSettings } = req.body;

    // Guard retention floors/ceilings before anything is persisted, so a bad
    // combination is rejected whole rather than half-applied.
    const retentionError = validateRetention(urbackupSettings, await getUrBackupSettings());
    if (retentionError) {
      logger.warn(`Rejected settings save from ${user?.username || 'unknown'}: ${retentionError}`);
      res.status(400).json({ error: retentionError });
      return;
    }

    const envUpdates: Record<string, string> = {};

    // Update FQDN if provided (try all possible field names)
    const fqdn = internet_server || serverFqdn || internetServerName;
    if (fqdn !== undefined && fqdn !== '') {
      envUpdates.URBACKUP_SERVER_FQDN = fqdn;
      process.env.URBACKUP_SERVER_FQDN = fqdn;
      logger.info(`Server FQDN updated by ${user?.username || 'unknown'}: ${fqdn}`);
    }

    // Update port if provided
    if (serverPort !== undefined) {
      const port = parseInt(serverPort);
      if (isNaN(port) || port < 1 || port > 65535) {
        res.status(400).json({ error: 'Invalid port number' });
        return;
      }
      envUpdates.URBACKUP_SERVER_PORT = serverPort;
      process.env.URBACKUP_SERVER_PORT = serverPort;
      logger.info(`Server port updated by ${user?.username || 'unknown'}: ${serverPort}`);
    }

    // Update UrBackup password if provided
    if (urbackup_password !== undefined) {
      envUpdates.URBACKUP_PASSWORD = urbackup_password;
      process.env.URBACKUP_PASSWORD = urbackup_password;
      logger.info(`UrBackup password updated by ${user?.username || 'unknown'}`);
    }

    // Extract St0r-local Email & Alerts settings and persist them to .env.
    // UrBackup has no storage for these, so they must not be forwarded to its
    // API (where they would be silently dropped — issue #13).
    for (const [field, envKey] of Object.entries(LOCAL_ALERT_ENV_MAP)) {
      if (field in urbackupSettings) {
        const v = urbackupSettings[field];
        delete urbackupSettings[field];
        const strVal = (v === true || v === 'true') ? '1'
          : (v === false || v === 'false') ? '0'
          : String(v ?? '');
        envUpdates[envKey] = strVal;
        process.env[envKey] = strVal;
      }
    }

    // Save to .env file
    if (Object.keys(envUpdates).length > 0) {
      await updateEnvFile(envUpdates);
    }

    // Save UrBackup settings to UrBackup API (if any non-st0r settings provided)
    const urbackupKeys = Object.keys(urbackupSettings).filter(key =>
      !['totalClients', 'onlineClients', 'failedClients', 'backupPath', 'note'].includes(key)
    );

    if (urbackupKeys.length > 0) {
      const settingsToSave: any = {};
      urbackupKeys.forEach(key => {
        settingsToSave[key] = urbackupSettings[key];
      });

      try {
        await urbackupService.setSettings(settingsToSave);
        logger.info(`UrBackup settings updated by ${user?.username || 'unknown'}: ${urbackupKeys.join(', ')}`);
        if (urbackupKeys.includes('exclude_files')) syncAllExclusionsSoon(urbackupService);
      } catch (urbackupError) {
        // Non-fatal: env file changes already saved above. UrBackup API may be
        // unavailable or reject the setting — log and continue.
        logger.warn(`Could not push settings to UrBackup API (${urbackupKeys.join(', ')}): ${urbackupError}`);
      }
    }

    // Field names only: values can be passwords and keys.
    audit(req, 'settings.server.update', { fields: Object.keys(req.body || {}).sort() });
    res.json({
      success: true,
      message: 'Settings saved successfully',
      settings: {
        serverFqdn: process.env.URBACKUP_SERVER_FQDN || '',
        serverPort: process.env.URBACKUP_SERVER_PORT || '55414'
      }
    });
  } catch (error) {
    logger.error('Failed to set server settings:', error);
    res.status(500).json({ error: 'Failed to set server settings' });
  }
}
