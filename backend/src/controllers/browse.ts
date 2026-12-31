import { Response } from 'express';
import { logger } from '../utils/logger.js';
import { AuthRequest } from '../middleware/auth.js';
import { assertClientAccess } from '../middleware/scope.js';
import { UrBackupDbService } from '../services/urbackupDb.js';
import { UrBackupService } from '../services/urbackup.js';
import { realpathSync } from 'fs';
import { userInfo } from 'os';
import { openUrBackupSettingsDbReadOnly } from '../config/urbackupDb.js';
import { streamToResponse } from '../utils/streamResponse.js';
import { audit } from '../utils/audit.js';
import { isWithin } from '../utils/safePath.js';
import { walkFilesWithin, WalkSkip } from '../utils/safeWalk.js';
import { openFileWithin, OutsideRootError } from '../utils/safeOpen.js';
import { ZipWriter } from '../utils/zipStream.js';

const dbService = new UrBackupDbService();
const urbackupService = new UrBackupService();

// UrBackup writes this file at install time. It is NOT authoritative: changing the
// storage path in UrBackup's own UI updates the settings database and leaves this
// file pointing at the original location (issue #20).
const BACKUP_FOLDER_FILE = '/var/urbackup/backupfolder';
const BACKUP_FOLDER_FILE_ALT = '/etc/urbackup/backupfolder';

/**
 * A storage problem that already knows how it should be reported over HTTP.
 * Lets the helpers below distinguish "this genuinely is not there" (404) from
 * "we are not allowed to look" (503) instead of collapsing both into 404.
 */
class StorageAccessError extends Error {
  constructor(
    readonly status: number,
    readonly body: { error: string; detail?: string; hint?: string }
  ) {
    super(body.error);
    this.name = 'StorageAccessError';
  }
}

/**
 * The backup data is owned by the `urbackup` user and its per-client folders are
 * mode 0750, so St0r can only read them if its service user is in the `urbackup`
 * group. When that is missing every path lookup fails with EACCES — which used to
 * surface as a bare 404 that looked exactly like a missing backup. Say what is
 * actually wrong and how to fix it.
 */
function permissionError(target: string): StorageAccessError {
  let serviceUser = 'the St0r service user';
  try {
    serviceUser = userInfo().username;
  } catch {
    // userInfo can throw if the uid has no passwd entry; the generic wording is fine
  }
  return new StorageAccessError(503, {
    error: 'Cannot read the backup storage folder',
    detail: `Permission denied reading ${target}`,
    hint: `St0r runs as "${serviceUser}", which needs to be in the "urbackup" group to read backups. ` +
          `Run: sudo usermod -a -G urbackup ${serviceUser} && sudo systemctl restart urbackup-gui`,
  });
}

function isPermissionDenied(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'EACCES' || code === 'EPERM';
}

/**
 * Read UrBackup's configured storage root.
 *
 * The settings database is the authoritative source: it is what UrBackup's own UI
 * writes and what the server uses to place backups. The /var/urbackup/backupfolder
 * file is only written at install time, so on any server whose storage path was
 * changed later it still names the original directory — backups keep working while
 * St0r looks in a folder that may not even exist, and reports every backup as
 * missing (issue #20). The file is kept only as a fallback for installs whose
 * settings database cannot be read.
 */
