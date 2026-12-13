import { logger } from '../utils/logger.js';
import { UrBackupDbService } from './urbackupDb.js';
import { openUrBackupSettingsDbReadWrite } from '../config/urbackupDb.js';
import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';

// For write operations, we still need to communicate with the UrBackup server
// Since we're running on the same server, we can use localhost
const URBACKUP_API_URL = process.env.URBACKUP_API_URL || 'http://localhost:55414/x';
const URBACKUP_USERNAME = process.env.URBACKUP_USERNAME || 'admin';
const URBACKUP_PASSWORD = process.env.URBACKUP_PASSWORD || '';

// UrBackup stores e-mail settings under its own action (sa=mail / sa=mail_save)
// with different field names than St0r's UI uses. Saving them via general_save
// silently drops them (issue #13), so they must be routed to mail_save and
// translated. Map: St0r UI field name -> UrBackup mail-settings field name.
const MAIL_FIELD_TO_URBACKUP: Record<string, string> = {
  mail_server: 'mail_servername',
  mail_serverport: 'mail_serverport',
  mail_username: 'mail_username',
  mail_password: 'mail_password',
  mail_from: 'mail_from',
  mail_admin: 'mail_admin_addrs',
  mail_ssl: 'mail_ssl_only',
};
const URBACKUP_TO_MAIL_FIELD: Record<string, string> = Object.fromEntries(
  Object.entries(MAIL_FIELD_TO_URBACKUP).map(([stor, ub]) => [ub, stor])
);

/**
 * UrBackup session and live-status cache, shared by every UrBackupService.
 *
 * The service is instantiated in about twenty places (controllers, background
 * monitors, some per call). With per-instance state each instance logged in
 * on its own — the replication trigger made a fresh instance, and so a fresh
 * UrBackup login, every 30 seconds — and kept its own status cache. One
 * process talks to one UrBackup server as one account, so the session and the
 * status snapshot are process-wide. Concurrent callers share one login and one
 * status fetch instead of each starting their own.
 */
const shared: {
  sessionId: string;
  sessionExpiry: number;
  loginInFlight: Promise<string> | null;
  statusCache: { data: any[]; ts: number } | null;
  statusInFlight: Promise<any[]> | null;
} = { sessionId: '', sessionExpiry: 0, loginInFlight: null, statusCache: null, statusInFlight: null };

/** Forget the shared session and status cache. Exported for tests. */
export function resetUrBackupSessionCache(): void {
  shared.sessionId = '';
  shared.sessionExpiry = 0;
  shared.loginInFlight = null;
  shared.statusCache = null;
  shared.statusInFlight = null;
}

// Serialising whole API payloads for debug lines costs a JSON.stringify of every
// status response even when debug logging is off; only do it when it is on.
const debugOn = (): boolean => (logger as { isDebugEnabled?: () => boolean }).isDebugEnabled?.() === true;

export class UrBackupService {
  private dbService: UrBackupDbService;
  private readonly STATUS_TTL = 15_000; // 15 seconds

  constructor() {
    this.dbService = new UrBackupDbService();
  }

  private get sessionId(): string { return shared.sessionId; }
  private set sessionId(v: string) { shared.sessionId = v; }
  private get sessionExpiry(): number { return shared.sessionExpiry; }
  private set sessionExpiry(v: number) { shared.sessionExpiry = v; }
  private get statusCache(): { data: any[]; ts: number } | null { return shared.statusCache; }
  private set statusCache(v: { data: any[]; ts: number } | null) { shared.statusCache = v; }

  /**
   * Drop the cached session after UrBackup rejected it — unless another caller
   * has already replaced it with a fresh one, which must not be thrown away.
   */
  private invalidateSession(rejected: string): void {
    if (shared.sessionId === rejected) {
      shared.sessionId = '';
      shared.sessionExpiry = 0;
    }
  }

  /**
   * Get authenticated session from UrBackup API. Concurrent callers without a
   * valid cached session wait for the same login.
   */
  private async login(): Promise<string> {
    // Check if we have a cached valid session
    if (this.sessionId && this.sessionExpiry && Date.now() < this.sessionExpiry) {
      logger.debug('[UrBackup API] Using cached session');
      return this.sessionId;
    }
    if (shared.loginInFlight) return shared.loginInFlight;
    const flight = this.doLogin();
    shared.loginInFlight = flight;
    try {
      return await flight;
    } finally {
      if (shared.loginInFlight === flight) shared.loginInFlight = null;
    }
  }

