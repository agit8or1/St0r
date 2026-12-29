import { Request, Response } from 'express';
import { query } from '../config/database.js';
import { encrypt, decrypt } from '../services/secrets.js';
import { agentGet, agentPost, pingAgent, normalizeFingerprint } from '../services/agentClient.js';
import { testSshConnection, installAgentViaSsh, AGENT_TLS_FINGERPRINT_CMD } from '../services/serverSsh.js';
import { logger } from '../utils/logger.js';
import { runHelper, HelperMissingError } from '../utils/privileged.js';
import { storAddressFor } from '../utils/localAddress.js';
import { isIP } from 'net';
import { transportConfig } from '../utils/transport.js';
import { inspectCertificate, certificateTarget, CertificateInfo } from '../services/certificateMonitor.js';
import { randomUUID } from 'crypto';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { existsSync, readFileSync } from 'fs';

// Also import local system functions for the "local" server
import { execFile } from 'child_process';
import { promisify } from 'util';
import { readFile } from 'fs/promises';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));

// Path to the bundled agent directory (relative to this compiled file location)
function getAgentDir(): string {
  // In production: /opt/urbackup-gui/backend/dist/controllers/ → /opt/urbackup-gui/agent
  // In dev: /home/administrator/St0r/backend/src/controllers/ → /home/administrator/St0r/agent
  const candidates = [
    resolve(__dirname, '../../../agent'),
    resolve(__dirname, '../../../../agent'),
    resolve(__dirname, '../../agent'),
  ];
  for (const c of candidates) {
    if (existsSync(c + '/install.sh')) return c;
  }
  return resolve(__dirname, '../../../agent');
}

