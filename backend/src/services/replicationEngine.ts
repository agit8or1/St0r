import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { query } from '../config/database.js';
import { decrypt } from './secrets.js';
import { buildSshArgs, knownHostsLine, shQuote } from './sshTarget.js';
import { logger } from '../utils/logger.js';
import { RsyncOutput } from './rsyncOutput.js';

const execFileAsync = promisify(execFile);

interface ReplicationTarget {
  id: string;
  name: string;
  host: string;
  port: number;
  ssh_user: string;
  auth_type: 'ssh_key' | 'password';
  ssh_private_key_encrypted: string | null;
  ssh_password_encrypted: string | null;
  ssh_known_host_fingerprint: string | null;
  target_root_path: string;
  target_repo_paths_map: Record<string, string> | null;
  target_db_type: 'sqlite' | 'mysql';
  target_db_dsn_encrypted: string | null;
  verify_after_sync: boolean;
  checksum_verify: boolean;
  bandwidth_limit_mbps: number;
  exclude_patterns: string[] | null;
  standby_service_mode: 'running_readonly' | 'stopped';
  service_stop_cmd: string;
  service_start_cmd: string;
  btrfs_mode: 'auto' | 'btrfs_send' | 'rsync';
}

interface ReplicationSettings {
  state_set_json: string;
  default_bandwidth_limit_mbps: number;
  default_verify_after_sync: boolean;
  default_checksum_verify: boolean;
}

interface BtrfsSubvol {
  relPath: string;      // relative to btrfs mount root
  absPath: string;      // absolute path on local filesystem
  name: string;         // basename
  uuid: string;
  parentUuid: string | null;
  gen: number;
}

const MAX_LOG_BYTES = 50 * 1024; // 50KB
// rsync --info=progress2 reports several times a second for hours; write the
// progress row at most this often instead of one UPDATE per output chunk.
export const PROGRESS_WRITE_INTERVAL_MS = 2000;
// Only the start of a child's stderr is ever reported; don't keep the rest.
const MAX_STDERR_CHARS = 8 * 1024;
const appendCapped = (buf: string, chunk: Buffer): string =>
  buf.length >= MAX_STDERR_CHARS ? buf : (buf + chunk.toString()).slice(0, MAX_STDERR_CHARS);

class ReplicationEngine {
  private locks = new Map<string, boolean>();

  async runTarget(targetId: string, trigger: 'hook' | 'schedule' | 'manual'): Promise<string> {
    if (this.locks.get(targetId)) {
      logger.warn(`[ReplicationEngine] Target ${targetId} already running, skipping`);
      throw new Error('A replication run is already in progress for this target');
    }

    const runId = randomUUID();
    this.locks.set(targetId, true);

    // Create run record. If that fails the run never starts, so release the
    // lock — otherwise one database hiccup blocked the target until restart.
    try {
      await query(
        `INSERT INTO replication_runs (id, target_id, status, trigger_type, step, details_json)
         VALUES (?, ?, 'running', ?, 'initializing', ?)`,
        [runId, targetId, trigger, JSON.stringify({ log: '' })]
      );
    } catch (err) {
      this.locks.delete(targetId);
      throw err;
    }

    // Run async (don't await so caller gets runId immediately)
    this.executeRun(runId, targetId).finally(() => {
      this.locks.delete(targetId);
    });

    return runId;
  }

  isRunning(targetId: string): boolean {
    return this.locks.get(targetId) === true;
  }

  private async appendLog(runId: string, text: string): Promise<void> {
    try {
      const rows = await query<any[]>(
        'SELECT details_json FROM replication_runs WHERE id = ?',
        [runId]
      );
      if (!rows.length) return;
      // MariaDB's JSON type is LONGTEXT, so mysql2 returns the column as a string.
      const raw = rows[0].details_json;
      const details = (typeof raw === 'string' ? JSON.parse(raw) : raw) || { log: '' };
      let log: string = details.log || '';
      log += text + '\n';
      // Trim to max size
      if (log.length > MAX_LOG_BYTES) {
        log = log.slice(log.length - MAX_LOG_BYTES);
      }
      details.log = log;
      await query(
        'UPDATE replication_runs SET details_json = ? WHERE id = ?',
        [JSON.stringify(details), runId]
      );
    } catch {
      // Non-fatal
    }
  }