  private async doLogin(): Promise<string> {
    try {
      const crypto = await import('crypto');

      logger.debug(`[UrBackup API] Step 1: Getting salt from UrBackup server`);

      // Step 1: Get salt and session (with retry for error 3)
      let saltData: any = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        const saltResponse = await fetch(`${URBACKUP_API_URL}?a=salt`, {
          method: 'POST',
          headers: {
            'User-Agent': 'st0r',
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: `username=${URBACKUP_USERNAME}`
        });

        const saltText = await saltResponse.text();
        const parsedData = JSON.parse(saltText);

        if (parsedData.error === 3) {
          logger.warn(`[UrBackup API] Got error 3 from salt endpoint (attempt ${attempt}/3), retrying...`);
          if (attempt < 3) {
            await new Promise(resolve => setTimeout(resolve, 500)); // Wait 500ms before retry
            continue;
          }
        }

        if (parsedData.ses && parsedData.salt) {
          saltData = parsedData;
          break;
        }

        // No-password mode: UrBackup returns ses but no salt
        if (parsedData.ses && !parsedData.salt && parsedData.error === 0) {
          saltData = { ...parsedData, noPassword: true };
          break;
        }
      }

      if (!saltData || !saltData.ses) {
        logger.error(`[UrBackup API] Failed to get valid salt after 3 attempts`);
        throw new Error('Failed to get salt/session from UrBackup server');
      }

      logger.debug(`[UrBackup API] Salt response received (${saltData.noPassword ? 'no-password mode' : 'password mode'})`);

      // No-password mode: salt endpoint returned ses but no salt.
      // Use simple GET login with the configured password (may be empty).
      if (saltData.noPassword) {
        logger.debug(`[UrBackup API] No-password mode — using simple GET login`);
        const loginUrl = `${URBACKUP_API_URL}?a=login&username=${encodeURIComponent(URBACKUP_USERNAME)}&password=${encodeURIComponent(URBACKUP_PASSWORD)}`;
        const loginResponse = await fetch(loginUrl);
        const loginData: any = JSON.parse(await loginResponse.text());
        logger.debug(`[UrBackup API] Simple login ${loginData.success ? 'succeeded' : `failed (error ${loginData.error})`}`);
        if (!loginData.success) {
          // Salt endpoint reported no-password mode, but login was still rejected.
          // Most commonly this means the account actually has a password set —
          // configure URBACKUP_PASSWORD in the backend .env.
          throw new Error(
            `UrBackup rejected the no-password login for the account in URBACKUP_USERNAME (error ${loginData.error}). ` +
            'If this account has a password, set URBACKUP_PASSWORD in the backend .env and restart St0r.'
          );
        }
        this.sessionId = loginData.session || saltData.ses;
        this.sessionExpiry = Date.now() + (10 * 60 * 1000);
        logger.info('[UrBackup API] Authenticated (no-password mode)');
        return this.sessionId;
      }

      // Password mode was detected (salt present) but St0r has no password configured.
      // Fail early with an actionable message instead of computing a hash of the empty
      // string and getting a confusing "wrong password" rejection from UrBackup.
      if (!URBACKUP_PASSWORD) {
        throw new Error(
          'UrBackup requires a password for this account, but URBACKUP_PASSWORD is not set in St0r\'s backend .env. ' +
          'Set URBACKUP_USERNAME and URBACKUP_PASSWORD to a valid UrBackup admin account, then restart the St0r service.'
        );
      }

      // Step 2: Hash password using session-based auth (calcPwHash method)
      // This matches the frontend TypeScript code exactly
      let finalPassword: string;
      if (saltData.pbkdf2_rounds) {
        // Use PBKDF2 for newer UrBackup versions
        logger.info(`[UrBackup API] Using session-based auth with PBKDF2 (${saltData.pbkdf2_rounds} rounds)`);

        // Step 2a: MD5(salt + password) as binary
        const md5Binary = crypto.createHash('md5')
          .update(saltData.salt + URBACKUP_PASSWORD)
          .digest();  // Keep as binary Buffer

        // Step 2b: PBKDF2(md5_binary, salt, rounds) to get password_md5
        const pbkdf2Hash = crypto.pbkdf2Sync(
          md5Binary,
          saltData.salt,
          saltData.pbkdf2_rounds,
          32,
          'sha256'
        ).toString('hex').toLowerCase();

        // Step 2c: MD5(rnd + password_md5) - This is the key step!
        finalPassword = crypto.createHash('md5')
          .update(saltData.rnd + pbkdf2Hash)
          .digest('hex').toLowerCase();
      } else {
        // Use MD5 for older UrBackup versions (no PBKDF2)
        logger.info(`[UrBackup API] Using session-based auth with MD5 only`);
        const md5Hash = crypto.createHash('md5')
          .update(saltData.salt + URBACKUP_PASSWORD)
          .digest('hex').toLowerCase();

        // MD5(rnd + md5_hash)
        finalPassword = crypto.createHash('md5')
          .update(saltData.rnd + md5Hash)
          .digest('hex').toLowerCase();
      }

      logger.debug(`[UrBackup API] Step 3: Logging in with session-based auth`);

      // Step 3: Login with hashed password (NO plainpw flag for session-based auth)
      const loginResponse = await fetch(`${URBACKUP_API_URL}?a=login`, {
        method: 'POST',
        headers: {
          'User-Agent': 'st0r',
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: `username=${URBACKUP_USERNAME}&password=${finalPassword}&ses=${saltData.ses}`
      });

      const loginText = await loginResponse.text();

      const loginData: any = JSON.parse(loginText);

      // A successful session-based login returns either success:true or a fresh
      // authenticated `session`. UrBackup rejects bad credentials with error 2
      // (wrong password) / error 1 (unknown user) and, on some versions, an empty
      // object with neither field set. Treat anything that is not a positive
      // success as a failure — otherwise we would cache the *unauthenticated* salt
      // session and every later start_backup call would silently fail with error 1.
      const loginOk = loginData.success === true || !!loginData.session;
      if (!loginOk) {
        const code = loginData.error;
        const reason = code === 2 ? 'wrong password'
          : code === 1 ? 'unknown username'
          : code !== undefined ? `error ${code}`
          : 'credentials rejected';
        logger.error(`[UrBackup API] Login failed (${reason}) for the account in URBACKUP_USERNAME`);
        throw new Error(
          `UrBackup rejected the St0r login for the account in URBACKUP_USERNAME (${reason}). ` +
          'Check URBACKUP_USERNAME / URBACKUP_PASSWORD in the backend .env match a valid UrBackup admin account.'
        );
      }

      // Use the session from salt API response (already stored in saltData.ses)
      this.sessionId = loginData.session || saltData.ses;
      this.sessionExpiry = Date.now() + (30 * 60 * 1000); // 30 minute expiry

      logger.info('[UrBackup API] Authenticated');
      return this.sessionId;
    } catch (error: any) {
      logger.error('[UrBackup API] Failed to login to UrBackup server:', error);
      // Preserve the underlying reason (wrong password, missing password, network,
      // etc.) so the UI shows something actionable instead of a generic message.
      const detail = error?.message ? `: ${error.message}` : '';
      throw new Error(`Failed to login to UrBackup server${detail}`, { cause: error });
    }
  }

  /**
   * Parse UrBackup log for current file transfer progress
   * Returns the latest file being transferred with progress details
   */
  private parseCurrentTransferProgress(_clientId: number): any | null {
    try {
      // Read last 200 lines from urbackup log and find the latest progress line in JS
      const tailOutput = execFileSync('tail', ['-200', '/var/log/urbackup.log'], {
        encoding: 'utf-8',
        timeout: 5000,
      });
      const progressLines = tailOutput.split('\n').filter(l => l.includes('% finished'));
      const logOutput = (progressLines[progressLines.length - 1] ?? '').trim();

      if (!logOutput) {
        return null;
      }

      // Parse log line like:
      // 2025-11-17 19:27:49: Loading "C/Users/User/Desktop/Camera01/LRV_20250531_121453_01_100.lrv". 49% finished 945.481 MB/1.86345 GB at 132.21 MBit/s
      const match = logOutput.match(/Loading "(.+)"\.\s+(\d+)% finished\s+([\d.]+)\s+(\w+)\/([\d.]+)\s+(\w+)\s+at\s+([\d.]+)\s+(\w+)\/s/);

      if (!match) {
        return null;
      }

      const [, filename, percent, doneValue, doneUnit, totalValue, totalUnit, speedValue, speedUnit] = match;

      // Convert to bytes
      const unitMultiplier: Record<string, number> = {
        'B': 1,
        'KB': 1024,
        'MB': 1024 * 1024,
        'GB': 1024 * 1024 * 1024,
        'TB': 1024 * 1024 * 1024 * 1024
      };

      const doneBytes = parseFloat(doneValue) * (unitMultiplier[doneUnit] || 1);
      const totalBytes = parseFloat(totalValue) * (unitMultiplier[totalUnit] || 1);
      const speedBytesPerSec = parseFloat(speedValue) * (unitMultiplier[speedUnit.replace('it', '')] || 1) / 8; // Convert bits to bytes

      // Calculate ETA in seconds
      const remainingBytes = totalBytes - doneBytes;
      const etaSeconds = speedBytesPerSec > 0 ? Math.round(remainingBytes / speedBytesPerSec) : 0;

      return {
        currentFile: filename.split('/').pop() || filename,
        currentFileProgress: parseInt(percent),
        done_bytes: Math.round(doneBytes),
        total_bytes: Math.round(totalBytes),
        speed_bpms: Math.round(speedBytesPerSec * 1000), // Convert to bytes per millisecond
        eta_ms: etaSeconds * 1000, // Convert to milliseconds
        pcdone: parseInt(percent)
      };
    } catch (error) {
      logger.debug('[parseCurrentTransferProgress] Could not parse log:', error);
      return null;
    }
  }

  /**
   * Make an authenticated API call to UrBackup
   */
  private async apiCall(action: string, params: Record<string, any> = {}): Promise<any> {
    if (debugOn()) logger.debug(`[UrBackup API] ==> apiCall: action='${action}', params=`, JSON.stringify(params));

    // Actions that REQUIRE a session - always get session first
    const requiresSession = ['start_backup', 'stop_backup', 'start_incr_file_backup', 'start_full_file_backup',
                             'start_incr_image_backup', 'start_full_image_backup', 'progress', 'status'];

    let queryParams: URLSearchParams;

    let sessionForUrl = '';

    if (requiresSession.includes(action)) {
      // Get session first for actions that require it
      logger.debug(`[UrBackup API] Action '${action}' requires session - getting session first`);
      const session = await this.login();
      sessionForUrl = session;
      queryParams = new URLSearchParams({
        ...params,
        a: action,
        ses: session
      });
    } else {
      // Try without session first for other actions
      queryParams = new URLSearchParams({
        ...params,
        a: action
      });
    }

    try {
      const url = sessionForUrl
        ? `${URBACKUP_API_URL}?a=${action}&ses=${sessionForUrl}`
        : `${URBACKUP_API_URL}?a=${action}`;
      const body = queryParams.toString();

      logger.debug(`[UrBackup API] POST ${url}`);
      logger.debug(`[UrBackup API] Body: ${body}`);

      // UrBackup API requires POST requests, not GET!
      let response = await fetch(url, {
        method: 'POST',
        headers: {
          'User-Agent': 'st0r',
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: body
      });

      logger.debug(`[UrBackup API] Response: ${response.status} ${response.statusText}`);

      // Get response text first to check if it's empty
      const responseText = await response.text();
      logger.debug(`[UrBackup API] Response body: '${responseText}' (${responseText.length} bytes)`);

      let result: any;

      try {
        // Try to parse as JSON
        result = responseText ? JSON.parse(responseText) : {};
        if (debugOn()) logger.debug(`[UrBackup API] Parsed result:`, JSON.stringify(result));
      } catch (parseError) {
        logger.warn(`[UrBackup API] JSON parse error: ${parseError}`);
        // If parsing fails and status is 200, treat as success
        if (response.status === 200 || response.status === 204) {
          logger.info(`[UrBackup API] <== Empty response, treating as success`);
          return { success: true };
        }
        throw new Error(`Invalid JSON response: ${responseText}`, { cause: parseError });
      }

      // If a session-required action returns error:1, our cached session is stale — re-login and retry once
      if (result.error === 1 && requiresSession.includes(action)) {
        logger.warn(`[UrBackup API] Session expired for '${action}', clearing cache and re-authenticating`);
        this.invalidateSession(sessionForUrl);
        const freshSession = await this.login();
        const retryParams = new URLSearchParams({ ...params, a: action, ses: freshSession });
        const retryUrl = `${URBACKUP_API_URL}?a=${action}&ses=${freshSession}`;
        const retryResp = await fetch(retryUrl, {
          method: 'POST',
          headers: { 'User-Agent': 'st0r', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: retryParams.toString()
        });
        const retryText = await retryResp.text();
        result = retryText ? JSON.parse(retryText) : {};
        if (debugOn()) logger.debug(`[UrBackup API] Re-auth retry result:`, JSON.stringify(result));
      }

      // If we get an error AND we didn't already use a session, try with session
      if (result.error && !requiresSession.includes(action)) {
        logger.warn(`[UrBackup API] Got error response, trying with session...`);
        try{
          const session = await this.login();
          logger.debug('[UrBackup API] Retrying with a session');

          queryParams = new URLSearchParams({
            ...params,
            a: action,
            ses: session
          });

          const retryUrl = `${URBACKUP_API_URL}?a=${action}&ses=${session}`;
          const retryBody = queryParams.toString();

          logger.debug(`[UrBackup API] Retry POST ${retryUrl}`);
          logger.debug(`[UrBackup API] Retry Body: ${retryBody}`);

          response = await fetch(retryUrl, {
            method: 'POST',
            headers: {
              'User-Agent': 'st0r',
              'Content-Type': 'application/x-www-form-urlencoded'
            },
            body: retryBody
          });

          logger.debug(`[UrBackup API] Retry Response: ${response.status} ${response.statusText}`);

          const authResponseText = await response.text();
          logger.debug(`[UrBackup API] Retry Response body: '${authResponseText}' (${authResponseText.length} bytes)`);

          try {
            result = authResponseText ? JSON.parse(authResponseText) : {};
            if (debugOn()) logger.debug(`[UrBackup API] Retry Parsed result:`, JSON.stringify(result));
          } catch (parseError) {
            logger.warn(`[UrBackup API] Retry JSON parse error: ${parseError}`);
            if (response.status === 200 || response.status === 204) {
              logger.info(`[UrBackup API] <== Retry empty response, treating as success`);
              return { success: true };
            }
            throw new Error(`Invalid JSON response: ${authResponseText}`, { cause: parseError });
          }
        } catch (authError) {
          logger.warn('[UrBackup API] Authentication failed, using unauthenticated request:', authError);
        }
      }

      // Check for API errors
      if (result.error) {
        logger.error(`[UrBackup API] API returned error: ${result.error}`);
        throw new Error(`UrBackup API error: ${result.error}`);
      }

      // If result is empty and HTTP status was OK, treat as success
      if (Object.keys(result).length === 0 && response.status === 200) {
        logger.info(`[UrBackup API] <== Empty result object, treating as success`);
        return { success: true };
      }

      if (debugOn()) logger.debug(`[UrBackup API] <== Returning result:`, JSON.stringify(result));
      return result;
    } catch (error) {
      logger.error(`API call failed for action ${action}:`, error);
      throw error;
    }
  }

  // ========== HELPER METHODS ==========

  /**
   * Map UrBackup action integer to readable string
   * Based on urbackupserver/server_status.h action enum
   */
  private getActionString(action: number): string {
    // Matches UrBackup's action enum from urbackupserver JS UI (status + progress API)
    const actionMap: Record<number, string> = {
      0:  'Idle',
      1:  'Incremental file backup',
      2:  'Full file backup',
      3:  'Incremental image backup',
      4:  'Full image backup',
      5:  'Resumed incremental file backup',
      6:  'Resumed full file backup',
      7:  'Resumed incremental image backup',
      8:  'Resumed full image backup',
      9:  'Restoring image',
      10: 'Starting backup',
      11: 'Hashing files',
      12: 'Checking files',
      13: 'Restoring file',
    };
    return actionMap[action] || `Unknown action (${action})`;
  }

  private isImageAction(action: number): boolean {
    // Image backup actions: 3, 4, 7, 8, 9
    return [3, 4, 7, 8, 9].includes(action);
  }

  private isIncrementalAction(action: number): boolean {
    // Incremental actions: 1 (incr_file), 3 (incr_image), 5 (resumed incr_file), 7 (resumed incr_image)
    return [1, 3, 5, 7].includes(action);
  }

  private isRestoreAction(action: number): boolean {
    // 9 = restoring image, 13 = restoring file. Restores were previously
    // indistinguishable from backups in the activity list (issue #17).
    return [9, 13].includes(action);
  }

  // ========== READ OPERATIONS (Using Direct Database Access) ==========

  async testConnection(): Promise<boolean> {
    try {
      await this.dbService.getServerStats();
      return true;
    } catch (error) {
      logger.error('UrBackup database connection test failed:', error);
      return false;
    }
  }

  async getStatus() {
    try {
      const stats = await this.dbService.getServerStats();
      const activities = await this.dbService.getCurrentActivities();

      return {
        ...stats,
        current_activities: activities.length,
        activities: activities
      };
    } catch (error) {
      logger.error('Failed to get status:', error);
      throw error;
    }
  }

  async getClients() {
    // Fetch live status from UrBackup API (used for merging or as fallback)
    const fetchApiClients = async (): Promise<any[]> => {
      const now = Date.now();
      if (this.statusCache && (now - this.statusCache.ts) < this.STATUS_TTL) {
        return this.statusCache.data;
      }
      // Callers arriving while a status fetch is under way share its answer.
      if (shared.statusInFlight) return shared.statusInFlight;
      // The fetch compares itself with shared.statusInFlight; it reads `self.flight`
      // only after its first await, when it is assigned.
      const self: { flight?: Promise<any[]> } = {};
      const flight = self.flight = (async () => {
        const session = await this.login();
        const statusResult = await fetch(`${URBACKUP_API_URL}?a=status&ses=${session}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'st0r' },
          body: `ses=${session}`
        });
        const statusData: any = await statusResult.json();
        const apiClients = statusData?.status || [];
        // A removal that cleared the cache while this fetch ran keeps it cleared.
        if (shared.statusInFlight === self.flight) this.statusCache = { data: apiClients, ts: now };
        return apiClients;
      })();
      shared.statusInFlight = flight;
      try {
        return await flight;
      } finally {
        if (shared.statusInFlight === flight) shared.statusInFlight = null;
      }
    };

    let clients: any[] | null = null;
    let dbError: any = null;

    // Try primary source: SQLite DB
    try {
      clients = await this.dbService.getClients();
    } catch (error) {
      dbError = error;
      logger.warn('Failed to read clients from SQLite DB, will try UrBackup API fallback:', error);
    }

    // Per-client backup-enablement flags (issue #14): a client with file/image
    // backups turned off should not be reported as "Failed". Best-effort —
    // defaults to "not disabled" if the settings DB can't be read.
    const enablement = await this.dbService.getBackupEnablement().catch(() => new Map());
    // Endpoints St0r has disabled (backups paused). Best-effort like the above.
    const disabledMap = await import('./endpointDisabledStore.js')
      .then(m => m.getDisabledEndpoints())
      .catch(() => new Map<number, any>());
    const withEnablement = (c: any, api?: any) => {
      const e = enablement.get(Number(c.id));
      const d = disabledMap.get(Number(c.id));
      // UrBackup's status API resolves group/global inheritance server-side and
      // reports file_disabled/image_disabled directly (the same flags its own web
      // UI shows as "Disabled"). Those are authoritative; the settings-DB heuristic
      // only sees raw per-client rows and misses inherited disables, so use it just
      // as a fallback when the live status isn't available (issue #14).
      const apiFileDisabled = api?.file_disabled === true || api?.file_disabled === 1;
      const apiImageDisabled = api?.image_disabled === true || api?.image_disabled === 1;
      return {
        ...c,
        file_backups_disabled: apiFileDisabled || (e?.file_backups_disabled ?? false),
        image_backups_disabled: apiImageDisabled || (e?.image_backups_disabled ?? false),
        disabled: !!d,
        disabled_reason: d ? d.reason : null,
        disabled_at: d ? d.disabled_at : null,
      };
    };

    // If DB unavailable, fall back to UrBackup API status as sole source
    if (clients === null) {
      try {
        const apiClients = await fetchApiClients();
        logger.info(`DB unavailable — returning ${apiClients.length} clients from UrBackup API status`);
        return apiClients.map((c: any) => {
          let ip = c.ip || c.lastip || null;
          if (ip === '-' || ip === '' || ip === 'null') ip = null;
          return withEnablement({
            id: c.id,
            name: c.name,
            online: c.online === true,
            lastseen: c.lastseen ? c.lastseen * 1000 : null,
            lastbackup: c.lastbackup ? c.lastbackup * 1000 : null,
            lastbackup_image: c.lastbackup_image ? c.lastbackup_image * 1000 : null,
            file_ok: c.file_ok === true || c.file_ok === 1,
            image_ok: c.image_ok === true || c.image_ok === 1,
            status: c.online ? 'online' : 'offline',
            ip,
            os: c.os_simple || null,
            os_version_string: c.os_version_string || null,
            client_version_string: c.client_version_string || null,
            bytes_used_files: c.bytes_used_files || 0,
            bytes_used_images: c.bytes_used_images || 0,
            delete_pending: c.delete_pending === '1' || c.delete_pending === 1 || false,
            no_backup_paths: c.no_backup_paths === true || c.no_backup_paths === 1 || false,
            file_backup_running: false,
            image_backup_running: false,
          }, c);
        });
      } catch (apiErr) {
        logger.error('Both SQLite DB and UrBackup API failed for getClients:', apiErr);
        // Re-throw the original DB error with context
        throw new Error(`Cannot read clients: DB error (${(dbError as any)?.message || dbError}). UrBackup API also unavailable: ${(apiErr as any)?.message || apiErr}`, { cause: apiErr });
      }
    }

    // Merge DB clients with live API status (for online/ip/version fields)
    try {
      const apiClients = await fetchApiClients();
      if (apiClients.length > 0) {
        const apiMap = new Map(apiClients.map((c: any) => [c.id, c]));
        return clients.map(client => {
          const api = apiMap.get(client.id);
          if (!api) return withEnablement(client);
          const c = client as any;
          let ip = api.ip || api.lastip || c.ip || null;
          if (ip === '-' || ip === '' || ip === 'null') ip = null;
          return withEnablement({
            ...client,
            online: api.online === true,
            lastseen: api.lastseen ? api.lastseen * 1000 : client.lastseen,
            status: api.online ? 'online' : 'offline',
            ip,
            os_simple: api.os_simple || c.os_simple,
            os_version_string: api.os_version_string || c.os_version_string,
            client_version_string: api.client_version_string || c.client_version_string || null,
            delete_pending: api.delete_pending === '1' || api.delete_pending === 1 || false,
            no_backup_paths: api.no_backup_paths === true || api.no_backup_paths === 1 || false,
          }, api);
        });
      }
    } catch (apiErr) {
      logger.warn('Could not fetch live status from UrBackup API, using DB values:', apiErr);
    }

    return clients.map(withEnablement);
  }

  async getOnlineClients() {
    try {
      return await this.dbService.getOnlineClients();
    } catch (error) {
      logger.error('Failed to get online clients:', error);
      throw error;
    }
  }

  async getOfflineClients() {
    try {
      return await this.dbService.getOfflineClients();
    } catch (error) {
      logger.error('Failed to get offline clients:', error);
      throw error;
    }
  }

  async getFailedClients() {
    try {
      return await this.dbService.getFailedClients();
    } catch (error) {
      logger.error('Failed to get failed clients:', error);
      throw error;
    }
  }

  async getOkClients() {
    try {
      return await this.dbService.getOkClients();
    } catch (error) {
      logger.error('Failed to get OK clients:', error);
      throw error;
    }
  }

  async getBackupStats(days: number = 7, clientNames?: string[]) {
    return this.dbService.getBackupStats(days, clientNames);
  }

  async getStorageByCustomer() {
    return this.dbService.getStorageByCustomer();
  }

  async getActivities() {
    try {
      // Use getCurrentActivities() which includes API progress merging
      const current = await this.getCurrentActivities();
      const recent = await this.dbService.getRecentActivities(100);

      return {
        current: current,
        last: recent
      };
    } catch (error) {
      logger.error('Failed to get activities:', error);
      throw error;
    }
  }

  async getCurrentActivities() {
    try {
      // Get activities from database (running backups with records)
      const dbActivities: any[] = await this.dbService.getCurrentActivities();
      logger.info(`[getCurrentActivities] Database returned ${dbActivities.length} activities`);

      // Try to get real-time progress from UrBackup API (includes indexing)
      try {
        logger.debug(`[getCurrentActivities] Fetching real-time progress from API`);
        const progressResult = await this.apiCall('progress', {});
        const progressData: any[] = progressResult?.progress || [];

        // If the progress API succeeded with empty list, cross-check against DB.
        // DB records started within the last 2 hours are likely still running (or just stopped).
        // Return them with a "(stopping...)" indicator so the user knows the signal was sent.
        if (progressData && Array.isArray(progressData) && progressData.length === 0) {
          const recentCutoff = Date.now() / 1000 - 7200; // 2 hours
          const recentDb = dbActivities.filter((a: any) => (a.backuptime || 0) > recentCutoff);
          if (recentDb.length > 0) {
            logger.info(`[getCurrentActivities] Progress API empty but DB has ${recentDb.length} recent activities — showing as stopping`);
            return recentDb.map((a: any) => ({ ...a, action: (a.action || 'Backup') + ' (stopping...)', pcdone: 0, process_id: null }));
          }
          logger.info('[getCurrentActivities] Progress API returned empty — no active backups');
          return [];
        }

        if (progressData && Array.isArray(progressData) && progressData.length > 0) {
          logger.info(`[getCurrentActivities] Processing ${progressData.length} progress items`);
          // Progress API is authoritative — build result from progress items only.
          // DB activities without a matching progress item are stale and discarded.
          const mergedActivities: any[] = [];

          for (const progress of progressData) {
            // Skip completed items UrBackup hasn't flushed yet
            if (progress.pcdone === 100 && (progress.speed_bpms === 0 || progress.speed_bpms == null)) continue;

            const actionStr = this.getActionString(progress.action);
            const isImageBackup = this.isImageAction(progress.action);
            const progressType = isImageBackup ? 'image' : 'file';
            const isRestore = this.isRestoreAction(progress.action);

            // Find matching DB activity for metadata enrichment only. Restores are
            // not in the backups tables, so a match here would be an unrelated
            // backup and would stamp the restore with the wrong start time.
            const dbMatch = isRestore ? undefined : dbActivities.find(
              (act: any) => act.clientid === progress.clientid && act.type === progressType
            );

            // pcdone of -1 means UrBackup is preparing/indexing — valid running state
            const pcdone = (typeof progress.pcdone === 'number' && progress.pcdone >= 0) ? progress.pcdone : 0;

            mergedActivities.push({
              id: progress.id != null ? `${progressType}-${progress.id}` : (dbMatch?.id || `progress-${progress.clientid}`),
              clientid: progress.clientid,
              clientName: dbMatch?.clientName || progress.name || progress.client,
              name: dbMatch?.name || progress.name || progress.client,
              client: dbMatch?.client || progress.name || progress.client,
              backuptime: dbMatch?.backuptime || Date.now(),
              incremental: this.isIncrementalAction(progress.action),
              type: progressType,
              restore: isRestore,
              path: progress.path || dbMatch?.path || '',
              action: actionStr,
              pcdone,
              done_bytes: progress.done_bytes || 0,
              total_bytes: progress.total_bytes || 0,
              speed_bpms: progress.speed_bpms || 0,
              paused: progress.paused || false,
              details: progress.details || dbMatch?.details || '',
              eta_ms: progress.eta_ms > 0 ? progress.eta_ms : null,
              process_id: progress.id,
            } as any);
          }

          logger.info(`[getCurrentActivities] Returning ${mergedActivities.length} activities from progress API`);
          return mergedActivities;
        }
      } catch (apiError) {
        // If the progress API fails we cannot reliably determine what is running.
        // DB records with complete=0 may be stale, so return empty to avoid phantom activities.
        logger.warn('[getCurrentActivities] Progress API failed — returning empty to avoid stale records:', apiError);
        return [];
      }

      // Parse log for current file transfer progress and attach to running backups
      // Also filter out stale/invalid activities from database
      const filteredDbActivities = dbActivities.filter(activity => {
        if (activity.pcdone < 0) {
          logger.info(`[getCurrentActivities] Filtering out stale DB activity: ${activity.name} (pcdone: ${activity.pcdone})`);
          return false;
        }
        if (activity.complete === 1) {
          logger.info(`[getCurrentActivities] Filtering out completed DB activity: ${activity.name}`);
          return false;
        }
        return true;
      });

      const enhancedActivities = filteredDbActivities.map(activity => {
        // Only parse log for running backups (complete=0 means backup is running)
        if (activity.complete === 0) {
          const transferProgress = this.parseCurrentTransferProgress(activity.clientid);
          if (transferProgress) {
            logger.info(`[getCurrentActivities] Found current file transfer for client ${activity.clientid}: ${transferProgress.currentFile} at ${transferProgress.currentFileProgress}%`);
            return {
              ...activity,
              currentFile: transferProgress.currentFile,
              currentFileProgress: transferProgress.currentFileProgress,
              speed_bpms: transferProgress.speed_bpms,
              // Note: We intentionally do NOT set done_bytes/total_bytes here because those
              // represent the CURRENT FILE progress, not overall backup progress
              // The frontend will use currentFile and currentFileProgress to show what's being transferred
            };
          }
        }
        return activity;
      });

      return enhancedActivities;
    } catch (error) {
      logger.error('Failed to get current activities:', error);
      throw error;
    }
  }

  async getBackups(clientId: string) {
    try {
      const numericId = parseInt(clientId);
      logger.info(`Getting backups for client ID: ${numericId}`);

      const fileBackups = await this.dbService.getFileBackups(numericId);
      const imageBackups = await this.dbService.getImageBackups(numericId);

      logger.info(`Retrieved ${fileBackups.length} file backups and ${imageBackups.length} image backups for client ${numericId}`);

      return {
        file: fileBackups,
        image: imageBackups
      };
    } catch (error) {
      logger.error('Failed to get backups:', error);
      throw error;
    }
  }

  async getUsage() {
    try {
      const clients = await this.dbService.getClients();

      return clients.map(client => ({
        name: client.name,
        files: client.bytes_used_files,
        images: client.bytes_used_images,
        total: (client.bytes_used_files || 0) + (client.bytes_used_images || 0)
      }));
    } catch (error) {
      logger.error('Failed to get usage:', error);
      throw error;
    }
  }

  // ========== WRITE OPERATIONS (Using Direct API Calls) ==========

  async startFullFileBackup(clientName: string, clientId?: string | number) {
    try {
      logger.info(`Starting full file backup for client: ${clientName} (ID: ${clientId})`);

      const params: any = {};
      if (clientId) {
        const numericId = typeof clientId === 'string' ? parseInt(clientId) : clientId;
        if (!isNaN(numericId) && numericId > 0) {
          params.start_client = numericId;
        }
      }

      const result = await this.apiCall('start_backup', {
        ...params,
        start_type: 'full_file'
      });

      logger.info(`Full file backup started successfully for ${clientName}:`, result);
      return result;
    } catch (error: any) {
      logger.error(`Failed to start full file backup for ${clientName}:`, error.message);
      throw new Error(`Failed to start full file backup: ${error.message}`, { cause: error });
    }
  }

  async startIncrementalFileBackup(clientName: string, clientId?: string | number) {
    try {
      logger.info(`Starting incremental file backup for client: ${clientName} (ID: ${clientId})`);

      const params: any = {};
      if (clientId) {
        const numericId = typeof clientId === 'string' ? parseInt(clientId) : clientId;
        if (!isNaN(numericId) && numericId > 0) {
          params.start_client = numericId;
        }
      }

      const result = await this.apiCall('start_backup', {
        ...params,
        start_type: 'incr_file'
      });

      logger.info(`Incremental file backup started successfully for ${clientName}:`, result);
      return result;
    } catch (error: any) {
      logger.error(`Failed to start incremental file backup for ${clientName}:`, error.message);
      throw new Error(`Failed to start incremental file backup: ${error.message}`, { cause: error });
    }
  }

  async startFullImageBackup(clientName: string, clientId?: string | number) {
    try {
      logger.info(`Starting full image backup for client: ${clientName} (ID: ${clientId})`);

      const params: any = {};
      if (clientId) {
        const numericId = typeof clientId === 'string' ? parseInt(clientId) : clientId;
        params.start_client = numericId;
      }

      const result = await this.apiCall('start_backup', {
        ...params,
        start_type: 'full_image'
      });

      logger.info(`Full image backup started successfully for ${clientName}:`, result);
      return result;
    } catch (error: any) {
      logger.error(`Failed to start full image backup for ${clientName}:`, error.message);
      throw new Error(`Failed to start full image backup: ${error.message}`, { cause: error });
    }
  }

  async startIncrementalImageBackup(clientName: string, clientId?: string | number) {
    try {
      logger.info(`Starting incremental image backup for client: ${clientName} (ID: ${clientId})`);

      const params: any = {};
      if (clientId) {
        const numericId = typeof clientId === 'string' ? parseInt(clientId) : clientId;
        params.start_client = numericId;
      }

      const result = await this.apiCall('start_backup', {
        ...params,
        start_type: 'incr_image'
      });

      logger.info(`Incremental image backup started successfully for ${clientName}:`, result);
      return result;
    } catch (error: any) {
      logger.error(`Failed to start incremental image backup for ${clientName}:`, error.message);
      throw new Error(`Failed to start incremental image backup: ${error.message}`, { cause: error });
    }
  }

  async stopActivity(activityId: string, clientId?: string | number) {
    try {
      // UrBackup stops a backup by sending stop_clientid + stop_id to the progress endpoint
      const params: Record<string, any> = {
        stop_id: activityId,
        with_lastacts: '0',
      };
      if (clientId !== undefined && clientId !== null && clientId !== '') {
        params.stop_clientid = String(clientId);
      }
      return await this.apiCall('progress', params);
    } catch (error) {
      logger.error('Failed to stop activity:', error);
      throw error;
    }
  }

  async clearStaleJobs() {
    try {
      logger.info('[clearStaleJobs] Starting stale job cleanup...');

      // Find DB records stuck with complete=0 and running IS NOT NULL
      const stuckDb = await this.dbService.getStuckBackups();
      logger.info(`[clearStaleJobs] Found ${stuckDb.length} stuck DB records`);

      // Also try to stop anything in the progress API list
      let progressStopped = 0;
      try {
        const progressResult = await this.apiCall('progress', {});
        const progressData: any[] = progressResult?.progress || [];
        for (const job of progressData) {
          try {
            await this.stopActivity(String(job.id));
            progressStopped++;
          } catch { /* ignore */ }
        }
      } catch { /* progress API unavailable */ }
      logger.info(`[clearStaleJobs] Stopped ${progressStopped} jobs from the progress list`);

      // Force-complete all stuck DB records (stop signal may not be received by client)
      const cleared = await this.dbService.forceCompleteStuckBackups();
      logger.info(`[clearStaleJobs] Force-completed ${cleared} stuck DB records`);

      return {
        staleJobsFound: stuckDb.length,
        staleJobsStopped: cleared,
      };
    } catch (error) {
      logger.error('[clearStaleJobs] Failed to clear stale jobs:', error);
      throw error;
    }
  }

  async getServerVersion() {
    try {
      const result = await this.apiCall('status');
      return {
        version: result.server_version || 'unknown',
        protocol_version: result.protocol_version || 'unknown'
      };
    } catch (error) {
      logger.error('Failed to get server version:', error);
      throw error;
    }
  }

  /**
   * Backup logs, newest first. `ll` is UrBackup's minimum log level: without it
   * UrBackup lists only logs that contain errors (ll=2); 1 = warnings or errors,
   * 0 = every log. UrBackup also returns more rows than `num`, in no guaranteed
   * order, so the list is sorted and cut here.
   */
  async getJobLogs(clientId?: number, num = 50, ll: 0 | 1 | 2 = 0) {
    try {
      const session = await this.login();
      const params = new URLSearchParams({ ses: session, num: String(num), ll: String(ll) });
      if (clientId) params.set('clientid', String(clientId));
      const response = await fetch(`${URBACKUP_API_URL}?a=logs&ses=${session}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'st0r' },
        body: params.toString()
      });
      const result: any = await response.json();
      const logs: any[] = Array.isArray(result?.logs) ? [...result.logs] : [];
      logs.sort((a, b) => (Number(b.time) || 0) - (Number(a.time) || 0) || (Number(b.id) || 0) - (Number(a.id) || 0));
      return { logs: logs.slice(0, num), clients: result?.clients || [] };
    } catch (error) {
      logger.error('Failed to get job logs:', error);
      return { logs: [], clients: [] };
    }
  }

  async getJobLog(logId: number) {
    try {
      const session = await this.login();
      const params = new URLSearchParams({ ses: session, logid: String(logId) });
      const response = await fetch(`${URBACKUP_API_URL}?a=logs&ses=${session}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'st0r' },
        body: params.toString()
      });
      const result: any = await response.json();
      const logData = result?.log;
      if (!logData?.data) return { clientname: logData?.clientname || '', entries: [] };
      const entries = logData.data.split('\n').filter(Boolean).map((line: string) => {
        const m = line.match(/^(\d+)-(\d+)-(.*)$/);
        if (!m) return { severity: 0, time: 0, message: line };
        return { severity: parseInt(m[1]), time: parseInt(m[2]), message: m[3] };
      });
      return { clientname: logData.clientname, entries };
    } catch (error) {
      logger.error('Failed to get job log:', error);
      return { clientname: '', entries: [] };
    }
  }

  async getFailedPaths(clientId: number) {
    try {
      // The most recent file backup of this client, whether or not it had errors:
      // ll=0, because UrBackup's default lists only logs with errors and the report
      // would keep showing an old failed backup after any number of clean ones.
      const { logs } = await this.getJobLogs(clientId, 50, 0);
      const fileLog = logs.find((l: any) => Number(l.image) === 0 && !Number(l.restore));
      if (!fileLog) return { paths: [], errors: 0, otherErrors: [] };

      const { entries } = await this.getJobLog(fileLog.id);

      // Parse error entries: "Error getting complete file "SESSION|Path/To/File" from ... Errorcode: ..."
      const dirCounts = new Map<string, number>();
      // Errors not tied to a file (e.g. "Constructing of filelist ... failed"): the
      // backup can have failed with no path to exclude, so the UI must say so.
      const otherErrors: string[] = [];
      let errors = 0;
      for (const entry of entries) {
        if (entry.severity !== 2) continue;
        errors++;
        const m = entry.message.match(/Error getting.*?"[^|]*\|([^"]+)"/);
        if (!m) { otherErrors.push(entry.message); continue; }
        // Convert forward-slash path to Windows backslash and get parent dir
        const parts = m[1].split('/');
        if (parts.length < 2) continue;
        let dir = parts.slice(0, -1).join('\\');
        // UrBackup session paths are relative (no drive letter).
        // exclude_files matches against full absolute paths, so prepend :\
        // which acts as a wildcard for any drive letter (C:\, D:\, etc.)
        if (!/^[A-Za-z]:/.test(dir)) dir = ':' + (dir.startsWith('\\') ? '' : '\\') + dir;
        dirCounts.set(dir, (dirCounts.get(dir) || 0) + 1);
      }

      // Iterative rollup: if >= 3 sibling dirs all have errors, collapse them into their parent.
      // Repeat until no more collapsing is possible. This surfaces "Nextcloud4" instead of
      // hundreds of individual Nextcloud4\subfolder entries.
      const current = new Map<string, number>(dirCounts);
      let changed = true;
      while (changed) {
        changed = false;
        const byParent = new Map<string, string[]>();
        for (const dir of current.keys()) {
          const parts = dir.split('\\');
          if (parts.length < 2) continue;
          const parent = parts.slice(0, -1).join('\\');
          if (!byParent.has(parent)) byParent.set(parent, []);
          byParent.get(parent)!.push(dir);
        }
        for (const [parent, children] of byParent) {
          if (children.length >= 3) {
            const total = children.reduce((sum, c) => sum + (current.get(c) || 0), 0);
            for (const child of children) current.delete(child);
            current.set(parent, (current.get(parent) || 0) + total);
            changed = true;
          }
        }
      }

      const paths = Array.from(current.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([path, count]) => ({ path, count }));

      return { paths, logId: fileLog.id, logTime: fileLog.time, errors, otherErrors: otherErrors.slice(0, 5) };
    } catch (error) {
      logger.error('Failed to get failed paths:', error);
      return { paths: [], errors: 0, otherErrors: [] };
    }
  }

  // Flatten UrBackup's {key: {value: x}} (or bare {key: x}) settings shape.
  private flattenSettings(raw: Record<string, any>): Record<string, any> {
    const flat: Record<string, any> = {};
    for (const [key, val] of Object.entries(raw || {})) {
      if (val && typeof val === 'object' && !Array.isArray(val) && 'value' in (val as any)) {
        flat[key] = (val as any).value;
      } else if (typeof val !== 'object') {
        flat[key] = val;
      }
    }
    return flat;
  }

  async getSettings() {
    try {
      const response = await this.apiCall('settings', { sa: 'general' });
      // UrBackup returns {settings: {key: {value: x}, ...}, ...}
      const flat = this.flattenSettings(response?.settings || {});

      // E-mail settings live under sa=mail with different field names. Fetch
      // them too and translate back to St0r's UI field names (issue #13).
      try {
        const mailResponse = await this.apiCall('settings', { sa: 'mail' });
        const mailFlat = this.flattenSettings(mailResponse?.settings || {});
        for (const [ubKey, storKey] of Object.entries(URBACKUP_TO_MAIL_FIELD)) {
          if (ubKey in mailFlat) flat[storKey] = mailFlat[ubKey];
        }
      } catch (mailErr) {
        logger.warn('Could not fetch mail settings from UrBackup API:', mailErr);
      }

      return flat;
    } catch (error) {
      logger.error('Failed to get settings:', error);
      throw error;
    }
  }

  async setSettings(newSettings: any) {
    try {
      const session = await this.login();

      // Helper: booleans must be '1'/'0' for UrBackup
      const toUrBackupStr = (v: any): string => {
        if (v === true || v === 'true') return '1';
        if (v === false || v === 'false') return '0';
        return String(v);
      };

      const postSave = async (params: URLSearchParams, label: string) => {
        const response = await fetch(`${URBACKUP_API_URL}?a=settings&ses=${session}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'st0r' },
          body: params.toString()
        });
        const result: any = await response.json();
        if (result?.saved_ok !== true) {
          logger.warn(`UrBackup ${label} save returned:`, JSON.stringify(result));
          throw new Error(`${label} save failed: ${JSON.stringify(result)}`);
        }
      };

      // Split the incoming updates into mail settings (saved via sa=mail_save,
      // with translated field names) and everything else (general_save). Saving
      // mail keys via general_save silently drops them — issue #13.
      const mailUpdates = new Map<string, any>();
      const generalUpdates = new Map<string, any>();
      for (const [key, value] of Object.entries(newSettings)) {
        if (value === null || value === undefined) continue;
        // Keys come from the request: none of these is a UrBackup setting, and assigning them would
        // change the objects' prototypes instead of adding a setting.
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        if (key in MAIL_FIELD_TO_URBACKUP) mailUpdates.set(key, value);
        else generalUpdates.set(key, value);
      }

      // --- General settings ---
      if (generalUpdates.size > 0) {
        // Get current settings (already flattened by getSettings())
        // general_save replaces the whole set: the current values, then the updates over them.
        const currentFlat = await this.getSettings();
        const saveParams = new URLSearchParams();
        saveParams.set('sa', 'general_save');
        saveParams.set('ses', session);
        for (const [key, value] of [...Object.entries(currentFlat), ...generalUpdates]) {
          // Mail fields don't belong in general_save (UrBackup ignores them).
          if (key in MAIL_FIELD_TO_URBACKUP) continue;
          if (value !== null && value !== undefined) {
            saveParams.set(key, toUrBackupStr(value));
          }
        }
        await postSave(saveParams, 'general settings');
      }

      // --- Mail settings (sa=mail_save) ---
      if (mailUpdates.size > 0) {
        // mail_save replaces the whole mail config, so start from current values.
        const mailResponse = await this.apiCall('settings', { sa: 'mail' });
        const mailRaw = this.flattenSettings(mailResponse?.settings || {});
        for (const [storKey, value] of mailUpdates) {
          mailRaw[MAIL_FIELD_TO_URBACKUP[storKey]] = value;
        }

        const mailParams = new URLSearchParams();
        mailParams.set('sa', 'mail_save');
        mailParams.set('ses', session);
        for (const [key, value] of Object.entries(mailRaw)) {
          if (value !== null && value !== undefined) {
            mailParams.set(key, toUrBackupStr(value));
          }
        }
        await postSave(mailParams, 'mail settings');
      }

      return { success: true };
    } catch (error) {
      logger.error('Failed to set settings:', error);
      throw error;
    }
  }

