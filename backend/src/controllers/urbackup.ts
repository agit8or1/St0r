import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.js';
import { UrBackupService } from '../services/urbackup.js';
import { logger } from '../utils/logger.js';
import { audit } from '../utils/audit.js';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { runHelper } from '../utils/privileged.js';
import { getUrBackupDb } from '../config/urbackupDb.js';
import { scopeOf, filterByClientName, assertClientAccess } from '../middleware/scope.js';
import { validateClientName } from '../utils/clientName.js';
import { responseClosed, streamToResponse } from '../utils/streamResponse.js';

// Since st0r runs on the same server as UrBackup, we always use a single local service instance
const urbackupService = new UrBackupService();

async function getService(): Promise<UrBackupService> {
  return urbackupService;
}

export async function getStatus(req: AuthRequest, res: Response): Promise<void> {
  try {
    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const status = await service.getStatus();
    const scope = await scopeOf(req);
    if (scope.clientNames !== null) {
      // Server-wide totals would leak other customers, so recompute every
      // counter from the endpoints this account can actually see.
      const clients = filterByClientName(scope, (await service.getClients()) as any[], 'name');
      const activities = filterByClientName(scope, (status as any)?.activities, 'client_name', 'clientname', 'name');
      const sum = (key: string) => clients.reduce((acc, c: any) => acc + (c[key] || 0), 0);

      res.json({
        total_clients: clients.length,
        online_clients: clients.filter((c: any) => c.online).length,
        failed_clients: clients.filter((c: any) => !c.file_ok || !c.image_ok).length,
        running_file_backups: clients.filter((c: any) => c.file_backup_running).length,
        running_image_backups: clients.filter((c: any) => c.image_backup_running).length,
        total_file_bytes: sum('bytes_used_files'),
        total_image_bytes: sum('bytes_used_images'),
        current_activities: activities.length,
        activities,
      });
      return;
    }
    res.json(status);
  } catch (error) {
    logger.error('Failed to get status:', error);
    res.status(500).json({ error: 'Failed to get status' });
  }
}

export async function getClients(req: AuthRequest, res: Response): Promise<void> {
  try {
    const serverId = req.query.serverId as string;
    const username = req.user?.username || 'unknown';

    // Debug, not info: the Dashboard and Endpoints pages poll this, and the
    // request logger already records each call.
    // serverId comes from the query string: no line breaks into the log.
    logger.debug(`[${username}] GET /api/urbackup/clients (serverId: ${serverId ? String(serverId).replace(/[\r\n]/g, '') : 'default'})`);

    const service = await getService();

    if (!service) {
      logger.warn(`[${username}] Server not found (serverId: ${serverId})`);
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    // getClients() already merges live status (online, ip, os, delete_pending) from UrBackup API
    const allClients = await service.getClients();

    logger.debug(`[${username}] Retrieved ${allClients?.length || 0} clients from UrBackup API`);

    // Filter out clients pending deletion
    const activeClients = (allClients as any[]).filter((c: any) => !c.delete_pending);

    const scope = await scopeOf(req);
    const visibleClients = filterByClientName(scope, activeClients, 'name', 'client_name');

    const onlineCount = visibleClients.filter((c: any) => c.online).length;
    logger.debug(`[${username}] Returning ${visibleClients.length} clients (${onlineCount} online, ${visibleClients.length - onlineCount} offline)`);

    res.json(visibleClients);
  } catch (error) {
    logger.error('Failed to get clients:', error);
    res.status(500).json({ error: 'Failed to get clients' });
  }
}

export async function getOnlineClients(req: AuthRequest, res: Response): Promise<void> {
  try {
    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const clients = await service.getOnlineClients();
    res.json(filterByClientName(await scopeOf(req), clients as any[], 'name', 'client_name'));
  } catch (error) {
    logger.error('Failed to get online clients:', error);
    res.status(500).json({ error: 'Failed to get online clients' });
  }
}

export async function getOfflineClients(req: AuthRequest, res: Response): Promise<void> {
  try {
    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const clients = await service.getOfflineClients();
    res.json(filterByClientName(await scopeOf(req), clients as any[], 'name', 'client_name'));
  } catch (error) {
    logger.error('Failed to get offline clients:', error);
    res.status(500).json({ error: 'Failed to get offline clients' });
  }
}

export async function getFailedClients(req: AuthRequest, res: Response): Promise<void> {
  try {
    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const clients = await service.getFailedClients();
    res.json(filterByClientName(await scopeOf(req), clients as any[], 'name', 'client_name'));
  } catch (error) {
    logger.error('Failed to get failed clients:', error);
    res.status(500).json({ error: 'Failed to get failed clients' });
  }
}

export async function getActivities(req: AuthRequest, res: Response): Promise<void> {
  try {
    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const activities = await service.getActivities();
    const scope = await scopeOf(req);
    if (scope.clientNames !== null) {
      res.json({
        current: filterByClientName(scope, (activities as any)?.current, 'client_name', 'clientname', 'name'),
        last: filterByClientName(scope, (activities as any)?.last, 'client_name', 'clientname', 'name'),
      });
      return;
    }
    res.json(activities);
  } catch (error) {
    logger.error('Failed to get activities:', error);
    res.status(500).json({ error: 'Failed to get activities' });
  }
}

export async function getCurrentActivities(req: AuthRequest, res: Response): Promise<void> {
  try {
    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const activities = await service.getCurrentActivities();
    res.json(filterByClientName(await scopeOf(req), activities as any[], 'client_name', 'clientname', 'name'));
  } catch (error) {
    logger.error('Failed to get current activities:', error);
    res.status(500).json({ error: 'Failed to get current activities' });
  }
}

export async function getBackups(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { clientId } = req.params;

    if (!clientId) {
      res.status(400).json({ error: 'Client ID is required' });
      return;
    }

    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    if (!(await assertClientAccess(req, res, { id: clientId }))) return;

    const backups = await service.getBackups(clientId);
    res.json(backups);
  } catch (error) {
    logger.error('Failed to get backups:', error);
    res.status(500).json({ error: 'Failed to get backups' });
  }
}