async function resolveBackupFolder(): Promise<string> {
  const tried: string[] = [];

  // 1. UrBackup's settings database — authoritative.
  try {
    const settingsDb = await openUrBackupSettingsDbReadOnly();
    try {
      const row = await settingsDb.get<{ value?: string }>(
        "SELECT value FROM settings WHERE key = 'backupfolder' AND clientid = 0 LIMIT 1"
      );
      const folder = row?.value?.trim();
      if (folder) return folder;
      tried.push(`${BACKUP_FOLDER_FILE.replace('backupfolder', 'backup_server_settings.db')} (no backupfolder row)`);
    } finally {
      await settingsDb.close().catch(() => undefined);
    }
  } catch (err) {
    tried.push(`settings database (${(err as Error).message})`);
  }

  // 2. The install-time files, in case the settings database is unreadable.
  const fs = await import('fs/promises');
  for (const file of [BACKUP_FOLDER_FILE, BACKUP_FOLDER_FILE_ALT]) {
    try {
      const folder = (await fs.readFile(file, 'utf-8')).trim();
      if (folder) {
        logger.warn(`Falling back to ${file} for the backup storage folder; UrBackup's settings database could not be read`);
        return folder;
      }
      tried.push(`${file} (empty)`);
    } catch (err) {
      if (isPermissionDenied(err)) throw permissionError(file);
      tried.push(`${file} (${(err as NodeJS.ErrnoException).code ?? 'unreadable'})`);
    }
  }

  throw new StorageAccessError(503, {
    error: 'Backup storage folder is not configured',
    detail: `Could not determine the backup storage folder. Tried: ${tried.join('; ')}`,
    hint: 'Check that UrBackup Server is installed and that its storage path is set in UrBackup > Settings.',
  });
}

/**
 * realpath a backup path, distinguishing "missing" from "not allowed to look".
 */
function resolveStoragePath(target: string, notFoundMessage: string): string {
  try {
    return realpathSync(target);
  } catch (err) {
    if (isPermissionDenied(err)) throw permissionError(target);
    // Name the path that was actually checked. When the configured storage folder
    // is wrong this is the difference between a bare 404 and an obvious answer.
    throw new StorageAccessError(404, {
      error: notFoundMessage,
      detail: `No such path on disk: ${target}`,
      hint: 'If this path looks wrong, check the backup storage folder in UrBackup > Settings.',
    });
  }
}

/**
 * Translate a StorageAccessError into its response. Returns false if the error
 * was something else and the caller should handle it.
 */
function sendStorageError(error: unknown, res: Response): boolean {
  if (!(error instanceof StorageAccessError)) return false;
  logger.error(`Backup storage access failed: ${error.body.detail ?? error.body.error}`);
  if (!res.headersSent) res.status(error.status).json(error.body);
  return true;
}

/**
 * Get available backups for browsing
 */
export async function getBackupsForBrowsing(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { clientName } = req.query;

    if (!clientName || typeof clientName !== 'string') {
      res.status(400).json({ error: 'Client name is required' });
      return;
    }

    if (!(await assertClientAccess(req, res, { name: clientName }))) return;

    // Get all clients to find the client ID
    const clients = await dbService.getClients();
    const client = clients.find(c => c.name === clientName);

    if (!client) {
      res.status(404).json({ error: 'Client not found' });
      return;
    }

    // Get file backups for this client
    const fileBackups = await dbService.getFileBackups(client.id);

    // Format for frontend
    const backups = fileBackups
      .filter(b => b.complete)
      .map(backup => ({
        id: backup.id,
        clientid: client.id,
        backuptime: backup.backuptime,
        size_bytes: backup.size_bytes || 0,
        incremental: backup.incremental,
        path: backup.path,
        archived: backup.archived,
      }))
      .sort((a, b) => b.backuptime - a.backuptime);

    res.json({
      backups,
      clientId: client.id,
      clientName: client.name,
    });
  } catch (error) {
    logger.error('Failed to get backups for browsing:', error);
    res.status(500).json({ error: 'Failed to get backups' });
  }
}

/**
 * Get files in a backup at a specific path
 */
