// `Response` is aliased so it does not shadow the global fetch Response used below
import { Router, Request, Response as ExpressResponse } from 'express';
import { authenticate } from '../middleware/auth.js';
import type { AuthRequest } from '../middleware/auth.js';
import { assertClientAccess } from '../middleware/scope.js';
import { logger } from '../utils/logger.js';
import { openUrBackupSettingsDbReadOnly } from '../config/urbackupDb.js';
import { UrBackupService } from '../services/urbackup.js';
import os from 'os';
import { existsSync, createReadStream } from 'fs';
import { stat } from 'fs/promises';
import { streamFetchBody, streamToResponse } from '../utils/streamResponse.js';
import { buildWindowsWrapper, DESKTOP_UI_EXE, hasMakensis, historyAddress, type HistoryAccess, linuxWrapperHeader, readInstaller } from '../services/installerWrapper.js';
import { endpointHistoryToken } from '../services/endpointHistory.js';

const router = Router();

/**
 * What a client is actually told to connect to.
 *
 * UrBackup's own `internet_server` / `internet_server_port` settings are the
 * authoritative answer: they are what gets baked into every installer, they are
 * configured per install, and they cannot drift from the installer the way a
 * separate environment variable can. Read those first, and fall back to the
 * environment only when UrBackup has nothing configured.
 *
 * Note the port differs from the web UI port (55414) — internet clients connect
 * on internet_server_port (55415 by default), so reporting the web port here
 * told the user something that was never true of the installer.
 */
async function getClientFacingServer(): Promise<{ address: string; port: string }> {
  try {
    const db = await openUrBackupSettingsDbReadOnly();
    let rows: { key: string; value: string }[];
    try {
      rows = await db.all<{ key: string; value: string }[]>(
        "SELECT key, value FROM settings WHERE clientid = 0 AND key IN ('internet_server', 'internet_server_port')"
      );
    } finally {
      // Opened per call: without this every /server-info request and installer
      // download leaked a SQLite handle on UrBackup's settings database.
      await db.close().catch(() => undefined);
    }
    const settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const address = settings.internet_server?.trim();
    const port = settings.internet_server_port?.trim();
    if (address) {
      return { address, port: port || '55415' };
    }
  } catch {
    logger.warn('Could not read internet_server from UrBackup settings, falling back to configuration');
  }

  return {
    address: getServerAddress(),
    port: process.env.URBACKUP_INTERNET_PORT || '55415',
  };
}

// Fallback only: FQDN from configuration, else an auto-detected address.
function getServerAddress(): string {
  // Check for FQDN in environment variable first (either key)
  const fqdn = process.env.URBACKUP_SERVER_FQDN || process.env.URBACKUP_SERVER_HOST;
  if (fqdn) {
    return fqdn;
  }

  // Fall back to auto-detected IP
  const networkInterfaces = os.networkInterfaces();
  for (const iface of Object.values(networkInterfaces)) {
    if (!iface) continue;
    for (const addr of iface) {
      if (addr.family === 'IPv4' && !addr.internal) {
        return addr.address;
      }
    }
  }

  // Could not detect — require explicit configuration
  logger.warn('Could not auto-detect server IP. Set URBACKUP_SERVER_FQDN in .env');
  return 'URBACKUP_SERVER_FQDN_NOT_SET';
}

// Resolve a client's name and internet_authkey from UrBackup settings.
// Per-client key has use=0 (override), group/global key has use=1.
// UrBackup answers for unknown client ids with the global settings and an empty
// clientname, so the name doubles as the existence check — without it we would hand
// out an installer carrying the global key and no computername, which installs but
// never registers as the intended client.
async function resolveClient(clientId: string): Promise<{ name: string; authkey: string }> {
  const urbackupService = new UrBackupService();
  const clientSettingsResponse = await urbackupService.getClientSettings(clientId);
  const settings = clientSettingsResponse?.settings;

  const name = settings?.clientname ? String(settings.clientname).trim() : '';
  if (!name) {
    throw new Error('Client missing from UrBackup');
  }

  const rawAuthkey = settings?.internet_authkey;
  const authkey = rawAuthkey?.value ?? rawAuthkey?.value_group;
  if (!authkey) {
    throw new Error('Could not get internet_authkey for this client from UrBackup settings');
  }

  return { name, authkey: String(authkey) };
}