  private async updateStep(runId: string, step: string, progress?: number): Promise<void> {
    const updates: string[] = ['step = ?'];
    const params: any[] = [step];
    if (progress !== undefined) {
      updates.push('progress = ?');
      params.push(progress);
    }
    params.push(runId);
    await query(`UPDATE replication_runs SET ${updates.join(', ')} WHERE id = ?`, params);
    await this.appendLog(runId, `[${new Date().toISOString()}] ${step}`);
  }

  private async failRun(runId: string, error: string): Promise<void> {
    await query(
      `UPDATE replication_runs SET status = 'failed', finished_at = NOW(), error_message = ?, step = 'failed' WHERE id = ?`,
      [error.substring(0, 2048), runId]
    );
    await this.appendLog(runId, `ERROR: ${error}`);
  }

  private async executeRun(runId: string, targetId: string): Promise<void> {
    let keyFile: string | null = null;
    let knownHostsFile: string | null = null;
    let snapshotFile: string | null = null;

    try {
      // Load target
      const targets = await query<any[]>(
        'SELECT * FROM replication_targets WHERE id = ?',
        [targetId]
      );
      if (!targets.length) throw new Error('Target not found');
      const target: ReplicationTarget = targets[0];
      target.btrfs_mode = target.btrfs_mode || 'auto';
      target.target_repo_paths_map = target.target_repo_paths_map
        ? (typeof target.target_repo_paths_map === 'string'
            ? JSON.parse(target.target_repo_paths_map)
            : target.target_repo_paths_map)
        : null;
      target.exclude_patterns = target.exclude_patterns
        ? (typeof target.exclude_patterns === 'string'
            ? JSON.parse(target.exclude_patterns)
            : target.exclude_patterns)
        : null;

      // Load settings
      const settingsRows = await query<any[]>('SELECT * FROM replication_settings WHERE id = 1');
      const settings: ReplicationSettings = settingsRows[0] || {};
      const stateSet = settings.state_set_json
        ? JSON.parse(settings.state_set_json)
        : { include_paths: [], repo_paths: [], exclude_patterns: [], db: { type: 'sqlite', sqlite_path: '' } };

      // Prepare SSH key file
      await this.updateStep(runId, 'preflight: preparing SSH credentials');
      if (target.auth_type === 'ssh_key' && target.ssh_private_key_encrypted) {
        const privateKey = decrypt(target.ssh_private_key_encrypted);
        keyFile = path.join(os.tmpdir(), `repl_key_${runId}`);
        await fs.writeFile(keyFile, privateKey, { mode: 0o600 });
      }

      // Known hosts file
      if (target.ssh_known_host_fingerprint) {
        knownHostsFile = path.join(os.tmpdir(), `repl_known_hosts_${runId}`);
        await fs.writeFile(
          knownHostsFile,
          knownHostsLine(target, target.ssh_known_host_fingerprint),
          { mode: 0o600 }
        );
      }

      const sshArgs = this.buildSshArgs(target, keyFile, knownHostsFile);

      // Preflight: SSH connectivity
      await this.updateStep(runId, 'preflight: testing SSH connectivity');
      await this.sshExec(target, sshArgs, 'echo replication_ok', 10000);

      // Preflight: check tools on remote (rsync or btrfs depending on mode)
      if (target.btrfs_mode === 'rsync') {
        await this.updateStep(runId, 'preflight: checking rsync on remote');
        await this.sshExec(target, sshArgs, 'which rsync', 10000);
      } else if (target.btrfs_mode === 'btrfs_send') {
        await this.updateStep(runId, 'preflight: checking btrfs-progs on remote');
        await this.sshExec(target, sshArgs, 'which btrfs', 10000);
      } else {
        // auto — check rsync at minimum; btrfs checked per-path later
        await this.updateStep(runId, 'preflight: checking rsync on remote');
        await this.sshExec(target, sshArgs, 'which rsync', 10000);
      }

      // Stop standby service if configured
      if (target.standby_service_mode === 'stopped' && target.service_stop_cmd) {
        await this.updateStep(runId, 'stopping standby service');
        // Validate: only allow systemctl start/stop/restart <unit> or service <unit> start/stop
        const stopCmd = target.service_stop_cmd.trim();
        if (!/^(systemctl\s+(stop|start|restart|reload)\s+[\w@.:-]+|service\s+[\w@.:-]+\s+(stop|start|restart))$/.test(stopCmd)) {
          throw new Error(`Refused to run service_stop_cmd with unsafe characters: ${stopCmd}`);
        }
        await this.sshExec(target, sshArgs, stopCmd, 30000);
      }

      // Snapshot UrBackup SQLite DB
      if (stateSet.db?.type === 'sqlite' && stateSet.db?.sqlite_path) {
        await this.updateStep(runId, 'creating SQLite snapshot');
        // Validate sqlite_path to only allow safe filesystem characters
        if (!/^[a-zA-Z0-9/_. -]+$/.test(stateSet.db.sqlite_path)) {
          await this.appendLog(runId, `Warning: SQLite path contains invalid characters, skipping snapshot`);
        } else {
        snapshotFile = path.join(os.tmpdir(), `repl_db_${runId}.sqlite`);
        try {
          // The dot-command is passed as the SQL argument (not shell-expanded), so sqlite3 runs
          // it and exits. With -cmd it went on to read SQL from stdin until the timeout killed it.
          await execFileAsync('sqlite3', [
            stateSet.db.sqlite_path,
            `.backup ${snapshotFile}`,
          ], { timeout: 60000 });
          await query(
            'UPDATE replication_runs SET snapshot_timestamp = NOW() WHERE id = ?',
            [runId]
          );
        } catch (err: any) {
          await this.appendLog(runId, `Warning: SQLite snapshot failed: ${err.message}`);
        }
        } // end else (valid sqlite_path)
      }

      // rsync include paths (state files — always use rsync, not btrfs)
      const bwlimit = target.bandwidth_limit_mbps || settings.default_bandwidth_limit_mbps || 0;
      let totalBytesSent = 0;

      for (const includePath of (stateSet.include_paths || [])) {
        await this.updateStep(runId, `syncing state path: ${includePath}`);
        const targetPath = `${target.ssh_user}@${target.host}:${target.target_root_path}${includePath}/`;
        const excludeArgs = (target.exclude_patterns || stateSet.exclude_patterns || [])
          .flatMap((p: string) => ['--exclude', p]);
        const bytes = await this.rsyncPath(
          runId, target, sshArgs, `${includePath}/`, targetPath,
          excludeArgs, bwlimit,
          target.checksum_verify || settings.default_checksum_verify
        );
        totalBytesSent += bytes;
      }

      // Sync repo paths — btrfs send/receive or rsync depending on mode + fs detection
      if (target.target_repo_paths_map && Object.keys(target.target_repo_paths_map).length > 0) {
        // Explicit source→target path mappings
        for (const [srcPath, dstPath] of Object.entries(target.target_repo_paths_map)) {
          await this.updateStep(runId, `syncing repo: ${srcPath}`);
          if (await this.shouldUseBtrfs(target, srcPath)) {
            await this.replicateBtrfsPath(runId, target, sshArgs, srcPath, dstPath);
          } else {
            const remotePath = `${target.ssh_user}@${target.host}:${dstPath}/`;
            const bytes = await this.rsyncPath(
              runId, target, sshArgs, `${srcPath}/`, remotePath,
              [], bwlimit, target.checksum_verify || settings.default_checksum_verify
            );
            totalBytesSent += bytes;
          }
        }
      } else {
        // Fall back to stateSet repo_paths → target_root_path/<path>
        for (const repoPath of (stateSet.repo_paths || [])) {
          await this.updateStep(runId, `syncing repo: ${repoPath}`);
          if (await this.shouldUseBtrfs(target, repoPath)) {
            const remoteDestPath = `${target.target_root_path}${repoPath}`;
            await this.replicateBtrfsPath(runId, target, sshArgs, repoPath, remoteDestPath);
          } else {
            const remotePath = `${target.ssh_user}@${target.host}:${target.target_root_path}${repoPath}/`;
            const bytes = await this.rsyncPath(
              runId, target, sshArgs, `${repoPath}/`, remotePath,
              [], bwlimit, target.checksum_verify || settings.default_checksum_verify
            );
            totalBytesSent += bytes;
          }
        }
      }

      // Transfer DB snapshot
      if (snapshotFile) {
        await this.updateStep(runId, 'transferring database snapshot');
        const remoteTmp = `${target.target_root_path}/repl_db_tmp_${runId}.sqlite`;
        const remoteFinal = stateSet.db?.sqlite_path || `${target.target_root_path}/backup_server.db`;
        try {
          await this.copyFileToRemote(target, sshArgs, snapshotFile, remoteTmp);
          // Atomic rename on remote
          await this.sshExec(target, sshArgs, `mv "${remoteTmp}" "${remoteFinal}"`, 15000);
        } catch (err: any) {
          // A standby without the matching database cannot take over, so this fails the run.
          await this.appendLog(runId, `DB transfer failed: ${err.message}`);
          throw new Error(`Database snapshot transfer failed: ${err.message.split('\n')[0]}`, { cause: err });
        }
      }

      // Verify (optional)
      if (target.verify_after_sync || settings.default_verify_after_sync) {
        await this.updateStep(runId, 'verifying transfer');
        try {
          // Validate path before embedding in shell command
          if (!/^[a-zA-Z0-9/_. -]+$/.test(target.target_root_path)) throw new Error('Invalid target_root_path characters');
          await this.sshExec(target, sshArgs, `ls "${target.target_root_path}"`, 15000);
        } catch (err: any) {
          await this.appendLog(runId, `Verify warning: ${err.message}`);
        }
      }

      // Start standby service
      if (target.standby_service_mode === 'stopped' && target.service_start_cmd) {
        await this.updateStep(runId, 'starting standby service');
        try {
          const startCmd = target.service_start_cmd.trim();
          if (!/^(systemctl\s+(stop|start|restart|reload)\s+[\w@.:-]+|service\s+[\w@.:-]+\s+(stop|start|restart))$/.test(startCmd)) {
            throw new Error(`Refused to run service_start_cmd with unsafe characters: ${startCmd}`);
          }
          await this.sshExec(target, sshArgs, startCmd, 30000);
        } catch (err: any) {
          await this.appendLog(runId, `Warning: could not start standby service: ${err.message}`);
        }
      }

      // Mark success. Lag: how far behind the primary the standby is as the run ends, i.e. the
      // age of the replicated point in time (the DB snapshot, else the start of the run).
      await query(
        `UPDATE replication_runs
         SET status = 'success', finished_at = NOW(), progress = 100, bytes_sent = ?,
             lag_seconds = TIMESTAMPDIFF(SECOND, COALESCE(snapshot_timestamp, started_at), NOW()),
             step = 'completed'
         WHERE id = ?`,
        [totalBytesSent, runId]
      );
      await this.appendLog(runId, `Completed successfully. Bytes sent: ${totalBytesSent}`);

      // Emit success event
      await this.emitEvent(targetId, 'run_finished', 'info',
        `Replication run ${runId} completed successfully`);

    } catch (err: any) {
      logger.error(`[ReplicationEngine] Run ${runId} failed:`, err);
      await this.failRun(runId, err.message || String(err));
      await this.emitEvent(targetId, 'failed', 'critical',
        `Replication run ${runId} failed: ${err.message}`);
    } finally {
      // Cleanup temp files
      const cleanups = [keyFile, knownHostsFile, snapshotFile].filter(Boolean) as string[];
      for (const f of cleanups) {
        try { await fs.unlink(f); } catch {}
      }
    }
  }