export async function startBackup(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { clientName, clientId, backupType, isIncremental } = req.body;

    logger.info(`Backup start request: client=${clientName}, clientId=${clientId}, type=${backupType}, incremental=${isIncremental}`);

    if ((!clientName && !clientId) || !backupType) {
      res.status(400).json({ error: 'Client name/ID and backup type are required' });
      return;
    }

    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    {
      const { getDisabledEndpoints } = await import('../services/endpointDisabledStore.js');
      const disabled = [...(await getDisabledEndpoints()).values()].find(d =>
        (clientId && Number(d.client_id) === Number(clientId)) ||
        (clientName && String(d.client_name).toLowerCase() === String(clientName).toLowerCase()));
      if (disabled) {
        res.status(409).json({ error: `${disabled.client_name} is disabled. Enable it to start backups.` });
        return;
      }
    }

    let result;

    if (backupType === 'file') {
      result = isIncremental
        ? await service.startIncrementalFileBackup(clientName, clientId)
        : await service.startFullFileBackup(clientName, clientId);
    } else if (backupType === 'image') {
      result = isIncremental
        ? await service.startIncrementalImageBackup(clientName, clientId)
        : await service.startFullImageBackup(clientName, clientId);
    } else {
      res.status(400).json({ error: 'Invalid backup type' });
      return;
    }

    // Check start_ok from UrBackup result
    const resultArr: any[] = result?.result || (Array.isArray(result) ? result : []);
    const failed = resultArr.filter((r: any) => r.start_ok === false);
    if (failed.length > 0) {
      const types = failed.map((r: any) => r.start_type).join(', ');
      logger.warn(`start_backup returned start_ok=false for types: ${types}. Client may be offline or internet backups may be disabled.`);
      res.status(400).json({
        error: `Backup could not be started (start_ok=false). The client may be offline, or internet ${backupType} backups may be disabled in client settings.`,
        result
      });
      return;
    }

    audit(req, 'backup.start', { clientId: clientId ?? null, client: clientName, type: backupType, incremental: !!isIncremental });
    res.json({ success: true, result });
  } catch (error: any) {
    logger.error('Failed to start backup:', error);
    res.status(500).json({ error: error.message || 'Failed to start backup' });
  }
}