  async bulkSetSettings(updates: any) {
    return await this.setSettings(updates);
  }

  async getClientSettings(clientId: string) {
    try {
      // Must use t_clientid (not clientid) to get full {use, value, value_group} format
      const session = await this.login();
      const response = await fetch(`${URBACKUP_API_URL}?a=settings&ses=${session}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'st0r' },
        body: `sa=clientsettings&t_clientid=${encodeURIComponent(clientId)}&ses=${session}`
      });
      const result = await response.json() as any;
      return result;
    } catch (error) {
      logger.error('Failed to get client settings:', error);
      throw error;
    }
  }

  /**
   * `uses` overrides the `.use` bitmask per key (default 2, the endpoint's own
   * value); re-enabling an endpoint uses it to put inherited settings back.
   */
  async setClientSettings(clientId: string, newSettings: any, uses: Record<string, string> = {}) {
    try {
      const session = await this.login();

      // Get current settings using t_clientid (full format with use/value/value_group)
      const currentResponse = await this.getClientSettings(clientId);
      const rawSettings = currentResponse?.settings || {};

      const saveParams = new URLSearchParams();
      saveParams.set('sa', 'clientsettings_save');
      saveParams.set('t_clientid', clientId);
      saveParams.set('ses', session); // UrBackup requires ses in POST body AND URL
      saveParams.set('overwrite', 'true');

      // Helper: booleans must be '1'/'0' for UrBackup (consistent with setGlobalSettings)
      const toUrBackupStr = (v: any): string => {
        if (v === true || v === 'true') return '1';
        if (v === false || v === 'false') return '0';
        return String(v);
      };

      // Preserve current settings as base (use their existing use values)
      for (const [key, val] of Object.entries(rawSettings)) {
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          const v = val as any;
          if ('use' in v && 'value' in v) {
            // 'value' is always the resolved effective value
            if (v.value !== null && v.value !== undefined) {
              saveParams.set(key, toUrBackupStr(v.value));
              saveParams.set(`${key}.use`, String(v.use));
            }
          }
        } else if (typeof val !== 'object' && val !== null && val !== undefined) {
          saveParams.set(key, toUrBackupStr(val));
        }
      }

      // Apply user's changes — use=1 means client-specific override
      for (const [key, value] of Object.entries(newSettings)) {
        if (value !== null && value !== undefined) {
          // client_set_settings is special: its `use` value IS the setting.
          //   use=1 → this client manages its own settings (client-managed)
          //   use=2 → inherit group default (False = server-managed)
          // Sending a value for it has no effect; only the .use matters.
          if (key === 'client_set_settings') {
            const clientManaged = value === true || value === 1 || value === '1' || value === 'true';
            const serverManaged = !clientManaged;
            // UrBackup's clientsettings_save API silently ignores client_set_settings.
            // The only way to set it is a direct write to backup_server_settings.db.
            // UrBackup picks up per-client settings changes from the DB immediately (no restart needed).
            // UrBackup settings table has no UNIQUE constraint — must DELETE then INSERT
            const settingsDb = await openUrBackupSettingsDbReadWrite();
            try {
              const numId = parseInt(clientId);
              await settingsDb.run(
                `DELETE FROM settings WHERE key='client_set_settings' AND clientid=?`, [numId]
              );
              await settingsDb.run(
                `INSERT INTO settings (key, value, clientid, use) VALUES ('client_set_settings', ?, ?, 1)`,
                [serverManaged ? 'false' : 'true', numId]
              );
            } finally {
              await settingsDb.close();
            }
            // Also persist in MariaDB for our own GET endpoint reliability
            const { query: dbQuery } = await import('../config/database.js');
            await dbQuery(
              'INSERT INTO client_managed_mode (client_id, managed) VALUES (?, ?) ON DUPLICATE KEY UPDATE managed = VALUES(managed)',
              [clientId, serverManaged ? 1 : 0]
            );
            // Tray locking mechanism (from UrBackup server_channel.cpp source):
            // The server sends capability bits via "1CHANNEL capa=X" at connection init.
            // allow_overwrite=false → DONT_SHOW_SETTINGS(1), allow_tray_exit=false → DONT_ALLOW_EXIT_TRAY_ICON(2048), etc.
            // CRITICAL: capabilities only apply while the channel is OPEN.
            // With internet_connect_always=0, the channel closes after each backup → tray reverts to unlocked.
            // Solution: internet_connect_always=1 keeps a persistent channel → lock is enforced 24/7.
            const lockVal = serverManaged ? '0' : '1';
            const lockTargets = [
              'allow_overwrite', // → DONT_SHOW_SETTINGS
              'allow_config_paths', // → DONT_ALLOW_CONFIG_PATHS
              'allow_tray_exit', // → DONT_ALLOW_EXIT_TRAY_ICON
              'allow_pause', // → DONT_ALLOW_PAUSE
              'allow_starting_full_file_backups', // → DONT_ALLOW_STARTING_FULL_FILE_BACKUPS
              'allow_starting_incr_file_backups', // → DONT_ALLOW_STARTING_INCR_FILE_BACKUPS
              'allow_starting_full_image_backups', // → DONT_ALLOW_STARTING_FULL_IMAGE_BACKUPS
              'allow_starting_incr_image_backups', // → DONT_ALLOW_STARTING_INCR_IMAGE_BACKUPS
            ];
            // Also force persistent connection so capabilities stay enforced between backups
            saveParams.set('internet_connect_always', serverManaged ? '1' : '0');
            saveParams.set('internet_connect_always.use', '2');
            for (const lt of lockTargets) {
              saveParams.set(lt, lockVal);
              saveParams.set(`${lt}.use`, '2');
            }
            continue;
          }
          saveParams.set(key, toUrBackupStr(value));
          // `use` is a bitmask read by the client (urbackupclient/ClientService.cpp:54-56):
          //   1 = c_use_group (read from .group field), 2 = c_use_value (read from .home / per-client),
          //   4 = c_use_value_client. For a per-client override to actually push to the client,
          //   use=2 (home bit). use=1 told the client to read .group, which is empty for per-client
          //   settings — that's why path saves silently failed before.
          saveParams.set(`${key}.use`, uses[key] ?? '2');
        }
      }

      const response = await fetch(`${URBACKUP_API_URL}?a=settings&ses=${session}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'st0r',
        },
        body: saveParams.toString()
      });

