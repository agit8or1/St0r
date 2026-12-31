import { execFile, spawn, type ChildProcess } from 'child_process';
import { promisify } from 'util';
import { readdir, stat, unlink, mkdir, mkdtemp, rm, writeFile, copyFile, chmod } from 'fs/promises';
import { existsSync, createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { join, resolve, sep } from 'path';
import { tmpdir } from 'os';
import { logger } from '../utils/logger.js';

/** `name` resolved inside `dir`, or null when it would land anywhere else (separators, dot segments, absolute paths). */
function inside(dir: string, name: string): string | null {
  const base = resolve(dir);
  const full = resolve(base, name);
  return full.startsWith(base + sep) ? full : null;
}

const execFileAsync = promisify(execFile);

export class DatabaseBackupService {
  // ST0R_DB_BACKUP_DIR exists so tests can use a throwaway directory.
  private backupDir = process.env.ST0R_DB_BACKUP_DIR || '/opt/urbackup-gui/backups';
  private retentionDays = 30;

  constructor() {
    this.ensureBackupDirectory();
  }

  private async ensureBackupDirectory() {
    try {
      if (!existsSync(this.backupDir)) {
        await mkdir(this.backupDir, { recursive: true });
        logger.info(`Created backup directory: ${this.backupDir}`);
      }
      // Dumps written before 3.2.171 were readable by every account on the server.
      for (const file of await readdir(this.backupDir)) {
        if (file.startsWith('urbackup_gui_db_backup_')) await this.makePrivate(join(this.backupDir, file));
      }
    } catch (error) {
      logger.error('Failed to prepare backup directory:', error);
    }
  }

  private async makePrivate(path: string) {
    try {
      const { mode } = await stat(path);
      if (mode & 0o077) await chmod(path, 0o600);
    } catch (error) {
      logger.warn(`Could not restrict the permissions of ${path}:`, error);
    }
  }

  /**
   * Get MySQL database credentials from environment
   */
  private getMySQLConfig(): { host: string; user: string; password: string; database: string } {
    return {
      host: process.env.DB_HOST || 'localhost',
      user: process.env.DB_USER || 'urbackup',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'urbackup_gui'
    };
  }

  /**
   * Create a backup of the GUI's MySQL database
   */
  async createBackup(): Promise<{ success: boolean; backupPath?: string; error?: string }> {
    try {
      await this.ensureBackupDirectory();

      const config = this.getMySQLConfig();

      // Create timestamp for backup filename
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('T')[0] + '_' +
                       new Date().toTimeString().split(' ')[0].replace(/:/g, '-');
      const backupFileName = `urbackup_gui_db_backup_${timestamp}.sql`;
      const backupPath = join(this.backupDir, backupFileName);

      logger.info(`Creating MySQL database backup: ${backupFileName}`);

      // Write credentials to a temp config file (mode 0600) so the password
      // never appears in process arguments or the shell command string.
      const tmpDir = await mkdtemp(join(tmpdir(), 'st0r-dump-'));
      const tmpConfig = join(tmpDir, 'client.cnf');
      await writeFile(
        tmpConfig,
        `[mysqldump]\npassword=${config.password}\n`,
        { mode: 0o600 }
      );

      try {
        // Use spawn (no shell) — each argument is a discrete value, not
        // interpreted by a shell, so injection is not possible.
        await new Promise<void>((resolve, reject) => {
          const child = spawn(
            'mysqldump',
            [
              `--defaults-extra-file=${tmpConfig}`,
              '-h', config.host,
              '-u', config.user,
              config.database,
            ],
            { stdio: ['ignore', 'pipe', 'pipe'] }
          );

          // Wait for BOTH mysqldump to exit and the file to be fully flushed:
          // resolving on the child's exit alone let stat/gzip run while the
          // last chunks were still being written, producing a truncated dump.
          const written = pipeline(child.stdout, createWriteStream(backupPath, { mode: 0o600 }));

          const stderrChunks: Buffer[] = [];
          child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

          const exited = new Promise<void>((res, rej) => {
            child.on('error', rej);
            child.on('close', (code) => {
              if (code === 0) {
                res();
              } else {
                const msg = Buffer.concat(stderrChunks).toString().trim();
                rej(new Error(`mysqldump exited ${code}: ${msg}`));
              }
            });
          });
          Promise.all([exited, written]).then(() => resolve(), reject);
        });

        logger.info(`Database backup created successfully: ${backupPath}`);

        // Verify backup file was created and has content
        const stats = await stat(backupPath);
        if (stats.size === 0) {
          throw new Error('Backup file is empty');
        }

        // Compress the backup — execFile, no shell
        await execFileAsync('gzip', ['-f', backupPath]);
        const compressedPath = `${backupPath}.gz`;

        logger.info(`Database backup compressed: ${compressedPath}`);

        // Clean up old backups
        await this.cleanupOldBackups();

        return {
          success: true,
          backupPath: compressedPath
        };
      } catch (execError: any) {
        logger.error('Backup command failed:', execError);
        // A failed or partial dump must not be left behind looking like a backup.
        await unlink(backupPath).catch(() => {});
        return {
          success: false,
          error: `Backup command failed: ${execError.message}`
        };
      } finally {
        // Always remove the temp credentials file
        await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    } catch (error: any) {
      logger.error('Failed to create database backup:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }

  /**
   * Clean up backups older than retention period
   */
  async cleanupOldBackups(): Promise<number> {
    try {
      const files = await readdir(this.backupDir);
      const now = Date.now();
      const retentionMs = this.retentionDays * 24 * 60 * 60 * 1000;
      let deletedCount = 0;

      for (const file of files) {
        if (file.startsWith('urbackup_gui_db_backup_') && file.endsWith('.gz')) {
          const filePath = join(this.backupDir, file);
          const stats = await stat(filePath);
          const fileAge = now - stats.mtimeMs;

          if (fileAge > retentionMs) {
            await unlink(filePath);
            deletedCount++;
            logger.info(`Deleted old backup: ${file} (age: ${Math.floor(fileAge / (24 * 60 * 60 * 1000))} days)`);
          }
        }
      }

      if (deletedCount > 0) {
        logger.info(`Cleaned up ${deletedCount} old backup(s)`);
      }

      return deletedCount;
    } catch (error) {
      logger.error('Failed to cleanup old backups:', error);
      return 0;
    }
  }

  /**
   * List all available backups
   */
  async listBackups(): Promise<Array<{ name: string; size: number; created: Date; age: string }>> {
    try {
      const files = await readdir(this.backupDir);
      const backups: Array<{ name: string; size: number; created: Date; age: string }> = [];

      for (const file of files) {
        if (file.startsWith('urbackup_gui_db_backup_') && file.endsWith('.gz')) {
          const filePath = join(this.backupDir, file);
          const stats = await stat(filePath);
          const ageMs = Date.now() - stats.mtimeMs;
          const ageDays = Math.floor(ageMs / (24 * 60 * 60 * 1000));

          backups.push({
            name: file,
            size: stats.size,
            created: stats.mtime,
            age: ageDays === 0 ? 'Today' :
                 ageDays === 1 ? '1 day ago' :
                 `${ageDays} days ago`
          });
        }
      }

      // Sort by creation date, newest first
      backups.sort((a, b) => b.created.getTime() - a.created.getTime());

      return backups;
    } catch (error) {
      logger.error('Failed to list backups:', error);
      return [];
    }
  }

  /**
   * Delete a specific backup file by filename
   */
  async deleteBackup(filename: string): Promise<{ success: boolean; error?: string }> {
    try {
      // Validate filename to prevent path traversal — must match expected pattern exactly
      if (!/^urbackup_gui_db_backup_[\d\-_]+\.sql\.gz$/.test(filename)) {
        return { success: false, error: 'Invalid backup filename' };
      }
      const filePath = inside(this.backupDir, filename);
      if (!filePath) return { success: false, error: 'Invalid backup filename' };
      await unlink(filePath);
      logger.info(`Backup deleted: ${filename}`);
      return { success: true };
    } catch (error: any) {
      logger.error('Failed to delete backup:', error);
      return { success: false, error: error.message };
    }
  }

  /**
   * Get full path for a validated backup filename (for download streaming)
   */
  getBackupPath(filename: string): string | null {
    if (!/^urbackup_gui_db_backup_[\d\-_]+\.sql\.gz$/.test(filename)) return null;
    const filePath = inside(this.backupDir, filename);
    return filePath && existsSync(filePath) ? filePath : null;
  }

  /**
   * Restore database from a backup file (by filename in backupDir, or a temp path)
   */
  async restoreBackup(sourcePath: string): Promise<{ success: boolean; error?: string }> {
    try {
      const config = this.getMySQLConfig();
      const tmpDir = await mkdtemp(join(tmpdir(), 'st0r-restore-'));
      const tmpConfig = join(tmpDir, 'client.cnf');
      await writeFile(tmpConfig, `[client]\npassword=${config.password}\n`, { mode: 0o600 });

      try {
        await new Promise<void>((resolve, reject) => {
          // Decompress with gunzip piped into mysql
          const gunzip = spawn('gunzip', ['-c', sourcePath], { stdio: ['ignore', 'pipe', 'pipe'] });
          const mysql = spawn(
            'mysql',
            [`--defaults-extra-file=${tmpConfig}`, '-h', config.host, '-u', config.user, config.database],
            { stdio: ['pipe', 'pipe', 'pipe'] }
          );

          gunzip.stdout.pipe(mysql.stdin);
          // mysql may exit before reading everything; don't crash on EPIPE.
          mysql.stdin.on('error', () => {});

          const errChunks: Buffer[] = [];
          mysql.stderr.on('data', (c: Buffer) => errChunks.push(c));
          gunzip.stderr.on('data', (c: Buffer) => errChunks.push(c));

          // A corrupt or truncated archive makes gunzip fail part-way while mysql
          // happily applies the SQL it did get and exits 0. Only mysql's exit
          // code used to count, so that was reported as a successful restore.
          const exitOf = (p: ChildProcess, name: string) => new Promise<void>((res, rej) => {
            p.on('error', rej);
            p.on('close', (code) => {
              if (code === 0) res();
              else rej(new Error(`${name} exited ${code}: ${Buffer.concat(errChunks).toString().trim()}`));
            });
          });
          Promise.all([exitOf(gunzip, 'gunzip'), exitOf(mysql, 'mysql restore')]).then(() => resolve(), reject);
        });

        logger.info('Database restore completed');
        return { success: true };
      } finally {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    } catch (error: any) {
      logger.error('Database restore failed');
      return { success: false, error: error.message };
    }
  }

  /**
   * Accept an uploaded file (already saved to uploadPath), validate, move to backupDir, restore
   */
  async restoreFromUpload(uploadPath: string, originalName: string): Promise<{ success: boolean; savedAs?: string; error?: string }> {
    // The upload (up to 100 MB in the temp directory) and its gzipped copy are
    // removed on every path; a rejected name or a failing step used to leave them.
    // Uploads are saved by multer in the temporary directory; anything else is not an upload of ours.
    const upload = inside(tmpdir(), uploadPath);
    if (!upload) return { success: false, error: 'Invalid upload' };
    try {
      return await this.restoreFromUploadInner(upload, originalName);
    } finally {
      await unlink(upload).catch(() => {});
      await unlink(`${upload}.gz`).catch(() => {});
    }
  }

  private async restoreFromUploadInner(uploadPath: string, originalName: string): Promise<{ success: boolean; savedAs?: string; error?: string }> {
    try {
      // Accept .sql.gz or .sql files
      const isGz = originalName.endsWith('.sql.gz') || originalName.endsWith('.gz');
      const isSql = originalName.endsWith('.sql');
      if (!isGz && !isSql) {
        return { success: false, error: 'File must be a .sql or .sql.gz backup' };
      }

      let restorePath = uploadPath;

      // If it's plain SQL, gzip it before storing
      if (isSql) {
        const gzPath = `${uploadPath}.gz`;
        await new Promise<void>((resolve, reject) => {
          const gz = spawn('gzip', ['-c', uploadPath], { stdio: ['ignore', 'pipe', 'pipe'] });
          // Restore reads gzPath next, so it must be completely flushed first.
          const written = pipeline(gz.stdout, createWriteStream(gzPath, { mode: 0o600 }));
          const exited = new Promise<void>((res, rej) => {
            gz.on('error', rej);
            gz.on('close', (code) => code === 0 ? res() : rej(new Error(`gzip failed: ${code}`)));
          });
          Promise.all([exited, written]).then(() => resolve(), reject);
        });
        await unlink(uploadPath).catch(() => {});
        restorePath = gzPath;
      }

      // Restore
      const result = await this.restoreBackup(restorePath);
      if (!result.success) {
        await unlink(restorePath).catch(() => {});
        return result;
      }

      // Save to backupDir with auto-name
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').substring(0, 19);
      const savedFilename = `urbackup_gui_db_backup_${timestamp}_restored.sql.gz`;
      const savedPath = join(this.backupDir, savedFilename);
      await copyFile(restorePath, savedPath);
      await chmod(savedPath, 0o600);
      await unlink(restorePath).catch(() => {});

      logger.info('Uploaded backup restored and saved');
      return { success: true, savedAs: savedFilename };
    } catch (error: any) {
      logger.error('Failed to restore from upload');
      return { success: false, error: error.message };
    }
  }

  /**
   * Get backup statistics
   */
  async getBackupStats(): Promise<{
    totalBackups: number;
    totalSize: number;
    oldestBackup: Date | null;
    newestBackup: Date | null;
  }> {
    try {
      const backups = await this.listBackups();

      if (backups.length === 0) {
        return {
          totalBackups: 0,
          totalSize: 0,
          oldestBackup: null,
          newestBackup: null
        };
      }

      const totalSize = backups.reduce((sum, backup) => sum + backup.size, 0);

      return {
        totalBackups: backups.length,
        totalSize,
        oldestBackup: backups[backups.length - 1].created,
        newestBackup: backups[0].created
      };
    } catch (error) {
      logger.error('Failed to get backup stats:', error);
      return {
        totalBackups: 0,
        totalSize: 0,
        oldestBackup: null,
        newestBackup: null
      };
    }
  }
}

// Create singleton instance
export const databaseBackupService = new DatabaseBackupService();