export async function stopActivity(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { activityId } = req.params;
    const { clientId } = req.body;

    if (!activityId) {
      res.status(400).json({ error: 'Activity ID is required' });
      return;
    }

    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const result = await service.stopActivity(activityId, clientId);
    audit(req, 'backup.stop', { activityId, clientId: clientId ?? null });
    res.json(result);
  } catch (error) {
    logger.error('Failed to stop activity:', error);
    res.status(500).json({ error: 'Failed to stop activity' });
  }
}

export async function clearStaleJobs(req: AuthRequest, res: Response): Promise<void> {
  try {
    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const result = await service.clearStaleJobs();
    res.json(result);
  } catch (error) {
    logger.error('Failed to clear stale jobs:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to clear stale jobs' });
  }
}

export async function getUsage(req: AuthRequest, res: Response): Promise<void> {
  try {
    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const usage = await service.getUsage();
    res.json(filterByClientName(await scopeOf(req), usage as any[], 'name', 'client_name'));
  } catch (error) {
    logger.error('Failed to get usage:', error);
    res.status(500).json({ error: 'Failed to get usage' });
  }
}

export async function addClient(req: AuthRequest, res: Response): Promise<void> {
  try {
    const checked = validateClientName(req.body?.clientName);
    if ('error' in checked) {
      res.status(400).json({ error: checked.error });
      return;
    }
    const clientName = checked.name;

    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const result = await service.addClient(clientName);
    res.json({ success: result, clientName });
  } catch (error) {
    logger.error('Failed to add client:', error);
    if (error instanceof Error && error.message.includes('already exists')) {
      res.status(409).json({ error: 'An endpoint with this name already exists' });
      return;
    }
    res.status(500).json({ error: 'Failed to add client' });
  }
}

/**
 * Remove an endpoint. Flags it in UrBackup so its cleanup deletes all of its
 * backups and folders; with `deleteData: true` (the default) that cleanup is
 * started now when it is safe, otherwise it runs at the nightly cleanup.
 */
export async function removeClient(req: AuthRequest, res: Response): Promise<void> {
  const clientId = parseInt(String(req.params.clientId), 10);
  if (!Number.isFinite(clientId) || clientId <= 0) {
    res.status(400).json({ error: 'Client ID is required' });
    return;
  }
  const deleteDataNow = req.body?.deleteData !== false;
  try {
    const { markForRemoval, purgeNow } = await import('../services/clientRemoval.js');
    const name = await markForRemoval(clientId);
    audit(req, 'client.remove', { clientId, name, deleteDataNow });
    const purge = deleteDataNow
      ? await purgeNow()
      : { status: 'deferred' as const, reason: 'the data is removed at the next nightly cleanup' };
    res.json({ success: true, clientId: String(clientId), name, purge });
  } catch (error: any) {
    logger.error('Failed to remove client:', error);
    res.status(error?.status === 404 ? 404 : 500).json({ error: error?.status === 404 ? 'Client not found' : 'Failed to remove client' });
  }
}

/**
 * The :clientId route parameter as a positive integer, or null after answering 400.
 * Strict: parseInt alone would read "12abc" as 12 and "abc" as NaN, which then
 * reached UrBackup as t_clientid=NaN.
 */
function parseClientId(req: AuthRequest, res: Response): number | null {
  const raw = String(req.params.clientId ?? '');
  const clientId = /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(clientId)) {
    res.status(400).json({ error: 'A valid client ID is required' });
    return null;
  }
  return clientId;
}

export async function disableClient(req: AuthRequest, res: Response): Promise<void> {
  const clientId = parseClientId(req, res);
  if (clientId === null) return;
  try {
    const { disableEndpoint } = await import('../services/endpointState.js');
    const changed = await disableEndpoint(clientId, { reason: 'manual', by: req.user?.username });
    audit(req, 'client.disable', { clientId, changed });
    res.json({ success: true, changed });
  } catch (error: any) {
    logger.error('Failed to disable client:', error);
    res.status(error?.status === 404 ? 404 : 500).json({ error: error?.status === 404 ? 'Client not found' : `Failed to disable client: ${error?.message || error}` });
  }
}