// Ask UrBackup for an installer with this client's name, server address, port and
// authkey already baked in. This is the same artifact the UrBackup web UI hands out,
// so it is configured correctly on every platform it supports.
async function fetchPreconfiguredInstaller(
  clientId: string,
  targetOs: 'windows' | 'linux'
): Promise<{ response: Response; clientName: string; authkey: string }> {
  const { name, authkey } = await resolveClient(clientId);
  const urbackupApiUrl = process.env.URBACKUP_API_URL || 'http://localhost:55414/x';
  const downloadUrl = `${urbackupApiUrl}?a=download_client&clientid=${encodeURIComponent(clientId)}&os=${targetOs}&authkey=${encodeURIComponent(authkey)}`;

  logger.info(`Fetching pre-configured ${targetOs} installer from UrBackup for client ${Number(clientId)}`);

  const response = await fetch(downloadUrl);

  // Some upstream failures arrive as text with status 200. Do not buffer
  // or propagate their contents; they may include the authenticated URL.
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (!response.ok || contentType.includes('text/html') || contentType.includes('text/plain')) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('UrBackup did not return an installer');
  }

  return { response, clientName: name, authkey };
}

// The whole installer, checked for length, with one retry: UrBackup sometimes
// closes the connection before the last bytes arrive.
async function fetchWholeInstaller(
  clientId: string,
  targetOs: 'windows' | 'linux'
): Promise<{ inner: Buffer; clientName: string; authkey: string }> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { response, clientName, authkey } = await fetchPreconfiguredInstaller(clientId, targetOs);
      return { inner: await readInstaller(response), clientName, authkey };
    } catch (err) {
      if (attempt >= 2) throw err;
      logger.warn('Installer download from UrBackup failed, retrying');
    }
  }
}

// Lets the app read this endpoint's history from St0r, at the address this download came from. Without HTTPS or an
// endpoint key it does without, and lists what the UrBackup client knows.
async function historyAccess(clientId: string, req: Request): Promise<HistoryAccess | undefined> {
  const address = historyAddress(req.secure, req.get('host'));
  if (!address) return undefined;
  try {
    const token = await endpointHistoryToken(Number(clientId));
    return token ? { ...address, token } : undefined;
  } catch {
    logger.warn('The St0r Desktop UI is installed without access to the endpoint history: UrBackup\'s database could not be read');
    return undefined;
  }
}

