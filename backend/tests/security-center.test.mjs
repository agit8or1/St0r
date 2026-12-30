// npm run build && node --experimental-test-module-mocks --test tests/security-center.test.mjs
// The Security Center (SEC-19). Part 1: every check, as a pure function of synthetic facts: healthy, unhealthy, not
// in use, and unreadable (which must never come out as "ok"). Part 2: the real collectors, exceptions, routes and
// exports on a throwaway MariaDB: who may open it, what is cached and audited, and what a redacted copy leaves out.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { mariadbMissing, startMariaDb } from './fixtures/throwaway-mariadb.mjs';
import { startFakeUrBackup } from './fixtures/fake-urbackup.mjs';

mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
// The database and UrBackup addresses are read when the first module that uses them loads, so the throwaway servers
// come first. Without MariaDB the database is a port nothing listens on: never an installed St0r or UrBackup.
Object.assign(process.env, { DB_HOST: '127.0.0.1', DB_PORT: '1', DB_USER: 'test', DB_PASSWORD: 'test' });
const ub = await startFakeUrBackup();
Object.assign(process.env, { URBACKUP_API_URL: ub.url, URBACKUP_DB_PATH: '/nonexistent/backup_server.db' });
process.env.JWT_SECRET ||= 'security-center-test-secret-0123456789abcdef';
const work = mkdtempSync(join(tmpdir(), 'st0r-seccenter-'));
// Read when the backup service loads: never an installed St0r's folder.
const dumps = join(work, 'dumps');
const dump = join(dumps, 'urbackup_gui_db_backup_2026-11-01.sql.gz');
mkdirSync(dumps);
writeFileSync(dump, 'x');
chmodSync(dump, 0o644);
process.env.ST0R_DB_BACKUP_DIR = dumps;
const cleanup = [() => rmSync(work, { recursive: true, force: true }), () => ub.close()];
after(async () => { for (const f of cleanup.reverse()) await f(); });

mkdirSync(join(work, 'maria'));
const sql = mariadbMissing ? null : await startMariaDb(join(work, 'maria'));
if (sql) { Object.assign(process.env, sql.env); cleanup.push(() => sql.stop()); }

const NOW = Date.UTC(2026, 11, 1);
const ago = (d) => new Date(NOW - d * 86_400_000);
const yes = (value) => ({ ok: true, value });
const no = (what = 'The source') => ({ ok: false, error: `${what} could not be read` });

/** An installation with nothing to complain about, as far as St0r can see. */
function healthy() {
  const account = { admin: false, mfa: true, mustChange: false, lastLogin: ago(1), created: ago(400), customers: 1 };
  const endpoint = { disabled: false, fileOff: false, imageOff: true, fileOk: true, imageOk: false, lastFile: ago(1).getTime(), lastImage: null };
  return {
    accounts: yes([{ ...account, username: 'root', admin: true, customers: 0 }, { ...account, username: 'ann' }]),
    host: yes({ uid: 995, username: 'st0r', adminGroups: [], envMode: 0o640, helperOwner: 0, helperMode: 0o755, firstPasswordFile: false, urbackupWebListeners: ['127.0.0.1'] }),
    transport: yes({ mode: 'https', httpsRequired: true, bindLoopback: true, trustedProxies: 0, checkedAt: ago(0).toISOString(), daysLeft: 60, trusted: true, selfSigned: false, nameMatches: true, issues: [] }),
    secrets: yes({ stored: 2, undecryptable: 0, plaintextChannels: 0, insecureWebhooks: 0 }),
    credentials: yes([{ kind: 'agent key', name: 'srv', lastUsed: ago(1), created: ago(200) }]),
    software: yes({ st0r: '3.2.170', node: '24.0.0', urbackup: '2.5.33', dependencies: 200 }),
    urbackup: yes({ withoutPassword: false }),
    endpoints: yes([{ ...endpoint, id: 1, name: 'pc-1', customer: 'Alpha' }, { ...endpoint, id: 2, name: 'pc-2', customer: 'Beta' }]),
    recoveries: yes(new Map([['pc-1', ago(10)], ['pc-2', ago(10)]])),
    retention: yes({ min_file_full: 2, max_file_full: 5, min_file_incr: 5, max_file_incr: 20, min_image_full: 1, max_image_full: 2, min_image_incr: 4, max_image_incr: 10 }),
    replication: yes({ enabled: true, targets: [{ name: 'standby', enabled: true, rootLogin: false, lastSuccess: ago(1) }] }),
    dbBackups: yes({ newest: ago(1).getTime(), count: 3, readableByOthers: 0 }),
    audit: yes({ newest: ago(0), oldest: ago(90), lastDay: 12, failedSinceStart: 0 }),
    alerts: yes({ rules: 3, mailReady: true, pushoverReady: false, wantsMail: true, wantsPushover: false }),
    env: { appKeyValid: true, jwtLength: 128, corsLocked: true, production: true, autoUpdate: true, lastUpdate: { result: 'SUCCESS: UrBackup server is up to date (1)', at: ago(0.5) } },
  };
}
const { runChecks, customerHealth, RULES } = await import('../dist/services/security/checks.js');
const { listeners, observe } = await import('../dist/services/security/collect.js');
const states = (facts) => Object.fromEntries(runChecks(facts, NOW).map((c) => [c.id, c.state]));
/** The result of one check after changing one fact. */
const after1 = (id, change) => { const f = healthy(); change(f); return runChecks(f, NOW).find((c) => c.id === id); };