  // ── btrfs helpers ────────────────────────────────────────────────────────

  /**
   * Decide whether to use btrfs send/receive for a given source path.
   * btrfs_mode='rsync'      → always false
   * btrfs_mode='btrfs_send' → always true
   * btrfs_mode='auto'       → detect filesystem type at runtime
   */
  private async shouldUseBtrfs(target: ReplicationTarget, srcPath: string): Promise<boolean> {
    const mode = target.btrfs_mode || 'auto';
    if (mode === 'rsync') return false;
    if (mode === 'btrfs_send') return true;
    return this.detectBtrfs(srcPath);
  }

  /** Returns true if path is on a btrfs filesystem */
  private async detectBtrfs(fsPath: string): Promise<boolean> {
    try {
      const result = await execFileAsync(
        'findmnt', ['-n', '-o', 'FSTYPE', '--target', fsPath],
        { timeout: 5000 }
      );
      return result.stdout.trim() === 'btrfs';
    } catch {
      return false;
    }
  }

  /** Returns the btrfs mount point that contains fsPath */
  private async getBtrfsMountPoint(fsPath: string): Promise<string> {
    const result = await execFileAsync(
      'findmnt', ['-n', '-o', 'TARGET', '--target', fsPath],
      { timeout: 5000 }
    );
    return result.stdout.trim();
  }

