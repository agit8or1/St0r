/**
 * Read-only collectors for the Security Center (SEC-19). Each reads one source and reports either what it saw or
 * that it could not look, so an outage shows as "unknown" and never as "ok". None of them changes a setting, and
 * none contacts anything outside this installation: UrBackup, St0r's database and local files only.
 */
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { userInfo } from 'node:os';
import { promisify } from 'node:util';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { query } from '../../config/database.js';
import { HELPER } from '../../utils/privileged.js';
import { transportConfig } from '../../utils/transport.js';
import { corsOriginAllowed } from '../../utils/cors.js';
import { auditStoreFailures } from '../../utils/audit.js';
import { latestTransportReport, refreshTransportReport } from '../certificateMonitor.js';
import { databaseBackupService } from '../databaseBackup.js';
import { getAlertRules } from '../alertRules.js';
import { getConfig as autoUpdateConfig, getState as autoUpdateState } from '../urbackupAutoUpdate.js';
import { decrypt } from '../secrets.js';
import { UrBackupService } from '../urbackup.js';
import type {
  AccountFact, AuditFact, CredentialFact, DbBackupFact, EndpointFact, Facts, HostFact, Observed, ReplicationFact,
  SecretFact, SoftwareFact, TransportFact,
} from './types.js';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const URBACKUP_API_URL = () => process.env.URBACKUP_API_URL || 'http://localhost:55414/x';
const TIMEOUT_MS = 20_000;

/** Run a collector with a time limit. The error text is generic: driver messages can name hosts and accounts. */
export async function observe<T>(what: string, read: () => Promise<T>, timeoutMs = TIMEOUT_MS): Promise<Observed<T>> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); });
    return { ok: true, value: await Promise.race([read(), late]) };
  } catch (e) {
    return { ok: false, error: `${what} ${(e as Error).message === 'timeout' ? 'did not answer in time' : 'could not be read'}` };
  } finally {
    clearTimeout(timer);
  }
}

const date = (v: unknown): Date | null => (v === null || v === undefined || v === 0 ? null : new Date(v as string | number | Date));
/** Epoch values stored as seconds or milliseconds. */
const epoch = (v: unknown): Date | null => {
  const n = Number(v);
  return n > 0 ? new Date(n < 1e11 ? n * 1000 : n) : null;
};

/** Rows of a table that some installations do not have yet (created on first use, or by a later migration). */
async function optionalRows(sql: string): Promise<any[]> {
  try {
    return await query<any[]>(sql);
  } catch (e) {
    if ((e as { code?: string }).code === 'ER_NO_SUCH_TABLE') return [];
    throw e;
  }
}

async function accounts(): Promise<AccountFact[]> {
  const rows = await query<any[]>(
    `SELECT u.username, u.is_admin, u.totp_enabled, u.must_change_password, u.last_login, u.created_at,
            (SELECT COUNT(*) FROM customer_users cu WHERE cu.user_id = u.id) AS customers
       FROM app_users u WHERE u.is_active = 1 ORDER BY u.username`);
  return rows.map((r) => ({
    username: r.username, admin: !!r.is_admin, mfa: !!r.totp_enabled, mustChange: !!r.must_change_password,
    lastLogin: date(r.last_login), created: date(r.created_at), customers: Number(r.customers),
  }));
}

const ADMIN_GROUPS = 'root sudo wheel admin docker lxd disk'.split(' ');

/** Addresses listening on a TCP port, from /proc/net/tcp and tcp6. */
export function listeners(table: string, port: number): string[] {
  const wanted = port.toString(16).toUpperCase().padStart(4, '0');
  const out: string[] = [];
  for (const line of table.split('\n').slice(1)) {
    const [, local, , state] = line.trim().split(/\s+/);
    if (state !== '0A' || !local?.endsWith(`:${wanted}`)) continue;
    const hex = local.slice(0, -5);
    // An IPv4 address in the IPv6 table (::ffff:127.0.0.1) counts as that IPv4 address.
    const v4 = hex.length === 8 ? hex : /^0{16}FFFF0000([0-9A-F]{8})$/.exec(hex)?.[1];
    if (v4) out.push(v4.match(/../g)!.reverse().map((b) => parseInt(b, 16)).join('.'));
    else out.push(/^0{32}$/.test(hex) ? '::' : hex === '00000000000000000000000001000000' ? '::1' : 'an IPv6 address');
  }
  return out;
}