test('a healthy installation is ok, except for what St0r cannot see', () => {
  const byState = Object.groupBy(runChecks(healthy(), NOW), (c) => c.state);
  assert.deepEqual(byState.attention, undefined);
  assert.equal(byState.unknown, undefined);
  assert.deepEqual(byState.manual.map((c) => c.id).sort(), ['audit-copy', 'storage-protection', 'versions']);
});

test('nothing is "ok" when its source could not be read', () => {
  const f = Object.fromEntries(Object.keys(healthy()).map((k) => [k, no()]));
  f.env = { ...healthy().env, autoUpdate: null };
  const s = states(f);
  delete s.cors; // judged from St0r's own configuration, which is always known
  assert.equal(s['audit-copy'], 'manual'); // never readable, on any installation
  delete s['audit-copy'];
  assert.deepEqual(Object.entries(s).filter(([, v]) => v !== 'unknown'), [['urbackup-reachable', 'attention']]);
});

test('every check says what it looked at, why it matters, what to do, how to verify and how to go back', () => {
  assert.equal(new Set(RULES.map((r) => r.id)).size, RULES.length);
  for (const r of RULES) {
    for (const k of ['title', 'scope', 'reason', 'verify', 'rollback']) assert.ok(r[k]?.length > 10, `${r.id}.${k}`);
    assert.ok(r.steps.length, r.id);
  }
});