export async function enableClient(req: AuthRequest, res: Response): Promise<void> {
  const clientId = parseClientId(req, res);
  if (clientId === null) return;
  try {
    const { enableEndpoint } = await import('../services/endpointState.js');
    const changed = await enableEndpoint(clientId);
    audit(req, 'client.enable', { clientId, changed });
    res.json({ success: true, changed });
  } catch (error: any) {
    logger.error('Failed to enable client:', error);
    res.status(500).json({ error: `Failed to enable client: ${error?.message || error}` });
  }
}

export async function getClientAuthkey(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { clientId } = req.params;

    if (!clientId) {
      res.status(400).json({ error: 'Client ID is required' });
      return;
    }

    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const authkey = await service.getClientAuthkey(clientId);
    res.json({ authkey, clientId });
  } catch (error) {
    logger.error('Failed to get client authkey:', error);
    res.status(500).json({ error: 'Failed to get client authentication key' });
  }
}

export async function updateClientName(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { clientId } = req.params;
    const checked = validateClientName(req.body?.newName);
    if (!clientId || 'error' in checked) {
      res.status(400).json({ error: 'error' in checked ? checked.error : 'Client ID is required' });
      return;
    }
    const newName = checked.name;

    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const result = await service.updateClientName(clientId, newName);
    res.json({ success: result, clientId, newName });
  } catch (error) {
    logger.error('Failed to update client name:', error);
    res.status(500).json({ error: 'Failed to update client name' });
  }
}

export async function regenerateClientKey(req: AuthRequest, res: Response): Promise<void> {
  const clientId = parseClientId(req, res);
  if (clientId === null) return;
  try {
    const service = await getService();

    if (!service) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const newAuthkey = await service.regenerateClientAuthkey(clientId);
    res.json({ success: true, authkey: newAuthkey, clientId: String(clientId) });
  } catch (error) {
    logger.error('Failed to regenerate client key:', error);
    res.status(500).json({ error: 'Failed to regenerate client authentication key' });
  }
}

export async function deleteBackup(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { backupId } = req.params;
    const isImage = req.query.image === '1' || req.query.image === 'true' || req.body?.isImage === true;
    if (!backupId) { res.status(400).json({ error: 'Backup ID is required' }); return; }
    const service = await getService();
    if (!service) { res.status(404).json({ error: 'Server not found' }); return; }
    const result = await service.deleteBackup(backupId, isImage);
    res.json(result);
  } catch (error: any) {
    logger.error('Failed to delete backup:', error);
    res.status(500).json({ error: error.message || 'Failed to delete backup' });
  }
}

export async function getJobLogs(req: AuthRequest, res: Response): Promise<void> {
  try {
    const service = await getService();
    if (!service) { res.status(404).json({ error: 'Server not found' }); return; }
    const clientId = req.query.clientId ? parseInt(req.query.clientId as string) : undefined;
    const num = req.query.num ? parseInt(req.query.num as string) : 50;
    if (clientId && !(await assertClientAccess(req, res, { id: clientId }))) return;

    const result = await service.getJobLogs(clientId, num);
    const scope = await scopeOf(req);
    if (scope.clientNames !== null) {
      const clients = ((result as any)?.clients || []).filter((c: any) =>
        scope.clientNames!.has(String(c?.name || '').toLowerCase())
      );
      const visibleIds = new Set(clients.map((c: any) => String(c.id)));
      const logs = ((result as any)?.logs || []).filter((l: any) => visibleIds.has(String(l?.clientid ?? l?.id)));
      res.json({ logs, clients });
      return;
    }
    res.json(result);
  } catch (error) {
    logger.error('Failed to get job logs:', error);
    res.status(500).json({ error: 'Failed to get job logs' });
  }
}

export async function getJobLog(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { logId } = req.params;
    if (!logId) { res.status(400).json({ error: 'Log ID is required' }); return; }
    const service = await getService();
    if (!service) { res.status(404).json({ error: 'Server not found' }); return; }
    const result = await service.getJobLog(parseInt(logId));
    const scope = await scopeOf(req);
    if (scope.clientNames !== null) {
      const name = (result as any)?.log?.clientname ?? (result as any)?.clientname ?? null;
      if (!(await assertClientAccess(req, res, { name }))) return;
    }
    res.json(result);
  } catch (error) {
    logger.error('Failed to get job log:', error);
    res.status(500).json({ error: 'Failed to get job log' });
  }
}