  /**
   * List all btrfs subvolumes under underPath (absolute), sorted by generation asc.
   * Uses `btrfs subvolume list -u -q <mountPoint>` and filters by path prefix.
   */
  private async listLocalSubvols(mountPoint: string, underPath: string): Promise<BtrfsSubvol[]> {
    const result = await execFileAsync(
      'btrfs', ['subvolume', 'list', '-u', '-q', '-g', mountPoint],
      { timeout: 60000 }
    );

    const mountNorm = mountPoint.replace(/\/$/, '');
    const underNorm = underPath.replace(/\/$/, '');
    const subvols: BtrfsSubvol[] = [];

    for (const line of result.stdout.split('\n')) {
      // btrfs-progs prints "ID N gen G top level N parent_uuid P uuid U path REL/PATH" (P is "-"
      // padded to 36 columns when there is no parent). Each field is read by name, not position.
      const genM = line.match(/\bgen\s+(\d+)/);
      const uuidM = line.match(/(?:^|\s)uuid\s+([a-f0-9-]+)/);
      const parentM = line.match(/\bparent_uuid\s+([a-f0-9-]+)/);
      const pathM = line.match(/\spath\s+(.+)$/);
      if (!genM || !uuidM || !pathM) continue;
      const [genStr, uuid, parentUuidRaw, relPath] = [genM[1], uuidM[1], parentM ? parentM[1] : '-', pathM[1]];
      const absPath = `${mountNorm}/${relPath}`;
      if (!absPath.startsWith(underNorm + '/') && absPath !== underNorm) continue;

      subvols.push({
        relPath,
        absPath,
        name: path.basename(absPath),
        uuid,
        parentUuid: (parentUuidRaw === '-' || parentUuidRaw === '--') ? null : parentUuidRaw,
        gen: parseInt(genStr, 10),
      });
    }

    return subvols.sort((a, b) => a.gen - b.gen);
  }