test('each check reports the problem it is for', () => {
  const cases = [
    ['admin-mfa', (f) => { f.accounts.value[0].mfa = false; }, /0 of 1/, ['root']],
    ['user-mfa', (f) => { f.accounts.value[1].mfa = false; }, /0 of 1/, ['ann']],
    ['stale-accounts', (f) => { f.accounts.value[0].lastLogin = ago(100); }, /1 with administrator/, ['root'], 'high'],
    ['stale-keys', (f) => { f.credentials.value[0].lastUsed = null; }, /1 of 1/, ['agent key: srv']],
    ['https', (f) => { f.transport.value.httpsRequired = false; }, /Plain HTTP/],
    ['https', (f) => { f.transport.value.bindLoopback = false; }, /trusted proxies/],
    ['https', (f) => { f.transport.value.issues = [{ level: 'critical', code: 'CERT_EXPIRED' }]; }, /CERT_EXPIRED/],
    ['certificate', (f) => { f.transport.value.daysLeft = 3; }, /3 days/, [], 'critical'],
    ['certificate', (f) => { f.transport.value.nameMatches = false; }, /does not cover/],
    ['certificate', (f) => { Object.assign(f.transport.value, { trusted: false, selfSigned: true }); }, /self-signed/, [], 'low'],
    ['urbackup-web', (f) => { f.urbackup.value.withoutPassword = true; f.host.value.urbackupWebListeners = ['0.0.0.0']; }, /cannot see firewall/, [], 'high'],
    ['cors', (f) => { f.env.corsLocked = false; }, /every website/],
    ['service-account', (f) => { f.host.value.uid = 0; }, /as root/, [], 'critical'],
    ['service-account', (f) => { f.host.value.helperMode = 0o777; }, /helper can be changed/, [], 'critical'],
    ['service-account', (f) => { f.host.value.adminGroups = ['sudo']; }, /1 administrator group/, ['sudo']],
    ['encryption-key', (f) => { f.env.appKeyValid = false; }, /missing/],
    ['encryption-key', (f) => { f.secrets.value.undecryptable = 1; }, /1 of 2/],
    ['plaintext-secrets', (f) => { Object.assign(f.secrets.value, { plaintextChannels: 2, insecureWebhooks: 1 }); }, /1 without HTTPS/, [], 'medium'],
    ['config-file', (f) => { f.host.value.envMode = 0o644; }, /other accounts can read/],
    ['config-file', (f) => { f.host.value.firstPasswordFile = true; }, /first-run password/],
    ['urbackup-updates', (f) => { f.env.lastUpdate.result = 'FAILED: apt said repo.invalid'; }, /last run did not/, ['FAILED: apt said repo.invalid']],
    ['urbackup-updates', (f) => { f.env.lastUpdate.at = ago(4); }, /4 days ago/],
    ['urbackup-reachable', (f) => { f.urbackup = no('UrBackup'); }, /could not be read/],
    ['backup-age', (f) => { f.endpoints.value[0].lastFile = ago(8).getTime(); }, /1 of 2/, ['pc-1']],
    ['backup-age', (f) => { f.endpoints.value[0].lastFile = null; }, /1 of 2/, ['pc-1']],
    ['failed-backups', (f) => { f.endpoints.value[1].fileOk = false; }, /1 endpoint/, ['pc-2']],
    ['retention', (f) => { f.retention.value.min_file_incr = 40; }, /minimum is above/, [], 'high'],
    ['retention', (f) => { Object.assign(f.retention.value, { min_file_full: 1, max_file_full: 1 }); }, /Only one full/],
    ['offsite-copy', (f) => { f.replication.value.targets[0].enabled = false; }, /nothing is copied/],
    ['offsite-copy', (f) => { f.replication.value.targets[0].lastSuccess = ago(3); }, /1 of 1/, ['standby']],
    ['storage-protection', (f) => { f.replication.value.targets[0].rootLogin = true; }, /root login/, ['standby']],
    ['database-backup', (f) => { f.dbBackups.value.newest = null; }, /no database backup/],
    ['database-backup', (f) => { f.dbBackups.value.newest = ago(40).getTime(); }, /40 days/, [], 'low'],
    ['database-backup', (f) => { f.dbBackups.value.readableByOthers = 1; }, /readable by every account/],
    ['verified-recovery', (f) => { f.recoveries.value.set('pc-2', ago(120)); }, /1 of 2.*outdated drill/, ['pc-2']],
    ['verified-recovery', (f) => { f.recoveries.value.set('pc-2', null).delete('pc-1'); }, /1 endpoint with a failed/, ['pc-2']],
    ['audit-health', (f) => { f.audit.value.failedSinceStart = 2; }, /2 events/],
    ['audit-health', (f) => { f.audit.value.newest = null; }, /empty/],
    ['alerts', (f) => { f.alerts.value.mailReady = false; }, /e-mail is not set up/],
    ['alerts', (f) => { f.alerts.value.rules = 0; }, /No alert rule/],
  ];
  for (const [id, change, seen, affected = [], severity] of cases) {
    const c = after1(id, change);
    assert.equal(c.state, 'attention', `${id}: ${c.observed}`);
    assert.match(c.observed, seen, id);
    assert.deepEqual(c.affected, affected, id);
    if (severity) assert.equal(c.severity, severity, id);
  }
});

test('a disabled endpoint, or one with backups turned off, is not overdue; an unused feature is not applicable', () => {
  assert.equal(after1('backup-age', (f) => { Object.assign(f.endpoints.value[0], { disabled: true, lastFile: null }); }).state, 'ok');
  assert.equal(after1('unassigned-endpoints', (f) => { for (const e of f.endpoints.value) e.customer = null; }).state, 'not_applicable');
  assert.equal(after1('urbackup-updates', (f) => { f.env.lastUpdate = null; }).state, 'ok', 'a new installation has not updated yet');
  assert.equal(after1('stale-keys', (f) => { f.credentials.value = []; }).state, 'not_applicable');
  assert.equal(after1('user-mfa', (f) => { f.accounts.value.pop(); }).state, 'not_applicable');
});