export async function getFilesInBackup(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { clientId, backupId, path } = req.query;

    if (!clientId || !backupId) {
      res.status(400).json({ error: 'Client ID and backup ID are required' });
      return;
    }

    if (!(await assertClientAccess(req, res, { id: String(clientId) }))) return;

    const backupPath = path && typeof path === 'string' ? path : '/';

    // Get the backup details to find the path on disk
    const fileBackups = await dbService.getFileBackups(Number(clientId));
    const backup = fileBackups.find(b => b.id === Number(backupId));

    if (!backup) {
      // Distinguishable from the storage errors above: the id is genuinely not in
      // this client's completed backups (commonly pruned since the list loaded).
      res.status(404).json({
        error: 'Backup not found',
        detail: `No completed backup with id ${backupId} for client ${clientId}`,
        hint: 'It may have been deleted or pruned — reload the backup list.',
      });
      return;
    }

    // Parse the backup path and list files
    const fs = await import('fs/promises');
    const pathModule = await import('path');

    const backupFolder = await resolveBackupFolder();

    // Get client info to get client name
    const clients = await dbService.getClients();
    const client = clients.find(c => c.id === Number(clientId));

    if (!client) {
      res.status(404).json({ error: 'Client not found' });
      return;
    }

    // Construct full path: /backupfolder/clientname/backuppath/requestedpath
    const backupBasePath = pathModule.normalize(pathModule.join(backupFolder, client.name, backup.path));
    let fullPath = backupBasePath;

    // If a subdirectory is requested, append it
    if (backupPath !== '/') {
      fullPath = pathModule.normalize(pathModule.join(backupBasePath, backupPath));
    }

    // Security check: use realpathSync to resolve symlinks before comparing
    const resolvedBase = resolveStoragePath(backupBasePath, 'Backup path not found');
    const resolvedFull = resolveStoragePath(fullPath, 'Path not found in backup');
    if (!resolvedFull.startsWith(resolvedBase + '/') && resolvedFull !== resolvedBase) {
      req.refusal = { reason: 'path outside the backup', clientId, client: client.name, backupId, path };
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    try {
      // Read the directory
      const entries = await fs.readdir(fullPath, { withFileTypes: true });

      const files = await Promise.all(
        entries.map(async (entry) => {
          const entryPath = pathModule.join(fullPath, entry.name);
          const relativePath = backupPath === '/'
            ? `/${entry.name}`
            : `${backupPath}/${entry.name}`;

          try {
            const stats = await fs.stat(entryPath);

            return {
              name: entry.name,
              path: relativePath,
              isDir: entry.isDirectory(),
              size: entry.isFile() ? stats.size : undefined,
              modifiedTime: stats.mtime.toISOString(),
            };
          } catch (err) {
            logger.error(`Failed to stat ${entryPath}:`, err);
            return {
              name: entry.name,
              path: relativePath,
              isDir: entry.isDirectory(),
            };
          }
        })
      );

      // Sort: directories first, then files
      files.sort((a, b) => {
        if (a.isDir && !b.isDir) return -1;
        if (!a.isDir && b.isDir) return 1;
        return a.name.localeCompare(b.name);
      });

      res.json({ files });
    } catch (error: any) {
      if (isPermissionDenied(error)) {
        sendStorageError(permissionError(fullPath), res);
        return;
      }
      if (error.code === 'ENOENT') {
        res.status(404).json({ error: 'Path not found in backup' });
        return;
      }
      if (error.code === 'EACCES') {
        req.refusal = false; // St0r's own file permissions, not the user's
        res.status(403).json({ error: 'Permission denied' });
        return;
      }
      throw error;
    }
  } catch (error) {
    if (sendStorageError(error, res)) return;
    logger.error('Failed to get files in backup:', error);
    res.status(500).json({ error: 'Failed to get files' });
  }
}

/**
 * Download a file from a backup
 */