  /**
   * Get the paths of the subvolumes already received on the remote (as `btrfs subvolume list`
   * prints them: relative to the remote file system's top level).
   */
  private async listRemoteSubvolPaths(
    target: ReplicationTarget,
    sshArgs: string[],
    remotePath: string
  ): Promise<string[]> {
    try {
      if (!/^[a-zA-Z0-9/_. -]+$/.test(remotePath)) return [];
      const out = await this.sshExec(
        target, sshArgs,
        `btrfs subvolume list "${remotePath}" 2>/dev/null | awk '{print $NF}' || true`,
        30000
      );
      return out.trim().split('\n').map((l) => l.trim().replace(/^\/+/, '')).filter(Boolean);
    } catch {
      return [];
    }
  }

  /**
   * Stream btrfs send output to remote via SSH btrfs receive.
   * parentAbsPath: if set, uses incremental send (-p <parent>).
   */
  private btrfsSendSubvol(
    target: ReplicationTarget,
    sshArgs: string[],
    srcAbsPath: string,
    remoteReceiveDir: string,
    parentAbsPath: string | null,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const sendArgs = ['send'];
      if (parentAbsPath) sendArgs.push('-p', parentAbsPath);
      sendArgs.push(srcAbsPath);

      const sshReceiveArgs = [
        ...sshArgs,
        `${target.ssh_user}@${target.host}`,
        `btrfs receive "${remoteReceiveDir}"`,
      ];

      const sendProc = spawn('btrfs', sendArgs);
      const sshProc  = spawn('ssh', sshReceiveArgs);

      sendProc.stdout.pipe(sshProc.stdin);

      let sendErr = '';
      let sshErr  = '';
      sendProc.stderr.on('data', (d: Buffer) => { sendErr = appendCapped(sendErr, d); });
      sshProc.stderr.on('data',  (d: Buffer) => { sshErr  = appendCapped(sshErr, d); });

      let sendDone = false;
      let sshDone  = false;
      let failed   = false;

      const checkDone = () => { if (sendDone && sshDone && !failed) resolve(); };

      sendProc.on('close', (code) => {
        sendDone = true;
        if (code !== 0 && !failed) {
          failed = true;
          try { sshProc.kill(); } catch {}
          reject(new Error(`btrfs send exited ${code}: ${sendErr.slice(0, 400)}`));
        } else {
          checkDone();
        }
      });

      sshProc.on('close', (code) => {
        sshDone = true;
        if (code !== 0 && !failed) {
          failed = true;
          try { sendProc.kill(); } catch {}
          reject(new Error(`btrfs receive exited ${code}: ${sshErr.slice(0, 400)}`));
        } else {
          checkDone();
        }
      });

      sendProc.on('error', (err) => { if (!failed) { failed = true; reject(err); } });
      sshProc.on('error',  (err) => { if (!failed) { failed = true; reject(err); } });
    });
  }

  /**
   * Replicate a btrfs backup path using send/receive.
   *
   * srcPath:       absolute local path (e.g. /home/administrator/urbackup-storage)
   * remoteDestPath: absolute path on target that mirrors srcPath
   *                 (e.g. /opt/urbackup-replica/home/administrator/urbackup-storage)
   *
   * The client folders (e.g. .../Home/) are plain directories — NOT subvolumes.
   * The backup directories inside them (e.g. .../Home/260310-0800) ARE subvolumes.
   * We enumerate subvolumes, skip already-received ones, and send new ones
   * with incremental parent chaining where available.
   */
  private async replicateBtrfsPath(
    runId: string,
    target: ReplicationTarget,
    sshArgs: string[],
    srcPath: string,
    remoteDestPath: string,
  ): Promise<void> {
    const srcNorm    = srcPath.replace(/\/$/, '');
    const remoteNorm = remoteDestPath.replace(/\/$/, '');

    // Find btrfs mount point containing this path
    const mountPoint = await this.getBtrfsMountPoint(srcNorm);
    await this.appendLog(runId, `btrfs: mount point is ${mountPoint}`);

    // List all subvolumes under srcPath, sorted by generation (send parents first)
    const subvols = await this.listLocalSubvols(mountPoint, srcNorm);
    await this.appendLog(runId, `btrfs: found ${subvols.length} subvolumes under ${srcNorm}`);

    if (subvols.length === 0) {
      await this.appendLog(runId, 'btrfs: no subvolumes found — falling back to rsync for this path');
      // Fall back to rsync if no subvolumes found (maybe not btrfs after all)
      const bwlimit = target.bandwidth_limit_mbps || 0;
      const remotePath = `${target.ssh_user}@${target.host}:${remoteNorm}/`;
      await this.rsyncPath(runId, target, sshArgs, `${srcNorm}/`, remotePath, [], bwlimit, false);
      return;
    }

    // Build uuid → subvol map for parent lookup
    const uuidToSubvol = new Map<string, BtrfsSubvol>();
    for (const sv of subvols) uuidToSubvol.set(sv.uuid, sv);

    // Ensure base remote dest dir exists
    await this.sshExec(target, sshArgs, `mkdir -p "${remoteNorm}"`, 10000);

    // Subvolumes are identified by their path below srcPath ("Home/260310-0800"), not their
    // name alone: every client's backups are named by time, so two clients backed up in the
    // same minute have subvolumes with the same name.
    const relToSrc = (sv: BtrfsSubvol) => sv.absPath.slice(srcNorm.length + 1);
    const remotePaths = await this.listRemoteSubvolPaths(target, sshArgs, remoteNorm);
    const onRemote = (rel: string) => remotePaths.some((p) => p === rel || p.endsWith(`/${rel}`));
    await this.appendLog(runId, `btrfs: remote already has ${remotePaths.length} subvolumes`);

    // Track what's available on remote (existing + newly sent this run)
    const available = new Set<string>(subvols.map(relToSrc).filter(onRemote));
    let sentCount = 0;
    let skipCount = 0;

    for (const sv of subvols) {
      const svRelToSrc = relToSrc(sv); // e.g. "Home/260310-0800"
      if (available.has(svRelToSrc)) {
        skipCount++;
        continue;
      }

      // Determine receive directory on remote (parent dir of where the subvol will land)
      const remoteReceiveDir = path.dirname(`${remoteNorm}/${svRelToSrc}`); // e.g. ".../Home"

      // Ensure receive dir exists
      await this.sshExec(target, sshArgs, `mkdir -p "${remoteReceiveDir}"`, 10000);

      // Find parent for incremental send: look up parentUuid in local map,
      // then check if that parent's name has already been sent/available on remote
      let parentAbsPath: string | null = null;
      if (sv.parentUuid) {
        const parentSv = uuidToSubvol.get(sv.parentUuid);
        if (parentSv && available.has(relToSrc(parentSv))) {
          parentAbsPath = parentSv.absPath;
        }
      }

      const sendMode = parentAbsPath ? 'incremental' : 'full';
      await this.updateStep(runId, `btrfs send (${sendMode}): ${svRelToSrc}`);

      try {
        await this.btrfsSendSubvol(target, sshArgs, sv.absPath, remoteReceiveDir, parentAbsPath);
        available.add(svRelToSrc);
        sentCount++;
        await this.appendLog(runId, `  ✓ ${svRelToSrc} (${sendMode})`);
      } catch (err: any) {
        await this.appendLog(runId, `  ✗ ${svRelToSrc}: ${err.message}`);
        // Non-fatal: continue with other subvolumes
      }
    }

    const failedCount = subvols.length - sentCount - skipCount;
    await this.appendLog(
      runId,
      `btrfs: done — ${sentCount} sent, ${skipCount} already present, ${failedCount} failed`
    );
    // The others were still sent, but backups missing on the standby must fail the run.
    if (failedCount > 0) {
      throw new Error(
        `btrfs send/receive failed for ${failedCount} of ${subvols.length - skipCount} new subvolumes under ${srcNorm}`
      );
    }
  }

  // ── SSH / rsync helpers ──────────────────────────────────────────────────

  private buildSshArgs(target: ReplicationTarget, keyFile: string | null, knownHostsFile: string | null): string[] {
    return buildSshArgs(target, keyFile, knownHostsFile);
  }

  private sshExec(target: ReplicationTarget, sshArgs: string[], cmd: string, timeout: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const args = [...sshArgs, `${target.ssh_user}@${target.host}`, cmd];
      execFile('ssh', args, { timeout }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`SSH exec failed: ${error.message}\n${stderr}`));
        } else {
          resolve(stdout);
        }
      });
    });
  }

  /**
   * Copy one file to the standby. rsync over ssh, not scp: the standby already needs rsync, and
   * current scp speaks SFTP, which standbys without an sftp subsystem refuse. (scp also takes the
   * port as -P, so the shared ssh options, which use -p, sent it as a file name.)
   */
  private copyFileToRemote(target: ReplicationTarget, sshArgs: string[], localPath: string, remotePath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const args = ['-t', '-e', `ssh ${sshArgs.join(' ')}`, localPath, `${target.ssh_user}@${target.host}:${remotePath}`];
      execFile('rsync', args, { timeout: 120000 }, (error, _stdout, stderr) => {
        if (error) {
          reject(new Error(`copy failed: ${error.message.split('\n')[0]}${stderr ? `: ${stderr.trim()}` : ''}`));
        } else {
          resolve();
        }
      });
    });
  }

  private rsyncPath(
    runId: string,
    target: ReplicationTarget,
    sshArgs: string[],
    src: string,
    dst: string,
    extraExcludes: string[],
    bwlimit: number,
    checksum: boolean
  ): Promise<number> {
    // rsync creates only the last directory of the destination; a fresh standby has none of
    // target_root_path/<source path>, so create it first.
    const remotePrefix = `${target.ssh_user}@${target.host}:`;
    const mkdir = dst.startsWith(remotePrefix)
      ? this.sshExec(target, sshArgs, `mkdir -p ${shQuote(dst.slice(remotePrefix.length))}`, 10000)
      : Promise.resolve('');
    return mkdir.then(() => new Promise((resolve, reject) => {
      const rsyncArgs = ['-aHAX', '--numeric-ids', '--delete', '--partial', '--info=progress2', '--stats'];
      if (checksum) rsyncArgs.push('-c');
      if (bwlimit > 0) rsyncArgs.push(`--bwlimit=${bwlimit * 1024}`); // KB/s
      rsyncArgs.push('-e', `ssh ${sshArgs.join(' ')}`);
      rsyncArgs.push(...extraExcludes);
      rsyncArgs.push(src, dst);

      const proc = spawn('rsync', rsyncArgs);
      const output = new RsyncOutput();
      let stderr = '';
      let lastWrite = 0;
      let pendingPct: number | null = null;
      let writing = false;
      const writeProgress = (force: boolean) => {
        if (pendingPct === null || writing) return;
        const now = Date.now();
        if (!force && now - lastWrite < PROGRESS_WRITE_INTERVAL_MS) return;
        const pct = pendingPct;
        pendingPct = null;
        lastWrite = now;
        writing = true; // never more than one progress UPDATE in flight
        query(
          'UPDATE replication_runs SET progress = ?, bytes_sent = ? WHERE id = ?',
          [pct, output.progressBytes, runId]
        ).catch(() => {}).finally(() => { writing = false; });
      };

      proc.stdout.setEncoding('utf8'); // multi-byte characters split across chunks stay intact
      proc.stdout.on('data', (text: string) => {
        if (output.push(text)) {
          pendingPct = output.percent;
          writeProgress(false);
        }
      });

      proc.stderr.on('data', (data: Buffer) => {
        stderr = appendCapped(stderr, data);
      });

      proc.on('close', (code) => {
        output.end();
        writeProgress(true); // last reported figure
        if (code === 0 || code === 24) { // 24 = partial transfer (ok for our purposes)
          resolve(output.bytesSent);
        } else {
          reject(new Error(`rsync exited with code ${code}: ${stderr.slice(0, 500)}`));
        }
      });

      proc.on('error', reject);
    }));
  }

  private async emitEvent(
    targetId: string | null,
    type: string,
    severity: string,
    message: string
  ): Promise<void> {
    try {
      const id = randomUUID();
      await query(
        'INSERT INTO replication_events (id, target_id, type, severity, message) VALUES (?, ?, ?, ?, ?)',
        [id, targetId, type, severity, message]
      );
    } catch {
      // Non-fatal
    }
  }
}

export const replicationEngine = new ReplicationEngine();