const modeOf = (path: string) => stat(path).then((s) => ({ mode: s.mode & 0o7777, uid: s.uid }), () => null);

async function host(): Promise<HostFact> {
  const me = userInfo();
  const gids = new Set(process.getgroups?.() ?? []);
  const groups = (await readFile('/etc/group', 'utf8')).split('\n').map((l) => l.split(':'));
  const [env, helper, first, tcp, tcp6] = await Promise.all([
    modeOf(resolve(root, 'backend/.env')), modeOf(HELPER), modeOf(resolve(root, 'initial-admin-password.txt')),
    readFile('/proc/net/tcp', 'utf8'), readFile('/proc/net/tcp6', 'utf8').catch(() => ''),
  ]);
  const port = Number(new URL(URBACKUP_API_URL()).port) || 80;
  return {
    uid: me.uid, username: me.username,
    adminGroups: groups.filter(([name, , gid]) => ADMIN_GROUPS.includes(name) && gids.has(Number(gid))).map(([name]) => name),
    envMode: env?.mode ?? null, helperOwner: helper?.uid ?? null, helperMode: helper?.mode ?? null,
    firstPasswordFile: first !== null,
    urbackupWebListeners: [...listeners(tcp, port), ...listeners(tcp6, port)],
  };
}

async function transport(): Promise<TransportFact> {
  const cfg = transportConfig(process.env);
  const r = latestTransportReport() ?? await refreshTransportReport();
  return {
    mode: r.mode, httpsRequired: r.httpsRequired, trustedProxies: r.trustedProxies.length, checkedAt: r.checkedAt,
    bindLoopback: ['127.0.0.1', '::1', 'localhost'].includes(cfg.bindHost),
    daysLeft: r.certificate?.daysLeft ?? null, trusted: r.certificate?.trusted ?? null,
    selfSigned: r.certificate?.selfSigned ?? null, nameMatches: r.certificate?.hostnameMatches ?? null,
    issues: r.issues.map(({ level, code }) => ({ level, code })),
  };
}

const parse = (v: unknown): Record<string, unknown> => {
  if (typeof v !== 'string') return (v as Record<string, unknown>) ?? {};
  try { return JSON.parse(v) ?? {}; } catch { return {}; }
};

/** Decrypts every stored credential to prove the key still fits; the plain text is dropped at once. */
async function secrets(): Promise<SecretFact> {
  const rows = [
    ...await optionalRows('SELECT ssh_private_key_encrypted a, ssh_password_encrypted b, target_db_dsn_encrypted c FROM replication_targets'),
    ...await optionalRows('SELECT ssh_private_key_encrypted a, ssh_password_encrypted b, agent_api_key_encrypted c FROM managed_servers'),
    ...await optionalRows('SELECT token_secret_encrypted a FROM recovery_hypervisors'),
  ];
  const stored = rows.flatMap((r) => [r.a, r.b, r.c]).filter((v): v is string => typeof v === 'string' && v !== '');
  const undecryptable = stored.filter((v) => { try { decrypt(v); return false; } catch { return true; } }).length;
  const channels = (await optionalRows('SELECT type, config_json FROM replication_alert_channels')).map((c) => ({ type: c.type, config: parse(c.config_json) }));
  return {
    stored: stored.length, undecryptable,
    plaintextChannels: channels.filter((c) => (c.type === 'email' ? !!c.config.pass : !!c.config.url)).length,
    insecureWebhooks: channels.filter((c) => c.type === 'webhook' && /^http:/i.test(String(c.config.url ?? ''))).length,
  };
}