/** Version of the agent this St0r ships (agent/package.json), or null. */
export function bundledAgentVersion(): string | null {
  try {
    const v = JSON.parse(readFileSync(getAgentDir() + '/package.json', 'utf-8')).version;
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** True when `running` is an older x.y.z than `bundled`. Agents before 1.1.0 report 1.0.0. */
export function agentUpdateAvailable(running: string | undefined, bundled: string | null): boolean {
  const parse = (v: string) => v.split(/[.+-]/).slice(0, 3).map((n) => parseInt(n, 10));
  if (!running || !bundled) return false;
  const a = parse(running), b = parse(bundled);
  if ([...a, ...b].some((n) => Number.isNaN(n))) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

// ---- Ensure managed_servers table exists ----
async function ensureTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS managed_servers (
      id            CHAR(36)      NOT NULL,
      name          VARCHAR(255)  NOT NULL,
      is_local      TINYINT(1)    NOT NULL DEFAULT 0,
      host          VARCHAR(255)  NULL,
      agent_port    INT           NOT NULL DEFAULT 7420,
      agent_api_key_encrypted TEXT NULL,
      agent_tls_fingerprint CHAR(64) NULL,
      ssh_port      INT           NOT NULL DEFAULT 22,
      ssh_user      VARCHAR(100)  NULL,
      auth_type     ENUM('ssh_key','password') NULL,
      ssh_private_key_encrypted TEXT NULL,
      ssh_password_encrypted TEXT  NULL,
      ssh_known_host_fingerprint TEXT NULL,
      agent_installed TINYINT(1)  NOT NULL DEFAULT 0,
      install_token CHAR(64)      NULL,
      install_token_expires BIGINT NULL,
      last_seen     BIGINT        NULL,
      notes         TEXT          NULL,
      enabled       TINYINT(1)    NOT NULL DEFAULT 1,
      sort_order    INT           NOT NULL DEFAULT 0,
      created_at    TIMESTAMP     DEFAULT CURRENT_TIMESTAMP,
      updated_at    TIMESTAMP     DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  // Add token columns to existing installs (idempotent)
  try {
    await query('ALTER TABLE managed_servers ADD COLUMN install_token CHAR(64) NULL');
  } catch { /* already exists */ }
  try {
    await query('ALTER TABLE managed_servers ADD COLUMN install_token_expires BIGINT NULL');
  } catch { /* already exists */ }
  try {
    await query('ALTER TABLE managed_servers ADD COLUMN agent_tls_fingerprint CHAR(64) NULL AFTER agent_api_key_encrypted');
  } catch { /* already exists */ }

  // Seed local server if none exist
  const rows: any[] = await query('SELECT id FROM managed_servers WHERE is_local = 1 LIMIT 1');
  if (!rows.length) {
    const id = randomUUID();
    await query(
      'INSERT INTO managed_servers (id, name, is_local, agent_installed, enabled) VALUES (?, ?, 1, 1, 1)',
      [id, 'This Server']
    );
    logger.info('[servers] Seeded local server entry');
  }
}

ensureTable().catch(e => logger.error('[servers] ensureTable failed:', e));

// ---- Helpers ----

function safeDecrypt(encrypted: string | null): string | null {
  if (!encrypted) return null;
  try { return decrypt(encrypted); } catch { return null; }
}

function buildAgentRef(row: any) {
  return {
    id: row.id,
    host: row.host,
    agent_port: row.agent_port,
    agent_api_key_encrypted: row.agent_api_key_encrypted,
    decryptedKey: safeDecrypt(row.agent_api_key_encrypted) || '',
    tls_fingerprint: row.agent_tls_fingerprint || null,
  };
}

/**
 * Reads an optional fingerprint from a request body. Missing or empty gives
 * null; anything else must be a SHA-256 fingerprint.
 */
function fingerprintFromBody(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return { ok: true, value: null };
  const fp = normalizeFingerprint(value);
  return fp ? { ok: true, value: fp } : { ok: false };
}

// Sanitize a row for API response (strip encrypted fields)
function sanitizeRow(row: any) {
  const { ssh_private_key_encrypted, ssh_password_encrypted, agent_api_key_encrypted, ...safe } = row;
  return {
    ...safe,
    has_ssh_key: !!ssh_private_key_encrypted,
    has_ssh_password: !!ssh_password_encrypted,
    has_agent_key: !!agent_api_key_encrypted,
  };
}

// ---- Controllers ----

export async function listServers(req: Request, res: Response) {
  try {
    const rows: any[] = await query('SELECT * FROM managed_servers ORDER BY is_local DESC, sort_order ASC, name ASC');
    res.json(rows.map(sanitizeRow));
  } catch (e: any) {
    logger.error('[servers] listServers:', e);
    res.status(500).json({ error: 'Failed to list servers' });
  }
}

export async function getServer(req: Request, res: Response) {
  try {
    const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
    if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
    res.json(sanitizeRow(rows[0]));
  } catch (e: any) {
    logger.error('[servers] getServer:', e);
    res.status(500).json({ error: 'Failed to get server' });
  }
}

export async function addServer(req: Request, res: Response) {
  const user = (req as any).user;
  if (!user?.isAdmin) { res.status(403).json({ error: 'Admins only' }); return; }

  const { name, host, agent_port, notes, ssh_port, ssh_user, auth_type, ssh_private_key, ssh_password } = req.body;
  if (!name?.trim()) { res.status(400).json({ error: 'name is required' }); return; }
  if (!host?.trim()) { res.status(400).json({ error: 'host is required' }); return; }

  try {
    const id = randomUUID();
    await query(
      `INSERT INTO managed_servers
       (id, name, is_local, host, agent_port, ssh_port, ssh_user, auth_type,
        ssh_private_key_encrypted, ssh_password_encrypted, notes, enabled)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        id, name.trim(), host.trim(),
        parseInt(agent_port || '7420'),
        parseInt(ssh_port || '22'),
        ssh_user || 'root',
        auth_type || 'ssh_key',
        ssh_private_key ? encrypt(ssh_private_key) : null,
        ssh_password ? encrypt(ssh_password) : null,
        notes || null,
      ]
    );
    const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [id]);
    res.status(201).json(sanitizeRow(rows[0]));
  } catch (e: any) {
    logger.error('[servers] addServer:', e);
    res.status(500).json({ error: 'Failed to add server' });
  }
}

export async function updateServer(req: Request, res: Response) {
  const user = (req as any).user;
  if (!user?.isAdmin) { res.status(403).json({ error: 'Admins only' }); return; }

  const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
  if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
  const existing = rows[0];

  const { name, host, agent_port, notes, ssh_port, ssh_user, auth_type, ssh_private_key, ssh_password, agent_api_key, enabled } = req.body;

  try {
    await query(
      `UPDATE managed_servers SET
        name = ?,
        host = ?,
        agent_port = ?,
        ssh_port = ?,
        ssh_user = ?,
        auth_type = ?,
        ssh_private_key_encrypted = ?,
        ssh_password_encrypted = ?,
        agent_api_key_encrypted = ?,
        notes = ?,
        enabled = ?,
        updated_at = NOW()
       WHERE id = ?`,
      [
        name?.trim() || existing.name,
        existing.is_local ? null : (host?.trim() || existing.host),
        parseInt(agent_port || existing.agent_port),
        parseInt(ssh_port || existing.ssh_port),
        ssh_user || existing.ssh_user,
        auth_type || existing.auth_type,
        ssh_private_key ? encrypt(ssh_private_key) : existing.ssh_private_key_encrypted,
        ssh_password ? encrypt(ssh_password) : existing.ssh_password_encrypted,
        agent_api_key ? encrypt(agent_api_key) : existing.agent_api_key_encrypted,
        notes !== undefined ? notes : existing.notes,
        enabled !== undefined ? (enabled ? 1 : 0) : existing.enabled,
        req.params.id,
      ]
    );
    const updated: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
    res.json(sanitizeRow(updated[0]));
  } catch (e: any) {
    logger.error('[servers] updateServer:', e);
    res.status(500).json({ error: 'Failed to update server' });
  }
}

export async function deleteServer(req: Request, res: Response) {
  const user = (req as any).user;
  if (!user?.isAdmin) { res.status(403).json({ error: 'Admins only' }); return; }

  const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
  if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
  if (rows[0].is_local) { res.status(400).json({ error: 'Cannot delete the local server' }); return; }

  try {
    await query('DELETE FROM managed_servers WHERE id = ?', [req.params.id]);
    res.json({ success: true });
  } catch (e: any) {
    logger.error('[servers] deleteServer:', e);
    res.status(500).json({ error: 'Failed to delete server' });
  }
}

// ---- Metrics ----

export async function getMetrics(req: Request, res: Response) {
  try {
    const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
    if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
    const server = rows[0];

    if (server.is_local) {
      // Use local /proc files (same as system.ts)
      const [statRaw, cpuinfoRaw, memRaw, netRaw, uptimeRaw, hostnameRaw] = await Promise.all([
        readFile('/proc/stat', 'utf-8'),
        readFile('/proc/cpuinfo', 'utf-8'),
        readFile('/proc/meminfo', 'utf-8'),
        readFile('/proc/net/dev', 'utf-8'),
        readFile('/proc/uptime', 'utf-8'),
        readFile('/proc/sys/kernel/hostname', 'utf-8'),
      ]);
      const { stdout: dfOut } = await execFileAsync('df', ['-B1', '/']);

      // CPU
      const cpuLine = statRaw.split('\n').find(l => l.startsWith('cpu '))!;
      const f = cpuLine.trim().split(/\s+/).slice(1).map(Number);
      const idle = f[3] + (f[4] || 0);
      const total = f.reduce((a, b) => a + b, 0);
      const cores = (cpuinfoRaw.match(/^processor\s*:/gm) || []).length || 1;
      const modelMatch = cpuinfoRaw.match(/^model name\s*:\s*(.+)/m);
      const cpu = { usage: 0, cores, model: modelMatch ? modelMatch[1].trim() : 'Unknown', _total: total, _idle: idle };

      // Memory
      const getKB = (key: string) => { const m = memRaw.match(new RegExp(`^${key}:\\s+(\\d+)`, 'm')); return m ? parseInt(m[1]) * 1024 : 0; };
      const memTotal = getKB('MemTotal');
      const memAvail = getKB('MemAvailable');
      const memory = { total: memTotal, used: memTotal - memAvail, free: memAvail, usagePercent: memTotal > 0 ? Math.round(((memTotal - memAvail) / memTotal) * 100) : 0 };

      // Disk
      const dfLines = dfOut.trim().split('\n');
      const dfParts = dfLines[1].trim().split(/\s+/);
      const diskTotal = parseInt(dfParts[1]);
      const diskUsed = parseInt(dfParts[2]);
      const diskAvail = parseInt(dfParts[3]);
      const disk = { total: diskTotal, used: diskUsed, available: diskAvail, usagePercent: diskTotal > 0 ? Math.round((diskUsed / diskTotal) * 100) : 0 };

      // Network (simplified — no delta state in this path, just 0)
      let iface = 'eth0';
      for (const line of netRaw.split('\n').slice(2)) {
        const m = line.match(/^\s*(\w+):/);
        if (m && m[1] !== 'lo') { iface = m[1]; break; }
      }
      const network = { iface, rxBytesPerSec: 0, txBytesPerSec: 0 };

      const uptime = Math.floor(parseFloat(uptimeRaw.split(' ')[0]));

      // Update last_seen
      await query('UPDATE managed_servers SET last_seen = ? WHERE id = ?', [Date.now(), req.params.id]);

      res.json({ cpu, memory, disk, network, uptime, hostname: hostnameRaw.trim() });
      return;
    }

    // Remote: call agent
    if (!server.agent_installed || !server.agent_api_key_encrypted) {
      res.status(400).json({ error: 'Agent not installed on this server' });
      return;
    }
    const agentRef = buildAgentRef(server);
    const data = await agentGet(agentRef, '/metrics');
    await query('UPDATE managed_servers SET last_seen = ? WHERE id = ?', [Date.now(), req.params.id]);
    res.json(data);
  } catch (e: any) {
    logger.error('[servers] getMetrics:', e);
    res.status(500).json({ error: e.message || 'Failed to get metrics' });
  }
}

// ---- Test SSH ----

export async function testSsh(req: Request, res: Response) {
  const user = (req as any).user;
  if (!user?.isAdmin) { res.status(403).json({ error: 'Admins only' }); return; }

  const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
  if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
  const server = rows[0];
  if (server.is_local) { res.status(400).json({ error: 'Not applicable for local server' }); return; }

  const result = await testSshConnection({
    host: server.host,
    ssh_port: server.ssh_port || 22,
    ssh_user: server.ssh_user || 'root',
    auth_type: server.auth_type || 'ssh_key',
    ssh_private_key: safeDecrypt(server.ssh_private_key_encrypted) || undefined,
    ssh_password: safeDecrypt(server.ssh_password_encrypted) || undefined,
    ssh_known_host_fingerprint: server.ssh_known_host_fingerprint,
  });

  if (result.ok && result.fingerprint) {
    await query('UPDATE managed_servers SET ssh_known_host_fingerprint = ? WHERE id = ?', [result.fingerprint, server.id]);
  }

  res.json(result);
}

// ---- Install Agent ----

export async function installAgent(req: Request, res: Response) {
  const user = (req as any).user;
  if (!user?.isAdmin) { res.status(403).json({ error: 'Admins only' }); return; }

  const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
  if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
  const server = rows[0];
  if (server.is_local) { res.status(400).json({ error: 'Not applicable for local server' }); return; }

  if (!server.ssh_user || (!server.ssh_private_key_encrypted && !server.ssh_password_encrypted)) {
    res.status(400).json({ error: 'SSH credentials required for agent installation' });
    return;
  }

  const agentDir = getAgentDir();
  if (!existsSync(agentDir + '/install.sh')) {
    res.status(500).json({ error: `Agent files not found at ${agentDir}` });
    return;
  }

  const result = await installAgentViaSsh(
    {
      host: server.host,
      ssh_port: server.ssh_port || 22,
      ssh_user: server.ssh_user,
      auth_type: server.auth_type || 'ssh_key',
      ssh_private_key: safeDecrypt(server.ssh_private_key_encrypted) || undefined,
      ssh_password: safeDecrypt(server.ssh_password_encrypted) || undefined,
      ssh_known_host_fingerprint: server.ssh_known_host_fingerprint,
    },
    agentDir,
    server.agent_port || 7420,
    { update: req.body?.update === true || req.query.update === '1' }
  );

  if (result.ok && result.apiKey) {
    // No fingerprint means the agent has a certificate of its own, which is
    // then verified against CAs.
    await query(
      'UPDATE managed_servers SET agent_installed = 1, agent_api_key_encrypted = ?, agent_tls_fingerprint = ?, updated_at = NOW() WHERE id = ?',
      [encrypt(result.apiKey), result.tlsFingerprint || null, server.id]
    );
    logger.info(`[servers] Agent installed on ${server.host} (id: ${server.id}, TLS ${result.tlsFingerprint ? 'pinned' : 'CA-verified'})`);
    res.json({ success: true, message: 'Agent installed successfully' });
  } else {
    res.status(500).json({ success: false, error: result.error || 'Installation failed' });
  }
}

// ---- Manual agent key registration ----
export async function registerAgentKey(req: Request, res: Response) {
  const user = (req as any).user;
  if (!user?.isAdmin) { res.status(403).json({ error: 'Admins only' }); return; }

  const { api_key, tls_fingerprint } = req.body;
  if (!api_key?.trim()) { res.status(400).json({ error: 'api_key is required' }); return; }
  const fp = fingerprintFromBody(tls_fingerprint);
  if (!fp.ok) { res.status(400).json({ error: 'tls_fingerprint must be a SHA-256 fingerprint (64 hex digits, colons optional)' }); return; }

  const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
  if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
  const server = rows[0];
  if (server.is_local) { res.status(400).json({ error: 'Not applicable for local server' }); return; }

  // A fingerprint given here replaces the stored one; without one, keep it.
  const fingerprint = fp.value ?? server.agent_tls_fingerprint ?? null;

  // Verify the key works before saving
  const agentRef = buildAgentRef({ ...server, agent_tls_fingerprint: fingerprint });
  agentRef.decryptedKey = api_key.trim();
  const pingResult = await pingAgent(agentRef);
  if (!pingResult.ok) {
    res.status(400).json({ error: `Could not connect to agent: ${pingResult.error}` });
    return;
  }

  await query(
    'UPDATE managed_servers SET agent_installed = 1, agent_api_key_encrypted = ?, agent_tls_fingerprint = ?, updated_at = NOW() WHERE id = ?',
    [encrypt(api_key.trim()), fingerprint, server.id]
  );
  res.json({ success: true, latencyMs: pingResult.latencyMs });
}

// ---- Ping Agent ----
export async function pingAgentEndpoint(req: Request, res: Response) {
  const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
  if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
  const server = rows[0];

  if (server.is_local) {
    res.json({ ok: true, latencyMs: 0 });
    return;
  }
  if (!server.agent_installed) {
    res.json({ ok: false, error: 'Agent not installed' });
    return;
  }

  const result = await pingAgent(buildAgentRef(server));
  if (result.ok) {
    await query('UPDATE managed_servers SET last_seen = ? WHERE id = ?', [Date.now(), server.id]);
  }
  // Agents do not update themselves; tell the UI when this one is behind.
  // Agents before 1.1.0 reported a fixed "1.0.0".
  const latestVersion = bundledAgentVersion();
  res.json({ ...result, latestVersion, updateAvailable: result.ok && agentUpdateAvailable(result.version ?? '1.0.0', latestVersion) });
}

// ---- OS Updates ----

export async function getOsUpdates(req: Request, res: Response) {
  try {
    const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
    if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
    const server = rows[0];

    if (server.is_local) {
      // Use cached apt data — no sudo needed, and apt-get update runs as root during Apply OS Updates
      const { stdout } = await execFileAsync('apt', ['list', '--upgradable', '--quiet=2']);
      const packages = stdout.trim().split('\n').filter((l: string) => l && !l.startsWith('Listing') && l.trim() !== '');
      res.json({ count: packages.length, packages: packages.slice(0, 50) });
      return;
    }

    const data = await agentGet(buildAgentRef(server), '/os-updates', 30000);
    res.json(data);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
}

export async function triggerOsUpdate(req: Request, res: Response) {
  const user = (req as any).user;
  if (!user?.isAdmin) { res.status(403).json({ error: 'Admins only' }); return; }

  try {
    const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
    if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
    const server = rows[0];

    if (server.is_local) {
      // Root-owned helper: resets the unit and log, runs apt-get upgrade in the background.
      try {
        await runHelper('os-update');
      } catch (err: any) {
        logger.error('[servers] os-update error:', err);
        res.status(err instanceof HelperMissingError ? 503 : 500).json({ error: err.message });
        return;
      }
      res.json({ success: true });
      return;
    }

    const data = await agentPost(buildAgentRef(server), '/os-update');
    res.json(data);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
}

export async function getOsUpdateLog(req: Request, res: Response) {
  try {
    const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
    if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
    const server = rows[0];

    if (server.is_local) {
      const logFile = '/var/log/stor-os-update.log';
      let log = '';
      try { log = await readFile(logFile, 'utf-8'); } catch { /* not exists */ }
      let inProgress = false;
      try {
        const { stdout } = await execFileAsync('systemctl', ['is-active', 'stor-local-os-update']);
        inProgress = ['active', 'activating'].includes(stdout.trim());
      } catch { /* not running */ }
      res.json({ log, inProgress });
      return;
    }

    const data = await agentGet(buildAgentRef(server), '/os-update-log');
    res.json(data);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
}

// ---- Reboot ----

export async function rebootServer(req: Request, res: Response) {
  const user = (req as any).user;
  if (!user?.isAdmin) { res.status(403).json({ error: 'Admins only' }); return; }

  try {
    const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
    if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
    const server = rows[0];

    if (server.is_local) {
      res.json({ success: true, message: 'Rebooting in 5 seconds' });
      setTimeout(async () => {
        try { await runHelper('reboot'); } catch (e) { logger.error('[servers] reboot:', e); }
      }, 5000);
      return;
    }

    const data = await agentPost(buildAgentRef(server), '/reboot');
    res.json(data);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
}

// ---- St0r update (remote only — local already handled by system.ts) ----

export async function getStorVersion(req: Request, res: Response) {
  try {
    const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
    if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
    const server = rows[0];

    if (server.is_local) {
      // Local version from version.json
      let installed = 'unknown';
      try {
        const vf = resolve(__dirname, '../../../../version.json');
        const vfAlt = resolve(__dirname, '../../../version.json');
        const vfPath = existsSync(vf) ? vf : vfAlt;
        if (existsSync(vfPath)) {
          const v = JSON.parse(await readFile(vfPath, 'utf-8'));
          installed = v.version || 'unknown';
        }
      } catch { /* ok */ }
      res.json({ installed });
      return;
    }

    const data = await agentGet(buildAgentRef(server), '/stor-version');
    res.json(data);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
}

export async function triggerStorUpdate(req: Request, res: Response) {
  const user = (req as any).user;
  if (!user?.isAdmin) { res.status(403).json({ error: 'Admins only' }); return; }

  const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
  if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
  const server = rows[0];
  if (server.is_local) { res.status(400).json({ error: 'Use /api/system-update/update for local St0r updates' }); return; }

  try {
    const data = await agentPost(buildAgentRef(server), '/stor-update');
    res.json(data);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
}

export async function getStorUpdateLog(req: Request, res: Response) {
  const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
  if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
  const server = rows[0];
  if (server.is_local) { res.status(400).json({ error: 'Use /api/system-update/update-log for local' }); return; }

  try {
    const data = await agentGet(buildAgentRef(server), '/stor-update-log');
    res.json(data);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
}

// ---- UrBackup version (remote) ----

export async function getUrBackupVersion(req: Request, res: Response) {
  const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
  if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
  const server = rows[0];
  if (server.is_local) { res.status(400).json({ error: 'Use /api/system-update/urbackup-version for local' }); return; }

  try {
    const data = await agentGet(buildAgentRef(server), '/urbackup-version');
    res.json(data);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
}

// ---- Install Token + Command ----

/**
 * The HTTPS address agents reach St0r at, or null when none is configured
 * (SEC-11: never a plain-HTTP fallback). ST0R_PUBLIC_URL, else the FQDN.
 */
export function getStorBaseUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const cfg = transportConfig(env);
  return cfg.publicUrl && cfg.publicUrl.startsWith('https://') ? cfg.publicUrl : null;
}

const NO_BASE_URL = 'St0r has no HTTPS address for agents to download from. Set the public name in Settings (FQDN) '
  + 'or ST0R_PUBLIC_URL=https://<name> in backend/.env, then generate the command again.';

/**
 * curl options for the agent installer. A certificate this server trusts needs
 * none (curl verifies it as usual). A self-signed or internal-CA certificate
 * the agent host may not trust is pinned by public key: curl then accepts
 * exactly that key and nothing else, so no unverified connection is made.
 */
export function agentCurlTlsOptions(cert: Pick<CertificateInfo, 'trusted' | 'publicKeyPin' | 'daysLeft'> | null): string {
  if (!cert || cert.trusted) return '';
  return `--insecure --pinnedpubkey '${cert.publicKeyPin}'`;
}

async function servedCertificate(): Promise<CertificateInfo | null> {
  const target = certificateTarget(transportConfig(process.env));
  if (!target) return null;
  try { return await inspectCertificate(target); } catch (e: any) {
    logger.warn(`[servers] could not read St0r's own certificate for the agent installer: ${e.message}`);
    return null;
  }
}

/**
 * The one-line agent install command. With St0r's address known (same private
 * network) the agent is told to accept only that address; otherwise it locks
 * itself to the first address that presents its API key, which is St0r
 * registering it moments later.
 */
export function agentInstallCommand(baseUrl: string, token: string, agentPort: number, storAddress: string | null, curlTls = ''): string {
  const allowed = storAddress && isIP(storAddress) ? ` STOR_AGENT_ALLOWED_IPS=${storAddress}` : '';
  const tls = curlTls ? `${curlTls} ` : '';
  return `curl -fsSL ${tls}"${baseUrl}/api/agent-install/${token}" | sudo AGENT_PORT=${agentPort}${allowed} bash`;
}

export async function generateInstallToken(req: Request, res: Response) {
  const user = (req as any).user;
  if (!user?.isAdmin) { res.status(403).json({ error: 'Admins only' }); return; }

  const rows: any[] = await query('SELECT * FROM managed_servers WHERE id = ?', [req.params.id]);
  if (!rows.length) { res.status(404).json({ error: 'Server not found' }); return; }
  const server = rows[0];
  if (server.is_local) { res.status(400).json({ error: 'Not applicable for local server' }); return; }

  // Generate a 32-byte random token (64 hex chars), valid for 24 hours
  const { randomBytes } = await import('crypto');
  const token = randomBytes(32).toString('hex');
  const expires = Date.now() + 24 * 60 * 60 * 1000;

  await query(
    'UPDATE managed_servers SET install_token = ?, install_token_expires = ? WHERE id = ?',
    [token, expires, server.id]
  );

  const baseUrl = getStorBaseUrl();
  if (!baseUrl) { res.status(409).json({ error: NO_BASE_URL }); return; }
  const agentPort = server.agent_port || 7420;
  const storAddress = await storAddressFor(server.host, agentPort);
  const cert = await servedCertificate();
  const command = agentInstallCommand(baseUrl, token, agentPort, storAddress, agentCurlTlsOptions(cert));

  logger.info(`[servers] Install token generated for server ${server.id} by ${user.username}`);
  res.json({ token, command, expires, baseUrl, storAddress, tlsPinned: !!agentCurlTlsOptions(cert) });
}

/**
 * Public endpoint — serves a dynamic bash install script.
 * The token identifies which server entry to register against.
 * No auth header required (token IS the auth).
 */
export async function serveInstallScript(req: Request<{ token: string }>, res: Response) {
  const { token } = req.params;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    res.status(400).send('Invalid token\n');
    return;
  }

  const rows: any[] = await query(
    'SELECT * FROM managed_servers WHERE install_token = ? AND install_token_expires > ? LIMIT 1',
    [token, Date.now()]
  );
  if (!rows.length) {
    res.status(410).send('# Install token not found or expired.\n# Generate a new one in St0r > Servers.\n');
    return;
  }

  const server = rows[0];
  const baseUrl = getStorBaseUrl();
  if (!baseUrl) { res.status(503).send(`# ${NO_BASE_URL}\n`); return; }
  const agentPort = server.agent_port || 7420;
  const storAddress = await storAddressFor(server.host, agentPort);
  const defaultAllowed = storAddress && isIP(storAddress) ? storAddress : '';
  // Same certificate handling as the command that fetched this script.
  const curlTls = agentCurlTlsOptions(await servedCertificate());

  // Build and serve the install script dynamically. \$ marks a shell variable,
  // as opposed to a ${} interpolated here.
  /* eslint-disable no-useless-escape */
  const script = `#!/usr/bin/env bash
set -e

STOR_SERVER="${baseUrl}"
SERVER_ID="${server.id}"
REGISTER_TOKEN="${token}"
# TLS options for talking to St0r: empty when its certificate is publicly trusted,
# otherwise a public-key pin so only St0r's own certificate is accepted.
STOR_CURL_TLS="${curlTls.replace(/'/g, '')}"
AGENT_PORT="\${AGENT_PORT:-${agentPort}}"
# Addresses the agent accepts requests from (St0r's, as this host sees it).
ALLOWED_IPS="\${STOR_AGENT_ALLOWED_IPS:-${defaultAllowed}}"

echo "=== St0r Agent Installer ==="
echo "  Server: \$STOR_SERVER"
echo "  Agent port: \$AGENT_PORT"
if [ -n "\$ALLOWED_IPS" ]; then
  echo "  Accepts requests from: \$ALLOWED_IPS"
else
  echo "  Accepts requests from: the first address that presents the agent's API key"
  echo "    (St0r, when it registers the agent). To name St0r's address instead, re-run"
  echo "    with STOR_AGENT_ALLOWED_IPS=<address> after sudo."
fi
echo ""

# Require root
if [ "\$(id -u)" != "0" ]; then
  echo "ERROR: Run with sudo" >&2
  exit 1
fi

# Install Node.js 24 if Node.js is missing or older than 22 (the oldest supported release)
if ! command -v node &>/dev/null || [[ "\$(node --version 2>/dev/null | cut -d. -f1 | tr -d 'v')" -lt 22 ]]; then
  echo "--- Installing Node.js 24 ---"
  apt-get update -qq
  (
    setup_dir=$(mktemp -d /tmp/stor-nodesource.XXXXXXXXXX) || exit 1
    trap 'rm -rf -- "$setup_dir"' EXIT
    curl -q -fsS --proto '=https' --max-time 120 --output "$setup_dir/setup.sh" "https://raw.githubusercontent.com/nodesource/distributions/c6e581b0d24e5d043476ddb947d70e6fe10e83c9/scripts/deb/setup_24.x" || exit 1
    echo "6e3d580f5bd7ccf2aa1e8df8d35c60d78e873c3ff8beb282c9bebd914904ad72  $setup_dir/setup.sh" | sha256sum --check --status - || {
      echo "NodeSource setup checksum failed" >&2
      exit 1
    }
    bash "$setup_dir/setup.sh"
  ) || exit 1
  apt-get install -y nodejs
fi
echo "Node.js: \$(node --version)"

# Download agent package from this St0r server
TMPDIR="\$(mktemp -d)"
trap "rm -rf \$TMPDIR" EXIT

echo "--- Downloading agent package ---"
curl -fsSL \$STOR_CURL_TLS "\$STOR_SERVER/api/agent-package/${token}" -o "\$TMPDIR/stor-agent.tar.gz"
tar xzf "\$TMPDIR/stor-agent.tar.gz" -C "\$TMPDIR"

# Run the agent install script
cd "\$TMPDIR"
chmod +x install.sh
STOR_AGENT_PORT="\$AGENT_PORT" STOR_AGENT_ALLOWED_IPS="\$ALLOWED_IPS" bash install.sh

# Read the generated API key
API_KEY=\$(node -e "console.log(require('/etc/stor-agent/config.json').api_key)" 2>/dev/null || echo "")
# And the fingerprint of the agent's self-signed certificate, for St0r to pin
# (empty when /etc/stor-agent/tls.env names a certificate of your own)
TLS_FINGERPRINT=\$(${AGENT_TLS_FINGERPRINT_CMD} || true)

if [ -z "\$API_KEY" ]; then
  echo "ERROR: Could not read agent API key from /etc/stor-agent/config.json" >&2
  exit 1
fi

# Register this agent back with St0r
echo "--- Registering agent with St0r ---"
REG_RESULT=\$(curl -fsSL \$STOR_CURL_TLS -X POST "\$STOR_SERVER/api/agent-register" \\
  -H "Content-Type: application/json" \\
  -d "{\\\"token\\\":\\\"\$REGISTER_TOKEN\\\",\\\"api_key\\\":\\\"\$API_KEY\\\",\\\"tls_fingerprint\\\":\\\"\$TLS_FINGERPRINT\\\",\\\"port\\\":\$AGENT_PORT}" \\
  2>/dev/null || echo '{"error":"connection failed"}')

echo "Registration: \$REG_RESULT"

if echo "\$REG_RESULT" | grep -q '"success":true'; then
  echo ""
  echo "=================================================="
  echo "  St0r Agent installed and registered!"
  echo "  The server will appear online in St0r shortly."
  echo "=================================================="
else
  echo ""
  echo "WARNING: Agent installed but registration failed."
  echo "  Manually register in St0r > Servers using API key from /etc/stor-agent/config.json"
fi
`;
  /* eslint-enable no-useless-escape */

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline; filename="stor-agent-install.sh"');
  res.send(script);
}

/**
 * Serves the agent package tarball. Token auth only (same token from install script).
 * This means the remote server can download the agent without any stored credentials.
 */
export async function serveAgentPackage(req: Request<{ token: string }>, res: Response) {
  const { token } = req.params;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    res.status(400).json({ error: 'Invalid token' });
    return;
  }

  const rows: any[] = await query(
    'SELECT id FROM managed_servers WHERE install_token = ? AND install_token_expires > ? LIMIT 1',
    [token, Date.now()]
  );
  if (!rows.length) {
    res.status(410).json({ error: 'Token not found or expired' });
    return;
  }

  const agentDir = getAgentDir();
  if (!existsSync(agentDir + '/install.sh')) {
    res.status(500).json({ error: 'Agent package not found on server' });
    return;
  }

  try {
    const { spawn } = await import('child_process');
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', 'attachment; filename="stor-agent.tar.gz"');

    const tar = spawn('tar', ['czf', '-', '-C', agentDir, '.'], { stdio: ['ignore', 'pipe', 'ignore'] });
    tar.stdout.pipe(res);
    tar.on('error', (e) => { logger.error('[servers] tar error:', e); res.destroy(); });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
}

/**
 * Public endpoint — agent calls this after installation to register itself.
 * Token auth (no session/JWT needed).
 */
export async function agentRegister(req: Request, res: Response) {
  const { token, api_key, port, tls_fingerprint } = req.body;

  if (!token || !api_key || !/^[a-f0-9]{64}$/.test(token)) {
    res.status(400).json({ error: 'token and api_key are required' });
    return;
  }
  // Sent by the install script with the API key, over the same channel.
  // Empty means the agent has a certificate of its own, verified against CAs.
  const fp = fingerprintFromBody(tls_fingerprint);
  if (!fp.ok) { res.status(400).json({ error: 'tls_fingerprint must be a SHA-256 fingerprint' }); return; }

  const rows: any[] = await query(
    'SELECT * FROM managed_servers WHERE install_token = ? AND install_token_expires > ? LIMIT 1',
    [token, Date.now()]
  );
  if (!rows.length) {
    res.status(410).json({ error: 'Token not found or expired' });
    return;
  }

  const server = rows[0];

  // Update agent port if provided
  const agentPort = parseInt(port) || server.agent_port || 7420;

  // Token is cleared on registration so it cannot be reused to register a different server
  await query(
    `UPDATE managed_servers
     SET agent_installed = 1,
         agent_api_key_encrypted = ?,
         agent_tls_fingerprint = ?,
         agent_port = ?,
         last_seen = ?,
         install_token = NULL,
         install_token_expires = NULL,
         updated_at = NOW()
     WHERE id = ?`,
    [encrypt(api_key), fp.value, agentPort, Date.now(), server.id]
  );

  logger.info(`[servers] Agent registered for server "${server.name}" (id: ${server.id}) on port ${agentPort}`);
  res.json({ success: true, message: 'Agent registered successfully' });
}