      const result: any = await response.json();
      return { success: result?.saved_ok === true };
    } catch (error) {
      logger.error('Failed to set client settings:', error);
      throw error;
    }
  }

  /** POSTs to UrBackup's settings action (ses is needed in the URL and the body). */
  private async settingsPost(params: Record<string, string>): Promise<any> {
    const session = await this.login();
    const response = await fetch(`${URBACKUP_API_URL}?a=settings&ses=${session}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'st0r' },
      body: new URLSearchParams({ ...params, ses: session }).toString(),
    });
    return response.json();
  }

  /**
   * UrBackup's client groups and which group each client is in. Group 0 is
   * "Default", whose settings are the server-wide defaults. A named group's
   * settings live under clientid = -groupid (serverinterface/settings.cpp).
   */
  async getGroups(): Promise<{ groups: { id: number; name: string }[]; members: { id: number; name: string; group: number; override: boolean }[] }> {
    const result = await this.settingsPost({ sa: 'navitems' });
    const nav = result?.navitems || {};
    const groups = (Array.isArray(nav.groups) ? nav.groups : []).map((g: any) => ({
      id: Number(g.id),
      name: Number(g.id) === 0 ? 'Default' : String(g.name ?? ''),
    }));
    const members = (Array.isArray(nav.clients) ? nav.clients : []).map((c: any) => ({
      id: Number(c.id), name: String(c.name ?? ''), group: Number(c.group) || 0, override: c.override === true,
    }));
    return { groups, members };
  }

  /** Creates a group; its settings start as a copy of the Default group's. */
  async addGroup(name: string): Promise<{ id: number; name: string } | { exists: true }> {
    const result = await this.settingsPost({ sa: 'groupadd', name });
    if (result?.already_exists) return { exists: true };
    if (!result?.add_ok || !result?.added_group) throw new Error(`UrBackup did not create the group: ${JSON.stringify(result)}`);
    return { id: Number(result.added_group.id), name: String(result.added_group.name) };
  }

  /** Deletes a group. Its clients move back to the Default group. */
  async removeGroup(groupId: number): Promise<void> {
    const result = await this.settingsPost({ sa: 'groupremove', id: String(groupId) });
    if (result?.delete_ok !== true) throw new Error(`UrBackup did not delete the group: ${JSON.stringify(result)}`);
  }

  /** Moves a client into a group (0 = Default). Its other settings are untouched. */
  async setClientGroup(clientId: string, groupId: number): Promise<void> {
    const result = await this.settingsPost({ sa: 'clientsettings_save', t_clientid: clientId, memberof: String(groupId) });
    if (result?.saved_ok !== true) throw new Error(`UrBackup did not change the group: ${JSON.stringify(result)}`);
  }

  /**
   * Restore files from a file backup to the endpoint they came from. This is what the
   * Restore button in UrBackup's own web UI sends (a=backups&sa=clientdl): `path` is a
   * directory relative to the backup root and `filter`, if set, limits the restore to
   * one entry in it. UrBackup has no `a=restore` action (it answers 404), always
   * restores to the original location, and needs the endpoint to be online.
   */
  async restoreFromFileBackup(clientId: number, backupId: number, path: string, filter?: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const session = await this.login();
    const params = new URLSearchParams({ sa: 'clientdl', clientid: String(clientId), backupid: String(backupId), path });
    if (filter) params.set('filter', filter);
    params.set('ses', session);
    const response = await fetch(`${URBACKUP_API_URL}?a=backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'st0r' },
      body: params.toString(),
    });
    const text = await response.text();
    let result: any;
    try {
      result = JSON.parse(text);
    } catch {
      return { ok: false, error: `UrBackup answered HTTP ${response.status} without a result` };
    }
    if (result?.ok === true || result?.ok === 'true') return { ok: true };
    if (result?.err) return { ok: false, error: String(result.err) };
    if (result?.error !== undefined) return { ok: false, error: `UrBackup error ${result.error}` };
    return { ok: false, error: 'UrBackup did not start the restore' };
  }

  async browseClientFilesystem(clientId: string, backupId: string, path: string = '/') {
    try {
      const session = await this.login();
      const qs = new URLSearchParams({ a: 'backups', sa: 'files', clientid: clientId, backupid: backupId, path: path || '/', ses: session });
      const response = await fetch(`${URBACKUP_API_URL}?${qs}`, { headers: { 'User-Agent': 'st0r' } });
      const result: any = await response.json();
      if (result.error === 1) throw new Error('Access denied or backup not found');
      return result;
    } catch (error) {
      logger.error('Failed to browse client filesystem:', error);
      throw error;
    }
  }

  async getLatestFileBackupId(clientId: string): Promise<{ backupId: string; backupTime: number } | null> {
    try {
      const session = await this.login();
      // Without backupid, UrBackup returns the list of available backups for this client
      const qs = new URLSearchParams({ a: 'backups', sa: 'files', clientid: clientId, path: '/', ses: session });
      const response = await fetch(`${URBACKUP_API_URL}?${qs}`, { headers: { 'User-Agent': 'st0r' } });
      const result: any = await response.json();
      if (!result.files || result.files.length === 0) return null;
      const latest = result.files.sort((a: any, b: any) => b.backuptime - a.backuptime)[0];
      return { backupId: String(latest.backupid), backupTime: latest.backuptime };
    } catch (error) {
      logger.error('Failed to get latest backup ID:', error);
      return null;
    }
  }

  async browseBackupFiles(clientId: string, backupId: string, path: string = '/') {
    try {
      return await this.apiCall('backups', {
        sa: 'files',
        clientid: clientId,
        backupid: backupId,
        path: path
      });
    } catch (error) {
      logger.error('Failed to browse backup files:', error);
      throw error;
    }
  }

  async addClient(clientName: string) {
    try {
      logger.info(`Adding new client via UrBackup API: ${clientName}`);

      // Use UrBackup's add_client API — it generates the correct internet_authkey
      // and stores it properly in the settings DB
      const session = await this.login();
      const response = await fetch(`${URBACKUP_API_URL}?a=add_client&ses=${session}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'st0r' },
        body: `clientname=${encodeURIComponent(clientName)}&ses=${session}`
      });
      const result: any = await response.json();

      if (!result.ok && !result.added_new_client) {
        throw new Error(result.already_exists ? 'Client already exists' : 'Failed to add client via UrBackup API');
      }

      logger.info(`Client ${String(clientName).replace(/[\r\n]/g, " ")} added with ID ${result.new_clientid}`); // never its auth key
      return {
        success: true,
        clientid: result.new_clientid,
        authkey: result.new_authkey
      };
    } catch (error: any) {
      logger.error(`Failed to add client ${clientName}:`, error.message);
      throw new Error(`Failed to add client: ${error.message}`, { cause: error });
    }
  }

  /**
   * Flag a client for removal the way UrBackup's own web UI does
   * (a=status, remove_client=<id>): sets clients.delete_pending = 1. UrBackup's
   * cleanup then deletes its backups, database rows and folders. Never delete
   * the client row directly: cleanup finds the backups through it, so a
   * missing row leaves the backup files on disk (see services/clientRemoval.ts).
   */
  async markClientForRemoval(clientId: string | number) {
    const id = parseInt(String(clientId), 10);
    if (!Number.isFinite(id) || id <= 0) throw new Error('Invalid client id');
    logger.info(`Flagging client ${id} for removal`);
    await this.apiCall('status', { remove_client: String(id) });
    this.statusCache = null;
    shared.statusInFlight = null;
    return { success: true };
  }

  /** UrBackup's live status for every client, including ones flagged for removal. */
  async getLiveStatus(): Promise<{ id: number; name: string; online: boolean }[]> {
    const result = await this.apiCall('status', {});
    return (result?.status || []).map((c: any) => ({ id: Number(c.id), name: c.name, online: c.online === true }));
  }


  async deleteBackup(backupId: string | number, isImage: boolean) {
    const numericId = typeof backupId === 'string' ? parseInt(backupId) : backupId;
    return this.dbService.deleteBackup(numericId, isImage);
  }

  async getClientAuthkey(clientId: string | number) {
    try {
      logger.info(`Getting authentication key for client ID: ${clientId}`);
      const numericId = typeof clientId === 'string' ? parseInt(clientId) : clientId;
      const authkey = await this.dbService.getClientAuthkey(numericId);
      return authkey;
    } catch (error: any) {
      logger.error(`Failed to get auth key for client ${clientId}:`, error.message);
      throw new Error(`Failed to get client authentication key: ${error.message}`, { cause: error });
    }
  }

  async updateClientName(clientId: string | number, newName: string) {
    try {
      logger.info(`Updating client ${clientId} name to: ${newName}`);
      const numericId = typeof clientId === 'string' ? parseInt(clientId) : clientId;
      await this.setClientSettings(String(numericId), { name: newName });
      return { success: true };
    } catch (error: any) {
      logger.error(`Failed to update client name:`, error.message);
      throw new Error(`Failed to update client name: ${error.message}`, { cause: error });
    }
  }

  async regenerateClientAuthkey(clientId: string | number): Promise<string> {
    try {
      logger.info(`Regenerating authentication key for client ID: ${clientId}`);
      const numericId = typeof clientId === 'string' ? parseInt(clientId) : clientId;

      // A new 64-character hex authentication key from the operating system's CSPRNG.
      // (Math.random is not a cryptographic generator; its output can be predicted.)
      const newAuthkey = randomBytes(32).toString('hex');

      await this.setClientSettings(String(numericId), { internet_authkey: newAuthkey });

      logger.info(`Authentication key regenerated for client ${clientId}`);
      return newAuthkey;
    } catch (error: any) {
      logger.error(`Failed to regenerate auth key for client ${clientId}:`, error.message);
      throw new Error(`Failed to regenerate client authentication key: ${error.message}`, { cause: error });
    }
  }
}