test("UrBackup's own web interface is only a problem when it is open to the network without a password", () => {
  const web = (withoutPassword, listeners) => after1('urbackup-web', (f) => { f.urbackup.value.withoutPassword = withoutPassword; f.host.value.urbackupWebListeners = listeners; });
  for (const local of [['127.0.0.1'], ['127.0.0.1', '::1']]) {
    assert.equal(web(true, local).state, 'ok');
    assert.match(web(true, local).observed, /this server only.*No password is set/, 'the missing password is still mentioned');
  }
  assert.equal(web(true, ['127.0.0.1', '0.0.0.0']).state, 'attention');
  assert.equal(web(true, ['::']).state, 'attention');
  assert.equal(web(false, ['0.0.0.0']).state, 'manual', 'a firewall may or may not protect it');
  assert.equal(web(true, []).state, 'unknown');
});

test('a choice that can be right, or what St0r can never see, is for a person to check: no alert, and never "ok"', () => {
  const cases = [
    ['spanning-accounts', (f) => { f.accounts.value[1].customers = 2; }, /more than one customer/, ['ann']],
    ['unassigned-endpoints', (f) => { f.endpoints.value[0].customer = null; }, /1 of 2/, ['pc-1']],
    ['plaintext-secrets', (f) => { f.secrets.value.plaintextChannels = 1; }, /1 channel with a readable password/],
    ['urbackup-updates', (f) => { f.env.autoUpdate = false; }, /Off/],
    ['urbackup-updates', (f) => { f.env.lastUpdate.result = 'SKIPPED: backups were running for the whole update window'; }, /skipped/],
    ['offsite-copy', (f) => { f.replication.value = { enabled: false, targets: [] }; }, /cannot see copies made by other tools/],
    ['storage-protection', () => {}, /Do not assume/],
    ['verified-recovery', (f) => { f.recoveries.value.clear(); }, /0 of 2.*none has ever passed/, ['pc-1', 'pc-2']],
    ['verified-recovery', (f) => { f.recoveries.value.delete('pc-2'); }, /1 of 2/, ['pc-2']],
  ];
  for (const [id, change, seen, affected = []] of cases) {
    const c = after1(id, change);
    assert.equal(c.state, 'manual', `${id}: ${c.observed}`);
    assert.match(c.observed, seen, id);
    assert.deepEqual(c.affected, affected, id);
  }
});

test('names appear only in the affected list, never in the observed text', () => {
  const f = healthy();
  for (const a of f.accounts.value) a.mfa = false;
  Object.assign(f.endpoints.value[0], { customer: null, lastFile: null, fileOk: false });
  f.replication.value.targets[0].rootLogin = true;
  for (const c of runChecks(f, NOW)) assert.doesNotMatch(c.observed, /\b(ann|pc-\d|standby|Alpha|Beta)\b/, c.id);
});

test('customer health counts per customer, and recovery only from passed drills', () => {
  const f = healthy();
  f.endpoints.value[1].fileOk = false;
  f.recoveries.value.delete('pc-1');
  assert.deepEqual(customerHealth(f, NOW), [
    { name: 'Alpha', endpoints: 1, overdue: 0, failing: 0, recovered: 0 }, { name: 'Beta', endpoints: 1, overdue: 0, failing: 1, recovered: 1 }]);
});

test('listeners() reads addresses from the kernel table', () => {
  const table = `  sl  local_address rem_address   st
   0: 0100007F:D876 00000000:0000 0A x
   1: 00000000:D876 00000000:0000 0A x
   2: 0100007F:D876 0100007F:9999 01 x
   3: 00000000:0050 00000000:0000 0A x`;
  assert.deepEqual(listeners(table, 55414), ['127.0.0.1', '0.0.0.0']);
  assert.deepEqual(listeners('h\n 0: 0000000000000000FFFF00000100007F:D876 0:0 0A', 55414), ['127.0.0.1'], 'an IPv4 address in the IPv6 table');
  assert.deepEqual(listeners('h\n 0: 00000000000000000000000000000000:D876 0:0 0A', 55414), ['::']);
});

test('a source that hangs or fails is reported without its error text', async () => {
  assert.deepEqual(await observe('X', () => new Promise(() => {}), 20), { ok: false, error: 'X did not answer in time' });
  assert.deepEqual(await observe('X', async () => { throw new Error("Access denied for 'dbuser'@'10.1.2.3'"); }), { ok: false, error: 'X could not be read' });
});