export async function downloadFile(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { clientId, backupId, path } = req.query;

    if (!clientId || !backupId || !path || typeof path !== 'string') {
      res.status(400).json({ error: 'Client ID, backup ID, and file path are required' });
      return;
    }

    if (!(await assertClientAccess(req, res, { id: String(clientId) }))) return;

    // Get the backup details
    const fileBackups = await dbService.getFileBackups(Number(clientId));
    const backup = fileBackups.find(b => b.id === Number(backupId));

    if (!backup) {
      res.status(404).json({ error: 'Backup not found' });
      return;
    }

    // Construct the full file path
    const pathModule = await import('path');

    // Read backup folder location
    const backupFolder = await resolveBackupFolder();

    // Get client info
    const clients = await dbService.getClients();
    const client = clients.find(c => c.id === Number(clientId));

    if (!client) {
      res.status(404).json({ error: 'Client not found' });
      return;
    }

    const fullPath = pathModule.join(backupFolder, client.name, backup.path, path);

    // Security check: use realpathSync to resolve symlinks before comparing
    const backupBasePath = pathModule.join(backupFolder, client.name, backup.path);
    const resolvedDlBase = resolveStoragePath(backupBasePath, 'Backup path not found');
    const resolvedDlFull = resolveStoragePath(fullPath, 'File not found');
    if (!isWithin(resolvedDlBase, resolvedDlFull)) {
      logger.warn('[browse] download rejected outside the client folder');
      req.refusal = { reason: 'path outside the backup', clientId, client: client.name, backupId, path };
      res.status(403).json({ error: 'Invalid file path' });
      return;
    }

    // The realpath check above can go stale: any directory on the way may be
    // swapped for a symlink before the open. openFileWithin re-checks the file
    // that was actually opened, from its descriptor. Work from that handle
    // only, so the file that is stat'ed is the file that is streamed.
    let handle: import('fs/promises').FileHandle;
    let stats: import('fs').Stats;
    try {
      ({ handle, stats } = await openFileWithin(resolvedDlFull, resolvedDlBase));
    } catch (err) {
      if (err instanceof OutsideRootError) {
        logger.warn('[browse] download refused after the file path changed');
        req.refusal = { reason: 'path outside the backup', clientId, client: client.name, backupId, path };
        res.status(403).json({ error: 'Invalid file path' });
        return;
      }
      res.status(404).json({ error: 'File not found' });
      return;
    }

    if (stats.isDirectory()) {
      await handle.close();
      res.status(400).json({ error: 'Cannot download a directory' });
      return;
    }

    if (!stats.isFile()) {
      await handle.close();
      res.status(400).json({ error: 'Not a regular file' });
      return;
    }

    // Reject files over 2 GB to prevent excessive memory/bandwidth usage
    if (stats.size > 2 * 1024 * 1024 * 1024) {
      await handle.close();
      res.status(400).json({ error: 'File too large to download directly (> 2 GB)' });
      return;
    }

    audit(req, 'download-file', { client: client.name, clientId: Number(clientId), backupId: Number(backupId), path, bytes: stats.size });

    // Send file
    const fileName = pathModule.basename(resolvedDlFull);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', stats.size);

    if (stats.size === 0) {
      await handle.close();
      res.end();
      return;
    }
    // At most the size that was sent as Content-Length.
    // streamToResponse closes the handle when the client disconnects; with
    // pipe() an aborted download kept its descriptor open until GC.
    const readStream = handle.createReadStream({ start: 0, end: stats.size - 1 });
    try {
      await streamToResponse(readStream, res);
    } catch (error) {
      logger.error('Error streaming file:', error);
    }
  } catch (error) {
    if (sendStorageError(error, res)) return;
    logger.error('Failed to download file:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to download file' });
    }
  }
}

async function* prepend<T>(head: T, rest: AsyncIterable<T>): AsyncGenerator<T> {
  yield head;
  yield* rest;
}

/**
 * Write a ZIP of `files` to `out`. Every file is opened with openFileWithin
 * against `realRoot` and archived from that handle; one that has moved out of
 * `realRoot`, or is no longer a regular file, is skipped. Ends `out`.
 * Exported for tests.
 */