// Builds St0r's Windows installer around UrBackup's and sends it. With `desktop`, it
// also installs the St0r Desktop UI, and keeps a client that is already this endpoint's.
async function sendWindowsWrapper(clientId: string, desktop: boolean, req: Request, res: ExpressResponse): Promise<void> {
  const { inner, clientName, authkey } = await fetchWholeInstaller(clientId, 'windows');
  const built = desktop
    ? await buildWindowsWrapper(inner, clientName, DESKTOP_UI_EXE, {
        name: clientName,
        authkey,
        server: (await getClientFacingServer()).address,
      }, await historyAccess(clientId, req))
    : await buildWindowsWrapper(inner, clientName);
  try {
    const { size } = await stat(built.path);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="UrBackupClient-${clientId}${desktop ? '-St0r-Desktop' : ''}.exe"`);
    res.setHeader('Content-Length', String(size));
    await streamToResponse(createReadStream(built.path), res);
  } finally {
    await built.cleanup();
  }
}

// The Windows client with the St0r Desktop UI. Unlike the plain installer there is no
// fallback: anything else would silently leave the Desktop UI out.
async function sendDesktopInstaller(clientId: string, req: Request, res: ExpressResponse): Promise<void> {
  if (!existsSync(DESKTOP_UI_EXE) || !(await hasMakensis())) {
    res.status(503).json({
      error: 'The installer with the St0r Desktop UI is not available on this server',
      hint: 'It needs the nsis package on the St0r server (apt install nsis, then restart St0r). The standard Windows client is still available.',
    });
    return;
  }
  try {
    await sendWindowsWrapper(clientId, true, req, res);
  } catch {
    logger.error('Failed to build the Windows installer with the St0r Desktop UI');
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.status(502).json({ error: 'Could not build the Windows installer with the St0r Desktop UI for this client' });
  }
}

// Stream a fetch Response body out through Express without buffering it in
// memory: honours backpressure and stops reading when the client disconnects.
async function streamResponse(response: Response, res: ExpressResponse): Promise<void> {
  await streamFetchBody(response.body, res);
}

// Get server information for client configuration
// The address and port a client connects to. Not endpoint-specific, and anyone
// installing an agent needs it, so this is not restricted beyond being logged in.
router.get('/server-info', authenticate, async (req: Request, res: ExpressResponse) => {
  try {
    const { address, port } = await getClientFacingServer();

    res.json({
      serverIP: address,
      serverPort: port,
      // Not a browsable URL — this is the host:port a client connects to, and it
      // is what the installer is configured with.
      serverUrl: `${address}:${port}`
    });
  } catch {
    logger.error('Failed to get server info');
    res.status(500).json({ error: 'Failed to get server information' });
  }
});

// Download Windows client installer (.exe) - serves generic installer
// Installers embed the endpoint's internet_authkey, so they are scoped to the
// endpoint rather than restricted to administrators: a read-only account may
// install an agent on its own customer's endpoints and no others.
router.get('/windows', authenticate, async (req: AuthRequest, res: ExpressResponse): Promise<void> => {
  try {
    // Accept both clientId and clientid for compatibility
    const clientId = req.query.clientId || req.query.clientid;

    if (!clientId) {
      res.status(400).json({ error: 'clientId parameter is required' });
      return;
    }

    if (typeof clientId !== 'string' || !/^[0-9]{1,10}$/.test(clientId)) {
      res.status(400).json({ error: 'Invalid clientId: must be numeric' });
      return;
    }

    if (!(await assertClientAccess(req, res, { id: clientId }))) return;

    logger.info(`Windows client installer download for client ID: ${Number(clientId)}`);

    if (req.query.desktop === '1') {
      await sendDesktopInstaller(clientId, req, res);
      return;
    }

    try {
      // Wrapped so an existing client is removed first; otherwise it keeps its
      // old name and key (see services/installerWrapper.ts).
      if (await hasMakensis()) {
        await sendWindowsWrapper(clientId, false, req, res);
        return;
      }

      const { response } = await fetchPreconfiguredInstaller(clientId, 'windows');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="UrBackupClient-${clientId}.exe"`);
      const contentLength = response.headers.get('content-length');
      if (contentLength) {
        res.setHeader('Content-Length', contentLength);
      }
      await streamResponse(response, res);
    } catch {
      logger.error('Failed to fetch pre-configured installer');
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // Fallback to generic installer
      const installerPath = '/opt/urbackup-gui/installers/UrBackupClient.exe';
      if (existsSync(installerPath)) {
        logger.info('Falling back to generic installer');
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="UrBackupClient.exe"`);
        res.sendFile(installerPath);
      } else {
        res.status(500).json({ error: 'Installer not available' });
      }
    }
  } catch {
    logger.error('Failed to serve Windows client installer');
    res.status(500).json({ error: 'Failed to serve installer' });
  }
});

// Download Linux client installer — the pre-configured self-extracting installer
// that UrBackup builds for this client (same one the UrBackup web UI serves).
router.get('/linux', authenticate, async (req: AuthRequest, res: ExpressResponse): Promise<void> => {
  // Accept both clientId and clientid for compatibility
  const clientId = req.query.clientId || req.query.clientid;

  if (!clientId) {
    res.status(400).json({ error: 'clientId parameter is required' });
    return;
  }

  if (typeof clientId !== 'string' || !/^[0-9]{1,10}$/.test(clientId)) {
    res.status(400).json({ error: 'Invalid clientId: must be numeric' });
    return;
  }

  if (!(await assertClientAccess(req, res, { id: clientId }))) return;

  logger.info(`Linux client installer download for client ID: ${Number(clientId)}`);

  try {
    const { inner, clientName } = await fetchWholeInstaller(clientId, 'linux');

    // Removes an existing client's settings before UrBackup's installer runs
    // (see services/installerWrapper.ts).
    const body = Buffer.concat([Buffer.from(linuxWrapperHeader(clientName), 'utf8'), inner]);
    // UrBackup names the file "UrBackup Client (Name).sh"; spaces and parens make it
    // awkward to run, so use the client name reduced to a shell-friendly filename
    const safeName = clientName.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64);
    const filename = `urbackup-client-${safeName || clientId}.sh`;

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(body.length));
    res.end(body);
  } catch {
    logger.error('Failed to generate Linux client installer');
    res.status(502).json({
      error: 'Could not build the Linux installer for this client',
      detail: 'The installer could not be retrieved or prepared.',
      hint: 'UrBackup must be reachable and the client must have an internet authkey. Check that the urbackupsrv service is running and that this client exists in UrBackup.'
    });
  }
});

// Serve the raw UrBackup client exe (for PowerShell script to download)
router.get('/downloads/UrBackupClient.exe', async (req: Request, res: ExpressResponse): Promise<void> => {
  try {
    const installerPath = '/opt/urbackup-gui/installers/UrBackupClient.exe';

    if (!existsSync(installerPath)) {
      res.status(404).send('Installer not found');
      return;
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.sendFile(installerPath);
  } catch {
    logger.error('Failed to serve raw installer');
    res.status(500).send('Failed to serve installer');
  }
});

export default router;