async function credentials(): Promise<CredentialFact[]> {
  const agents = await optionalRows('SELECT name, last_seen, created_at FROM managed_servers WHERE is_local = 0 AND agent_api_key_encrypted IS NOT NULL');
  const peers = await optionalRows("SELECT name, last_success_at, created_at FROM connect_connection WHERE state = 'active'");
  return [
    ...agents.map((r) => ({ kind: 'agent key', name: r.name, lastUsed: epoch(r.last_seen), created: date(r.created_at) })),
    ...peers.map((r) => ({ kind: 'connected application', name: r.name, lastUsed: epoch(r.last_success_at), created: epoch(r.created_at) })),
  ];
}

const json = (path: string): any => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

async function software(): Promise<SoftwareFact> {
  const lock = json(resolve(root, 'backend/package-lock.json'));
  const packages = lock?.packages as Record<string, { dev?: boolean }> | undefined;
  const urbackup = await execFileAsync('dpkg-query', ['-W', '-f', '${Version}', 'urbackup-server'], { timeout: 5000 })
    .then((r) => r.stdout.trim() || null, () => null);
  return {
    st0r: json(resolve(root, 'version.json'))?.version ?? 'unknown', node: process.versions.node, urbackup,
    dependencies: packages ? Object.entries(packages).filter(([k, p]) => k && !p.dev).length : null,
  };
}

/** The question UrBackup's own sign-in page asks: a session without a salt means no password is set. */
async function urbackupLogin(): Promise<{ withoutPassword: boolean }> {
  const res = await fetch(`${URBACKUP_API_URL()}?a=login`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'st0r' }, body: '',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error('UrBackup refused the request');
  return { withoutPassword: (await res.json() as { success?: boolean }).success === true };
}

const ms = (v: unknown): number | null => (Number(v) > 0 ? Number(v) : null);

async function endpoints(urbackup: UrBackupService): Promise<EndpointFact[]> {
  const [clients, links] = await Promise.all([
    urbackup.getClients(),
    query<any[]>('SELECT cc.client_name, c.name FROM customer_clients cc JOIN customers c ON c.id = cc.customer_id AND c.is_active = 1'),
  ]);
  const owner = new Map(links.map((l) => [String(l.client_name).toLowerCase(), l.name as string]));
  return (clients as any[]).map((c) => ({
    id: Number(c.id), name: c.name, disabled: !!c.disabled, fileOff: !!c.file_backups_disabled, imageOff: !!c.image_backups_disabled,
    fileOk: !!c.file_ok, imageOk: !!c.image_ok, lastFile: ms(c.lastbackup), lastImage: ms(c.lastbackup_image),
    customer: owner.get(String(c.name).toLowerCase()) ?? null,
  }));
}

/** Endpoints with a finished drill that restored real data, and when one last passed. Simulations never count. */
async function recoveries(): Promise<Map<string, Date | null>> {
  const rows = await query<any[]>(
    "SELECT client_name, MAX(IF(status = 'passed', finished_at, NULL)) AS at FROM recovery_drill_runs WHERE evidence = 'actual' AND status <> 'running' GROUP BY client_name");
  return new Map(rows.map((r) => [String(r.client_name).toLowerCase(), date(r.at)]));
}

export const RETENTION_KEYS = ['min_file_incr', 'max_file_incr', 'min_file_full', 'max_file_full',
  'min_image_incr', 'max_image_incr', 'min_image_full', 'max_image_full'];

async function retention(urbackup: UrBackupService): Promise<Record<string, number>> {
  const all = await urbackup.getSettings();
  const out = Object.fromEntries(RETENTION_KEYS.filter((k) => all[k] !== undefined && all[k] !== '').map((k) => [k, Number(all[k])]));
  if (!Object.keys(out).length) throw new Error('no retention settings in the reply');
  return out;
}