export async function getBackupStats(req: AuthRequest, res: Response): Promise<void> {
  try {
    const days = parseInt(String(req.query.days)) || 7;
    const service = await getService();
    if (!service) { res.status(404).json({ error: 'Server not found' }); return; }
    const scope = await scopeOf(req);
    const stats = await service.getBackupStats(
      days,
      scope.clientNames === null ? undefined : [...scope.clientNames]
    );
    res.json(stats);
  } catch (error) {
    logger.error('Failed to get backup stats:', error);
    res.status(500).json({ error: 'Failed to get backup stats' });
  }
}

export async function getStorageByCustomer(req: AuthRequest, res: Response): Promise<void> {
  try {
    const service = await getService();
    if (!service) { res.status(404).json({ error: 'Server not found' }); return; }
    const data = await service.getStorageByCustomer();
    const scope = await scopeOf(req);
    if (scope.clientNames !== null) {
      const allowed = new Set(scope.customerIds);
      res.json((data as any[]).filter((row) => allowed.has(Number(row?.id ?? row?.customer_id))));
      return;
    }
    res.json(data);
  } catch (error) {
    logger.error('Failed to get storage by customer:', error);
    res.status(500).json({ error: 'Failed to get storage by customer' });
  }
}

export async function getFailedPaths(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { clientId } = req.params;
    if (!clientId) { res.status(400).json({ error: 'Client ID is required' }); return; }
    const service = await getService();
    if (!service) { res.status(404).json({ error: 'Server not found' }); return; }
    if (!(await assertClientAccess(req, res, { id: clientId }))) return;

    const result = await service.getFailedPaths(parseInt(clientId));
    res.json(result);
  } catch (error) {
    logger.error('Failed to get failed paths:', error);
    res.status(500).json({ error: 'Failed to get failed paths' });
  }
}

export async function browseClientFilesystem(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { clientId } = req.params;
    const path = (req.query.path as string) || '/';
    const service = await getService();
    if (!service) { res.status(503).json({ error: 'UrBackup service unavailable' }); return; }
    if (!(await assertClientAccess(req, res, { id: clientId }))) return;

    let backupId = req.query.backupId as string | undefined;

    // On first call (no backupId), find the most recent complete backup
    if (!backupId) {
      const latest = await service.getLatestFileBackupId(clientId);
      if (!latest) {
        res.status(404).json({ error: 'No completed backups found for this client. Complete at least one backup to enable folder browsing.' });
        return;
      }
      backupId = latest.backupId;
    }

    const result = await service.browseClientFilesystem(clientId, backupId, path);
    // Filter to directories only for browsing, return with consistent shape
    const dirs = (result.files || [])
      .filter((f: any) => f.dir)
      .map((f: any) => ({ name: f.name, isdir: true }));

    res.json({
      files: dirs,
      backupId,
      backupTime: result.backuptime,
    });
  } catch (error: any) {
    logger.error('Failed to browse client filesystem:', error);
    res.status(500).json({ error: error.message || 'Failed to browse client filesystem' });
  }
}

/** The decompress directory belongs to urbackup; only the helper can remove it. */
function removeVhdWorkDir(dir: string): void {
  runHelper('vhd-cleanup', [dir]).catch((e) => logger.warn(`[convertVhd] cleanup of ${dir} failed: ${e.message}`));
}