test('exceptions need a known check, an owner, a reason and an end date within a year', async () => {
  const { parseException } = await import('../dist/services/security/exceptions.js');
  const now = new Date('2026-12-01T12:00:00Z');
  const good = { check_id: 'cors', scope: 'intranet', reason: 'legacy tool', owner: 'ops', expires_at: '2027-03-01' };
  assert.deepEqual(parseException(good, now), good);
  for (const bad of [{ check_id: 'nope' }, { scope: '' }, { reason: ' ' }, { owner: undefined }, { owner: 'x'.repeat(256) }, { expires_at: '2026-12-01' },
    { expires_at: '2028-01-01' }, { expires_at: '2027-02-30' }, { expires_at: 'soon' }, { reason: { a: 1 } }]) {
    assert.equal(typeof parseException({ ...good, ...bad }, now), 'string', JSON.stringify(bad));
  }
  assert.equal(typeof parseException(null, now), 'string');
});

// ── The real collectors, routes and exports ─────────────────────────────────
test('over HTTP on a real database', { skip: mariadbMissing, timeout: 120_000 }, async (t) => {
  const secretKey = 'cd'.repeat(32);
  Object.assign(process.env, { APP_SECRET_KEY: secretKey, NODE_ENV: 'development', ST0R_DEV_HTTP: 'true' });
  ub.status = [{ id: 1, name: 'SECRET-PC', online: true, lastbackup: Math.floor(Date.now() / 1000) - 3600, file_ok: true, image_ok: true, image_disabled: true }];
  const { encrypt } = await import('../dist/services/secrets.js');
  const webhook = 'http://hooks.invalid/token-abc123';
  sql.sql(`INSERT INTO app_users (id, username, email, password_hash, is_admin, totp_secret, last_login) VALUES
      (1, 'boss-name', 'boss@example.invalid', 'HASHVALUE', 1, 'TOTPSECRET', NOW()), (2, 'ann-name', 'ann@example.invalid', 'h', 0, NULL, NOW());
    INSERT INTO customers (id, name) VALUES (1, 'Customer-Name-Ltd'); INSERT INTO customer_clients (customer_id, server_id, client_name) VALUES (1, 1, 'secret-pc');
    INSERT INTO replication_targets (id, name, host, ssh_user, ssh_password_encrypted) VALUES ('t1', 'standby-name', 'standby.invalid', 'root', '${encrypt('SSHPASS')}');
    UPDATE replication_settings SET enabled = 1;
    INSERT INTO replication_alert_channels (id, type, config_json) VALUES ('c1', 'webhook', '{"url":"${webhook}"}');`);
  const { pool } = await import('../dist/config/database.js');
  cleanup.push(() => pool.end());
  const { ensureAlertTables } = await import('../dist/services/alertRules.js');
  await ensureAlertTables();
  const { ensureSettingsTable } = await import('../dist/services/urbackupAutoUpdate.js');
  await ensureSettingsTable();
  sql.sql(`INSERT INTO st0r_settings (k, v) VALUES ('urbackup_auto_update_last_result', 'FAILED: x'), ('urbackup_auto_update_last_run_at', '${new Date().toISOString()}')`);

  const { requireAdmin } = await import('../dist/middleware/auth.js');
  mock.module('../dist/middleware/auth.js', { namedExports: { requireAdmin, authenticate: (req, res, next) => {
    req.user = JSON.parse(req.headers['x-test-user'] || 'null');
    if (req.user) next(); else res.status(401).json({ error: 'No token provided' });
  } } });
  const routes = (await import('../dist/routes/securityCenter.js?real')).default;
  // The service makes earlier dumps private when it starts, in the background.
  for (let i = 0; i < 100 && statSync(dump).mode & 0o077; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(statSync(dump).mode & 0o777, 0o600);
  const { auditChanges } = await import('../dist/utils/audit.js');
  const app = express();
  app.use(express.json(), auditChanges);
  app.use('/api/security-center', routes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  cleanup.push(() => new Promise((r) => server.close(r)));
  const boss = { userId: 1, username: 'boss-name', isAdmin: true };
  const call = async (method, path, { user = boss, body } = {}) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/security-center${path}`, { method,
      headers: { ...(user ? { 'x-test-user': JSON.stringify(user) } : {}), 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, headers: r.headers, body: await r.json() };
  };
  const audited = async (action) => { await new Promise((r) => setTimeout(r, 150)); return sql.sql(`SELECT details FROM audit_logs WHERE action = '${action}'`).trim().split('\n').filter(Boolean); };
  const NAMES = /boss-name|ann-name|SECRET-PC|standby-name|Customer-Name|legacy tool|ops-person/;

  await t.test('only administrators get anything, by any address', async () => {
    for (const [method, path] of [['GET', '/'], ['POST', '/recheck'], ['GET', '/export.json'], ['GET', '/export.json?details=1'], ['POST', '/exceptions'], ['DELETE', '/exceptions/x']]) {
      assert.equal((await call(method, path, { user: null })).status, 401);
      const r = await call(method, path, { user: { userId: 2, username: 'ann-name', isAdmin: false } });
      assert.equal(r.status, 403, path);
      assert.deepEqual(Object.keys(r.body), ['error']);
    }
  });

  await t.test('the report describes this installation and holds no secret', async () => {
    const { status, headers, body } = await call('GET', '/');
    assert.equal(status, 200);
    assert.equal(headers.get('cache-control'), 'no-store');
    const by = Object.fromEntries(body.checks.map((c) => [c.id, c]));
    assert.deepEqual(by['admin-mfa'].affected, ['boss-name']);
    assert.equal(by['encryption-key'].state, 'ok', by['encryption-key'].observed);
    assert.equal(by['plaintext-secrets'].state, 'attention');
    assert.match(by['plaintext-secrets'].observed, /1 without HTTPS/);
    assert.equal(by['database-backup'].state, 'ok', by['database-backup'].observed);
    assert.equal(by['backup-age'].state, 'ok', by['backup-age'].observed);
    assert.equal(by['verified-recovery'].state, 'manual', 'a finished backup is not a verified recovery');
    assert.match(by['urbackup-updates'].observed, /last run did not/, 'read from the stored result');
    assert.deepEqual(by['storage-protection'].affected, ['standby-name']);
    assert.equal(by.retention.state, 'unknown', 'this UrBackup does not answer the settings request');
    assert.deepEqual(body.customers.map((c) => c.name), ['Customer-Name-Ltd']);
    for (const secret of ['HASHVALUE', 'TOTPSECRET', 'SSHPASS', 'token-abc123', 'hooks.invalid', secretKey, process.env.JWT_SECRET, 'standby.invalid', 'example.invalid']) {
      assert.ok(!JSON.stringify(body).includes(secret), `the report contains ${secret}`);
    }
  });

  await t.test('results are cached; a recheck reads again; views are audited once', async () => {
    const first = (await call('GET', '/')).body.checked_at;
    sql.sql('UPDATE app_users SET totp_enabled = 1 WHERE id = 1');
    const cached = (await call('GET', '/')).body;
    assert.equal(cached.checked_at, first);
    assert.equal(cached.checks.find((c) => c.id === 'admin-mfa').state, 'attention');
    assert.equal((await call('POST', '/recheck')).body.checked_at, first, 'a second run within ten seconds is not needed');
    const { clearSecurityReport } = await import('../dist/services/security/report.js');
    clearSecurityReport();
    chmodSync(dump, 0o644);
    const { checks } = (await call('POST', '/recheck')).body;
    assert.equal(checks.find((c) => c.id === 'admin-mfa').state, 'ok');
    assert.match(checks.find((c) => c.id === 'database-backup').observed, /1 file readable by every account/);
    assert.equal((await audited('security-center.view')).length, 1);
  });

  await t.test('drill results are read from the history: a failed drill is a finding, a simulated or running one is not', async () => {
    const { clearSecurityReport } = await import('../dist/services/security/report.js');
    const state = async (rows) => {
      sql.sql(`DELETE FROM recovery_drill_runs; ${rows.map(([evidence, status], i) => `INSERT INTO recovery_drill_runs (id, kind, client_name, evidence, status, finished_at) VALUES ('d${i}', 'file', 'SECRET-PC', '${evidence}', '${status}', ${status === 'running' ? 'NULL' : 'NOW()'});`).join('')}`);
      clearSecurityReport();
      return (await call('GET', '/')).body.checks.find((c) => c.id === 'verified-recovery').state;
    };
    assert.equal(await state([['actual', 'failed']]), 'attention');
    assert.equal(await state([['actual', 'failed'], ['actual', 'passed']]), 'ok');
    assert.equal(await state([['simulated', 'passed'], ['actual', 'running']]), 'manual');
    assert.equal(await state([]), 'manual');
  });

  await t.test('an exception marks a finding as accepted without changing it, and ends', async () => {
    const until = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    assert.equal((await call('POST', '/exceptions', { body: { check_id: 'offsite-copy' } })).status, 400);
    const made = await call('POST', '/exceptions', { body: { check_id: 'offsite-copy', scope: 'office', reason: 'legacy tool', owner: 'ops-person', expires_at: until } });
    assert.equal(made.status, 201);
    const accepted = (await call('GET', '/')).body;
    const check = accepted.checks.find((c) => c.id === 'offsite-copy');
    assert.equal(check.state, 'attention');
    assert.equal(check.exception.owner, 'ops-person');
    assert.equal(accepted.summary.accepted, 1);
    sql.sql("UPDATE security_exceptions SET expires_at = '2026-01-01'");
    const expired = (await call('GET', '/')).body;
    assert.equal(expired.checks.find((c) => c.id === 'offsite-copy').exception, null, 'past its end date it no longer counts');
    assert.deepEqual([expired.exceptions.length, expired.exceptions[0].in_force], [1, false], 'the record stays');
    assert.equal((await call('DELETE', `/exceptions/${made.body.id}`)).status, 200);
    assert.equal((await call('DELETE', `/exceptions/${made.body.id}`)).status, 404);
    assert.equal(sql.sql('SELECT COUNT(*) FROM security_exceptions').trim(), '1');
    assert.equal((await audited('security-center.exception-create')).length, 1);
    assert.ok(!(await audited('security-center.exception-create'))[0].includes('legacy tool'));
  });

  await t.test('an export has no names unless asked, says what it is not, and is audited', async () => {
    const plain = await call('GET', '/export.json');
    assert.match(plain.headers.get('content-disposition'), /st0r-security-report-\d{4}-\d\d-\d\d\.json/);
    assert.equal(plain.body.redacted, true);
    assert.doesNotMatch(JSON.stringify(plain.body), NAMES);
    assert.deepEqual(plain.body.customers.map((c) => c.name), ['Customer 1']);
    assert.match(plain.body.limitations.join(' '), /not an audit, a certification or a statement of compliance/);
    for (const k of ['schema', 'generated_at', 'checked_at', 'st0r_version', 'scope', 'exceptions']) assert.ok(k in plain.body, k);
    const full = await call('GET', '/export.json?details=1');
    assert.match(JSON.stringify(full.body), NAMES);
    assert.deepEqual((await audited('security-center.export')).map((d) => JSON.parse(d).redacted), [true, false]);
  });

  await t.test('without UrBackup and with a lost key the report still opens and says so', async (s2) => {
    const { clearSecurityReport } = await import('../dist/services/security/report.js');
    ub.status = null;
    ub.down = true;
    s2.mock.timers.enable({ apis: ['Date'], now: Date.now() + 16_000 }); // past the 15 s status cache
    sql.sql("UPDATE replication_targets SET ssh_password_encrypted = '00:00:00'");
    clearSecurityReport();
    const { status, body } = await call('GET', '/');
    assert.equal(status, 200);
    const s = Object.fromEntries(body.checks.map((c) => [c.id, c.state]));
    assert.deepEqual([s['urbackup-reachable'], s['backup-age'], s['encryption-key']], ['attention', 'unknown', 'attention']);
  });
});

test('the exceptions table: startup and migration 017 agree, and applying either again keeps the rows', { skip: mariadbMissing }, async () => {
  const { ensureSecurityTables } = await import('../dist/services/security/exceptions.js');
  const migration = readFileSync(new URL('../../database/migrations/017_security_exceptions.sql', import.meta.url), 'utf8');
  const shape = () => sql.sql('SELECT column_name, column_type, is_nullable FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = \'security_exceptions\' ORDER BY ordinal_position');
  sql.sql('DROP TABLE IF EXISTS security_exceptions');
  await ensureSecurityTables(); // a fresh install
  const fresh = shape();
  sql.sql('DROP TABLE security_exceptions');
  sql.sql(migration); // an upgrade: the updater applies the file first
  assert.equal(shape(), fresh);
  assert.match(fresh, /expires_at/);
  sql.sql("INSERT INTO security_exceptions (id, check_id, scope, reason, owner, expires_at, created_by) VALUES ('keep', 'cors', 's', 'r', 'o', '2027-01-01', 'admin')");
  sql.sql(migration);
  await ensureSecurityTables();
  assert.match(sql.sql('SELECT id FROM security_exceptions'), /keep/);
});