async function replication(): Promise<ReplicationFact> {
  const [settings, targets] = await Promise.all([
    query<any[]>('SELECT enabled FROM replication_settings WHERE id = 1'),
    query<any[]>(`SELECT t.name, t.enabled, t.ssh_user,
        (SELECT MAX(r.finished_at) FROM replication_runs r WHERE r.target_id = t.id AND r.status = 'success') AS last_success
       FROM replication_targets t ORDER BY t.name`),
  ]);
  return {
    enabled: !!settings[0]?.enabled,
    targets: targets.map((t) => ({ name: t.name, enabled: !!t.enabled, rootLogin: t.ssh_user === 'root', lastSuccess: date(t.last_success) })),
  };
}

async function dbBackups(): Promise<DbBackupFact> {
  const list = await databaseBackupService.listBackups();
  const modes = await Promise.all(list.map((b) => {
    const path = databaseBackupService.getBackupPath(b.name);
    return path ? modeOf(path) : null;
  }));
  return { newest: list[0]?.created.getTime() ?? null, count: list.length, readableByOthers: modes.filter((m) => m && (m.mode & 0o004)).length };
}

async function auditHealth(): Promise<AuditFact> {
  const [r] = await query<any[]>(
    'SELECT MAX(created_at) AS newest, MIN(created_at) AS oldest, SUM(created_at >= NOW() - INTERVAL 1 DAY) AS last_day FROM audit_logs');
  return { newest: date(r?.newest), oldest: date(r?.oldest), lastDay: Number(r?.last_day ?? 0), failedSinceStart: auditStoreFailures() };
}

async function alerts(urbackup: UrBackupService) {
  const rules = (await getAlertRules()).filter((r) => r.enabled);
  const wantsMail = rules.some((r) => r.notifyEmail);
  const settings = wantsMail ? await urbackup.getSettings() : {};
  return {
    rules: rules.length, wantsMail, wantsPushover: rules.some((r) => r.notifyPushover),
    mailReady: !!settings.mail_server,
    pushoverReady: ['1', 'true'].includes(process.env.ST0R_PUSHOVER_ENABLED ?? '') && !!process.env.ST0R_PUSHOVER_API_TOKEN && !!process.env.ST0R_PUSHOVER_USER_KEY,
  };
}

export async function collectFacts(): Promise<Facts> {
  const urbackup = new UrBackupService();
  const [acc, hst, tls, sec, cred, soft, login, ends, recs, ret, repl, dumps, aud, alr, auto] = await Promise.all([
    observe('The accounts table', accounts),
    observe('This server', host),
    observe('The HTTPS configuration', transport),
    observe('The stored credentials', secrets),
    observe('The integration credentials', credentials),
    observe('The installed versions', software),
    observe('UrBackup', urbackupLogin),
    observe('The endpoint list', () => endpoints(urbackup)),
    observe('The recovery drill history', recoveries),
    observe('The retention settings', () => retention(urbackup)),
    observe('The replication settings', replication),
    observe('The database backup folder', dbBackups),
    observe('The audit log', auditHealth),
    observe('The alert settings', () => alerts(urbackup)),
    observe('The update settings', async () => ({ config: await autoUpdateConfig(), state: await autoUpdateState() })),
  ]);
  return {
    accounts: acc, host: hst, transport: tls, secrets: sec, credentials: cred, software: soft, urbackup: login, endpoints: ends,
    recoveries: recs, retention: ret, replication: repl, dbBackups: dumps, audit: aud, alerts: alr,
    env: {
      appKeyValid: /^[0-9a-f]{64}/i.test(process.env.APP_SECRET_KEY ?? ''), jwtLength: (process.env.JWT_SECRET ?? '').length,
      corsLocked: !corsOriginAllowed('https://other-site.invalid', process.env), production: process.env.NODE_ENV === 'production',
      autoUpdate: auto.ok ? auto.value.config.enabled : null,
      lastUpdate: auto.ok && auto.value.state.lastResult ? { result: auto.value.state.lastResult, at: date(auto.value.state.lastRunAt) } : null,
    },
  };
}