export async function zipVettedFiles(
  files: AsyncIterable<{ rel: string; path: string }>,
  realRoot: string,
  out: import('stream').Writable,
  onSkip: (skip: WalkSkip) => void = () => {},
): Promise<void> {
  const zip = new ZipWriter(out);
  for await (const entry of files) {
    if (out.destroyed) return;
    let opened;
    try {
      opened = await openFileWithin(entry.path, realRoot);
    } catch (err) {
      onSkip({ path: entry.rel, reason: err instanceof OutsideRootError ? 'outside-root' : 'unreadable' });
      continue;
    }
    try {
      if (!opened.stats.isFile()) {
        onSkip({ path: entry.rel, reason: 'special-file' });
        continue;
      }
      await zip.addFile(entry.rel, opened.handle, opened.stats);
    } finally {
      await opened.handle.close().catch(() => undefined);
    }
  }
  if (!out.destroyed) await zip.finish();
}

/**
 * Download a folder from a backup as a ZIP archive
 */
export async function downloadFolder(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { clientId, backupId, path } = req.query;

    if (!clientId || !backupId || !path || typeof path !== 'string') {
      res.status(400).json({ error: 'clientId, backupId, and path are required' });
      return;
    }

    if (!(await assertClientAccess(req, res, { id: String(clientId) }))) return;

    const fileBackups = await dbService.getFileBackups(Number(clientId));
    const backup = fileBackups.find(b => b.id === Number(backupId));
    if (!backup) { res.status(404).json({ error: 'Backup not found' }); return; }

    const pathModule = await import('path');
    const fs = await import('fs');

    const backupFolder = await resolveBackupFolder();

    const clients = await dbService.getClients();
    const client = clients.find(c => c.id === Number(clientId));
    if (!client) { res.status(404).json({ error: 'Client not found' }); return; }

    const fullPath = pathModule.join(backupFolder, client.name, backup.path, path);
    const backupBasePath = pathModule.join(backupFolder, client.name, backup.path);

    // Resolve symlinks for security check
    const resolvedBase = resolveStoragePath(backupBasePath, 'Backup path not found');
    const resolvedFull = resolveStoragePath(fullPath, 'Folder not found');
    if (!isWithin(resolvedBase, resolvedFull)) {
      logger.warn('[browse] folder download rejected outside the client folder');
      req.refusal = { reason: 'path outside the backup', clientId, client: client.name, backupId, path };
      res.status(403).json({ error: 'Invalid path' }); return;
    }

    // Must be a directory
    const stat = await fs.promises.stat(resolvedFull);
    if (!stat.isDirectory()) { res.status(400).json({ error: 'Path is not a directory' }); return; }

    const folderName = pathModule.basename(resolvedFull) || 'backup';
    const zipName = `${folderName}.zip`;

    // Walk the folder ourselves rather than `zip -r`, which follows every
    // symlink: links that leave this client's storage folder are skipped, and
    // junction loops are cut (see walkFilesWithin). Each file is then opened
    // with openFileWithin, which checks the file actually opened is still in
    // the client's folder, and archived from that handle — nothing is
    // re-opened by name after the check.
    const clientRoot = resolveStoragePath(pathModule.join(backupFolder, client.name), 'Client folder not found');
    const skipped: WalkSkip[] = [];
    const files = walkFilesWithin(resolvedFull, clientRoot, (s) => skipped.push(s));
    const first = await files.next();
    if (first.done) {
      res.status(404).json({ error: 'Folder contains no downloadable files' });
      return;
    }

    audit(req, 'download-folder', { client: client.name, clientId: Number(clientId), backupId: Number(backupId), path });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`);

    try {
      await zipVettedFiles(prepend(first.value, files), clientRoot, res, (s) => skipped.push(s));
    } catch (e) {
      // Headers and part of the archive are out; all that is left is to cut it off.
      logger.error('[browse] zip error:', e);
      res.destroy();
    }
    if (skipped.length) {
      const outside = skipped.filter((s) => s.reason === 'outside-root').length;
      logger.warn(`[browse] folder download skipped ${skipped.length} entries (${outside} links outside the client folder)`);
    }
  } catch (error) {
    if (sendStorageError(error, res)) return;
    logger.error('Failed to download folder:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to download folder' });
  }
}

const MAX_RESTORE_PATHS = 200;

/** "/C/Users/x.txt" or "/C/Users/" (a directory): absolute, no empty, "." or ".." parts, no backslashes. */
function isRestorablePath(p: unknown): p is string {
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('\\') || p.includes('\0')) return false;
  if (p === '/') return true;
  const parts = (p.endsWith('/') ? p.slice(1, -1) : p.slice(1)).split('/');
  return parts.every((part) => part !== '' && part !== '.' && part !== '..');
}

/** Directory to hand UrBackup, and the entry in it to restore (none = the whole directory). */
function restoreTarget(p: string): { dir: string; name?: string } {
  if (p.endsWith('/')) return { dir: p === '/' ? '/' : p.slice(0, -1) };
  const cut = p.lastIndexOf('/');
  return { dir: cut === 0 ? '/' : p.slice(0, cut), name: p.slice(cut + 1) };
}

/**
 * Restore files to the client
 */
export async function restoreFiles(req: AuthRequest, res: Response): Promise<void> {
  try {
    const { clientId, backupId, paths, restorePath } = req.body;

    if (!clientId || !backupId || !paths || !Array.isArray(paths) || paths.length === 0) {
      res.status(400).json({ error: 'Client ID, backup ID, and file paths are required' });
      return;
    }
    if (!/^\d+$/.test(String(clientId)) || !/^\d+$/.test(String(backupId))) {
      res.status(400).json({ error: 'Client ID and backup ID must be numbers' });
      return;
    }
    if (paths.length > MAX_RESTORE_PATHS || !paths.every(isRestorablePath)) {
      res.status(400).json({ error: `Paths must be up to ${MAX_RESTORE_PATHS} absolute paths inside the backup` });
      return;
    }
    if (restorePath) {
      res.status(400).json({ error: 'UrBackup restores files to their original location only' });
      return;
    }

    // Route is admin-only today, but check scope anyway so it stays correct
    // if that ever changes — every other per-client endpoint does.
    if (!(await assertClientAccess(req, res, { id: String(clientId) }))) return;

    // Get client info
    const clients = await dbService.getClients();
    const client = clients.find(c => c.id === Number(clientId));

    if (!client) {
      res.status(404).json({ error: 'Client not found' });
      return;
    }

    // Get the backup details
    const fileBackups = await dbService.getFileBackups(Number(clientId));
    const backup = fileBackups.find(b => b.id === Number(backupId));

    if (!backup) {
      res.status(404).json({ error: 'Backup not found' });
      return;
    }

    // One UrBackup restore per selected entry, as UrBackup's own UI does it:
    // a directory (trailing "/") is restored whole, a file through its parent
    // directory plus a filter naming it.
    const started: string[] = [];
    let failure: string | null = null;
    for (const p of paths as string[]) {
      const { dir, name } = restoreTarget(p);
      const result = await urbackupService.restoreFromFileBackup(Number(clientId), Number(backupId), dir, name);
      if (!result.ok) { failure = result.error; break; }
      started.push(p);
    }

    if (started.length > 0) {
      audit(req, 'restore-files', {
        client: client.name, clientId: Number(clientId), backupId: Number(backupId), paths: started,
      });
    }

    if (failure) {
      logger.error(`UrBackup restore failed for ${client.name}: ${failure}`);
      const offline = failure === 'client_not_online';
      res.status(offline ? 409 : 502).json({
        error: offline ? `${client.name} is offline — it must be connected to restore files` : 'Failed to initiate restore',
        details: failure,
        started,
      });
      return;
    }

    res.json({
      success: true,
      message: 'Restore initiated successfully',
      started,
    });
  } catch (error) {
    logger.error('Failed to restore files:', error);
    res.status(500).json({ error: 'Failed to initiate restore' });
  }
}
