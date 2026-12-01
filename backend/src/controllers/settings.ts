import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.js';
import { logger } from '../utils/logger.js';
import { audit } from '../utils/audit.js';
import { readFile, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { UrBackupService } from '../services/urbackup.js';
import { openUrBackupSettingsDbReadWrite } from '../config/urbackupDb.js';

// Resolve .env relative to this file so it works in both dev (src/controllers/)
// and production (dist/controllers/) without hardcoding the install path.
const ENV_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../.env');

interface Settings {
  urbackupServerHost: string;
  urbackupServerPort: string;
  urbackupServerFqdn: string;
  corsLock: boolean;
}

/**
 * Parse .env file into key-value pairs
 */
async function parseEnvFile(): Promise<Record<string, string>> {
  if (!existsSync(ENV_FILE)) {
    return {};
  }

  const content = await readFile(ENV_FILE, 'utf-8');
  const env: Record<string, string> = {};

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = trimmed.match(/^([^=]+)=(.*)$/);
    if (match) {
      env[match[1]] = match[2];
    }
  }

  return env;
}

/**
 * Update .env file with new values.
 *
 * Strip \r and \n from values — without this, a value containing a newline lets
 * the caller inject arbitrary new .env lines (e.g. overwriting JWT_SECRET).
 * Use a function replacer so $1/$& in the value aren't treated specially.
 */
async function updateEnvFile(updates: Record<string, string>): Promise<void> {
  const content = await readFile(ENV_FILE, 'utf-8');
  let newContent = content;

  for (const [key, value] of Object.entries(updates)) {
    const safeValue = String(value).replace(/[\r\n]/g, '');
    const regex = new RegExp(`^${key}=.*$`, 'm');
    if (regex.test(newContent)) {
      newContent = newContent.replace(regex, () => `${key}=${safeValue}`);
    } else {
      newContent += `\n${key}=${safeValue}`;
    }
  }

  await writeFile(ENV_FILE, newContent, 'utf-8');
}

/**
 * Get current settings
 */
export async function getSettings(req: AuthRequest, res: Response): Promise<void> {
  try {
    const env = await parseEnvFile();

    const settings: Settings = {
      urbackupServerHost: env.URBACKUP_SERVER_HOST || '',
      urbackupServerPort: env.URBACKUP_SERVER_PORT || '55414',
      urbackupServerFqdn: env.URBACKUP_SERVER_FQDN || '',
      // Locked unless explicitly turned off (SEC-8).
      corsLock: env.CORS_LOCK !== 'false',
    };

    res.json(settings);
  } catch (error: any) {
    logger.error('Failed to get settings:', error);
    res.status(500).json({
      error: 'Failed to get settings',
      message: 'An internal error occurred'
    });
  }
}

/**
 * Update settings
 */
export async function updateSettings(req: AuthRequest, res: Response): Promise<void> {
  try {
    const user = req.user;

    // Only admins can update settings
    if (!user || !user.isAdmin) {
      res.status(403).json({ error: 'Only administrators can update settings' });
      return;
    }

    const { urbackupServerHost, urbackupServerPort, urbackupServerFqdn, corsLock } = req.body;

    if (!urbackupServerPort) {
      res.status(400).json({ error: 'Server port is required' });
      return;
    }

    // Validate port number
    const port = parseInt(urbackupServerPort);
    if (isNaN(port) || port < 1 || port > 65535) {
      res.status(400).json({ error: 'Invalid port number' });
      return;
    }

    const updates: Record<string, string> = {
      URBACKUP_SERVER_PORT: urbackupServerPort,
      CORS_LOCK: corsLock === true ? 'true' : 'false',
    };

    // Update .env file
    if (urbackupServerHost !== undefined) {
      updates.URBACKUP_SERVER_HOST = urbackupServerHost;
      updates.URBACKUP_SERVER_FQDN = urbackupServerHost; // keep in sync
    }
    if (urbackupServerFqdn !== undefined) {
      updates.URBACKUP_SERVER_FQDN = urbackupServerFqdn;
    }

    await updateEnvFile(updates);

    // Update process.env for immediate effect
    if (urbackupServerHost !== undefined) {
      process.env.URBACKUP_SERVER_HOST = urbackupServerHost;
      process.env.URBACKUP_SERVER_FQDN = urbackupServerHost; // keep in sync
    }
    process.env.URBACKUP_SERVER_PORT = urbackupServerPort;
    if (urbackupServerFqdn !== undefined) {
      process.env.URBACKUP_SERVER_FQDN = urbackupServerFqdn;
    }
    process.env.CORS_LOCK = corsLock === true ? 'true' : 'false';

    logger.info(`Settings updated by ${user?.username || 'unknown'}: FQDN=${urbackupServerFqdn || 'not set'}, Host=${urbackupServerHost || 'not set'}, Port=${urbackupServerPort}`);

    // Push internet_server to UrBackup so generated installers embed the correct server address
    const fqdnForUrBackup = urbackupServerFqdn || urbackupServerHost;
    if (fqdnForUrBackup) {
      // Try API first; fall back to a direct DB write
      let pushedViaApi = false;
      try {
        const urbackupService = new UrBackupService();
        await urbackupService.setSettings({ internet_server: fqdnForUrBackup });
        logger.info(`Pushed internet_server=${fqdnForUrBackup} to UrBackup via API`);
        pushedViaApi = true;
      } catch (urbackupErr) {
        logger.warn(`Could not push internet_server to UrBackup API (non-fatal): ${urbackupErr}`);
      }

      if (!pushedViaApi) {
        // Direct DB write as fallback
        // Validate FQDN: only allow hostname-safe characters (letters, digits, dots, hyphens)
        // This prevents SQL injection since the character set excludes quotes and semicolons
        if (!/^[a-zA-Z0-9.-]+$/.test(fqdnForUrBackup)) {
          logger.warn(`FQDN contains invalid characters, skipping DB write: ${fqdnForUrBackup}`);
        } else {
          // The service user writes UrBackup's settings database through the
          // urbackup group, as elsewhere. (No unique key: DELETE, then INSERT.)
          let db;
          try {
            db = await openUrBackupSettingsDbReadWrite();
            await db.run("DELETE FROM settings WHERE key = 'internet_server' AND clientid = 0");
            await db.run("INSERT INTO settings (key, value, clientid) VALUES ('internet_server', ?, 0)", [fqdnForUrBackup]);
            logger.info(`Wrote internet_server=${fqdnForUrBackup} to UrBackup DB directly`);
          } catch (err: any) {
            logger.warn(`Could not write internet_server to UrBackup DB: ${err?.message ?? err}`);
          } finally {
            await db?.close().catch(() => undefined);
          }
        }
      }
    }

    audit(req, 'settings.update', { fields: Object.keys(req.body || {}).sort() });
    res.json({
      success: true,
      message: 'Settings updated successfully',
      settings: {
        urbackupServerHost: urbackupServerHost || '',
        urbackupServerPort,
        urbackupServerFqdn: urbackupServerFqdn || ''
      }
    });
  } catch (error: any) {
    logger.error('Failed to update settings:', error);
    res.status(500).json({
      error: 'Failed to update settings',
      message: 'An internal error occurred'
    });
  }
}