export async function convertAndDownloadImageBackup(req: AuthRequest, res: Response): Promise<void> {
  const { clientId, backupId } = req.params;
  let tmpDir: string | null = null;

  try {
    if (!(await assertClientAccess(req, res, { id: clientId }))) return;

    const db = await getUrBackupDb();
    const backup = await db.get(
      'SELECT id, path, size_bytes, letter FROM backup_images WHERE id = ? AND clientid = ? AND complete = 1',
      [parseInt(backupId), parseInt(clientId)]
    );

    if (!backup || !backup.path) {
      res.status(404).json({ error: 'Image backup not found' });
      return;
    }

    const srcPath: string = backup.path;
    if (!fs.existsSync(srcPath)) {
      res.status(404).json({ error: 'Backup file not found on disk' });
      return;
    }

    const srcStat = fs.statSync(srcPath);
    const isCompressed = srcPath.endsWith('.vhdz');

    audit(req, 'download-image', {
      clientId: parseInt(clientId), backupId: parseInt(backupId), volume: backup.letter, bytes: srcStat.size,
    });

    if (!isCompressed) {
      // Already a plain VHD — stream directly
      const fileName = path.basename(srcPath).replace(/\.vhd$/, '') + '.vhd';
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(srcStat.size));
      // Multi-GB image: pipe() kept the file open after a client abort and an
      // unhandled read error would have crashed the process.
      try {
        await streamToResponse(fs.createReadStream(srcPath), res);
      } catch (err) {
        logger.error('[convertVhd] Streaming the image failed:', err);
      }
      return;
    }

    // Estimate decompressed size (VHD = full disk size, typically 3-5x compressed)
    const estimatedVhdBytes = srcStat.size * 5;

    // Check free space in /tmp
    const dfResult = await new Promise<string>((resolve, reject) => {
      const p = spawn('df', ['-B1', '--output=avail', '/tmp']);
      let out = '';
      p.stdout.on('data', (d: Buffer) => { out += d.toString(); });
      p.on('close', (code: number) => code === 0 ? resolve(out) : reject(new Error('df failed')));
    });
    const availBytes = parseInt(dfResult.trim().split('\n')[1] || '0');
    const needBytes = srcStat.size + estimatedVhdBytes;

    if (availBytes < needBytes) {
      res.status(507).json({
        error: `Not enough disk space to convert. Need ~${(needBytes / 1e9).toFixed(1)} GB free in /tmp, have ${(availBytes / 1e9).toFixed(1)} GB.`
      });
      return;
    }

    // The root-owned helper copies the image into a fresh private directory,
    // decompresses it there (urbackupsrv decompress-file) and hands back the
    // result read-only to this service's group. Nothing it touches is writable
    // by the panel, and it re-checks that srcPath is a backup in the storage folder.
    logger.info(`[convertVhd] Decompressing a copy of ${srcPath} (${(srcStat.size / 1e9).toFixed(1)} GB)`);
    const { stdout } = await runHelper('vhd-decompress', [srcPath], { timeout: 6 * 60 * 60 * 1000 });
    const produced = stdout.trim();
    const m = /^(\/tmp\/st0r-vhd-[A-Za-z0-9]{10})\/[^/]+$/.exec(produced);
    if (!m) throw new Error('Unexpected output from the decompress step');
    tmpDir = m[1];
    const tmpFile = produced;
    const fileName = path.basename(srcPath);

    // Decompressing can take hours. If the browser gave up meanwhile, the
    // response is already closed: the 'close' listener used to be attached
    // only now, never fired, and the decompressed image stayed in /tmp.
    if (responseClosed(res)) {
      logger.warn(`[convertVhd] Client disconnected during decompression; removing ${tmpDir}`);
      removeVhdWorkDir(tmpDir);
      tmpDir = null;
      return;
    }

    const vhdStat = fs.statSync(tmpFile);
    const downloadName = fileName.replace(/\.vhdz$/, '.vhd');

    logger.info(`[convertVhd] Streaming ${downloadName} (${(vhdStat.size / 1e9).toFixed(1)} GB)`);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.setHeader('Content-Length', String(vhdStat.size));

    const dir = tmpDir;
    tmpDir = null; // removed below, whatever happens to the stream
    try {
      await streamToResponse(fs.createReadStream(tmpFile), res);
    } catch (err) {
      logger.error('[convertVhd] Streaming the decompressed image failed:', err);
    } finally {
      removeVhdWorkDir(dir);
    }

  } catch (error: any) {
    logger.error('[convertVhd] Failed:', error);
    if (tmpDir) removeVhdWorkDir(tmpDir);
    if (!res.headersSent) {
      res.status(500).json({ error: error.message || 'Conversion failed' });
    }
  }
}
