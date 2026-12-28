// npm run build && node --experimental-test-module-mocks --test tests/audit-log.test.mjs
// SEC-9: audited events are stored in audit_logs and can be queried and exported by administrators.
// The first part runs everywhere with the database faked; the last test runs the real schema, migrations
// and queries against a throwaway MariaDB when one is installed (skipped otherwise).
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';

const calls = [];
let rows = [];
let failInsert = false;
const errors = [];
const mysql = { real: null }; // set by the MariaDB test
mock.module('../dist/config/database.js', { namedExports: {
  query: async (sql, params) => {
    if (mysql.real) return mysql.real(sql, params);
    calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    if (/^INSERT/i.test(sql.trim()) && failInsert) throw new Error('db down');
    return /^\s*SELECT/i.test(sql) ? rows : { affectedRows: 1 };
  },
  pool: {},
} });
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, debug() {}, error(...a) { errors.push(a.join(' ')); } } } });
process.env.JWT_SECRET ||= 'audit-log-test-secret-0123456789abcdef';
const { requireAdmin } = await import('../dist/middleware/auth.js');
mock.module('../dist/middleware/auth.js', { namedExports: {
  requireAdmin,
  authenticate: (req, _res, next) => { req.user = JSON.parse(req.headers['x-test-user'] || 'null') ?? undefined; next(); },
} });

const { audit, auditAs, auditChanges } = await import('../dist/utils/audit.js');
const { listAudit, auditCsv, ensureAuditTable, recordAudit } = await import('../dist/services/auditLog.js');
const auditRoutes = (await import('../dist/routes/audit.js')).default;

const admin = { userId: 1, username: 'admin', isAdmin: true };
const viewer = { userId: 2, username: 'viewer', isAdmin: false };
const flush = () => new Promise((r) => setImmediate(r));
const inserts = () => calls.filter((c) => c.sql.startsWith('INSERT INTO audit_logs'));
const reset = () => { calls.length = 0; rows = []; failInsert = false; errors.length = 0; };

test('audit() stores who, what, which entity, details and address', async () => {
  reset();
  const req = { user: admin, ip: '::1' };
  audit(req, 'backup.start', { clientId: 7, client: 'pc1', type: 'file', incremental: true, unused: undefined });
  await flush();
  assert.equal(req.auditRecorded, true);
  const [ins] = inserts();
  assert.deepEqual(ins.params.slice(0, 5), [1, 'admin', 'backup.start', 'client', '7']);
  assert.deepEqual(JSON.parse(ins.params[5]), { clientId: 7, client: 'pc1', type: 'file', incremental: true });
  assert.equal(ins.params[6], '::1');
});

test('secrets in details are masked before they are stored', async () => {
  reset();
  audit({ user: admin, ip: '::1' }, 'x', { urbackup_password: 'hunter2', note: 'ok' });
  await flush();
  assert.ok(!inserts()[0].params[5].includes('hunter2'));
});

test('a database failure does not break the request; the journal line remains', async () => {
  reset();
  failInsert = true;
  assert.doesNotThrow(() => audit({ user: admin, ip: '::1' }, 'download-file', { clientId: 1 }));
  await flush();
  assert.match(errors.join('\n'), /could not store download-file in audit_logs/);
});

test('sign-in attempts are recorded without a signed-in user', async () => {
  reset();
  auditAs({ ip: '10.9.8.7' }, 'mallory', null, 'auth.login-failed', { reason: 'unknown user' });
  await flush();
  assert.deepEqual(inserts()[0].params.slice(0, 3), [null, 'mallory', 'auth.login-failed']);
});

function run(mw, { method = 'POST', url = '/api/users/5', user = admin, status = 200, explicit = false } = {}) {
  const listeners = {};
  const req = { method, originalUrl: url, url, ip: '::1', user, auditRecorded: explicit };
  const res = { statusCode: status, on: (e, f) => { listeners[e] = f; } };
  mw(req, res, () => {});
  listeners.finish?.();
}

test('every successful API change is recorded once, without the request body', async () => {
  reset();
  run(auditChanges, { method: 'DELETE', url: '/api/users/5?x=1' });
  run(auditChanges, { method: 'GET', url: '/api/users' });
  run(auditChanges, { method: 'PUT', status: 404 }); // a 403 is recorded as access.refused: audit-refusals.test.mjs
  run(auditChanges, { method: 'POST', explicit: true });
  run(auditChanges, { method: 'POST', user: null });
  run(auditChanges, { method: 'POST', url: '/api/storage-limits/status' });
  await flush();
  const ins = inserts();
  assert.equal(ins.length, 1);
  assert.deepEqual(ins[0].params.slice(0, 5), [1, 'admin', 'api.delete', 'api', '/api/users/5']);
  assert.deepEqual(JSON.parse(ins[0].params[5]), { method: 'DELETE', path: '/api/users/5', status: 200 });
});

test('queries filter with bound parameters, escape LIKE wildcards and cap the page size', async () => {
  reset();
  rows = [{ id: 9, details: '{"a":1}' }, { id: 8, details: null }, { id: 7, details: 'not json' }];
  const out = await listAudit({ action: 'backup.', user: 'admin', q: "50%_'; DROP TABLE x", since: '2026-11-01', until: '2026-11-30', before: 100, limit: 2 });
  const sel = calls.find((c) => c.sql.startsWith('SELECT'));
  assert.match(sel.sql, /WHERE action LIKE \? AND username = \? AND \(action LIKE \? OR entity_id LIKE \? OR details LIKE \? OR username LIKE \? OR ip_address LIKE \?\) AND created_at >= \? AND created_at < DATE_ADD\(\?, INTERVAL 1 DAY\) AND id < \? ORDER BY id DESC LIMIT 3$/);
  assert.deepEqual(sel.params.slice(0, 3), ['backup.%', 'admin', "%50\\%\\_'; DROP TABLE x%"]);
  assert.deepEqual(out.entries.map((e) => e.details), [{ a: 1 }, null]);
  assert.equal(out.nextBefore, 8);
  reset();
  await listAudit({ limit: 100000, since: "2026-01-01' OR 1=1" });
  const sel2 = calls.find((c) => c.sql.startsWith('SELECT'));
  assert.match(sel2.sql, /audit_logs ORDER BY id DESC LIMIT 501$/);
});

test('CSV export quotes fields and neutralises spreadsheet formulas', () => {
  const csv = auditCsv([{ id: 1, created_at: new Date('2026-11-30T10:00:00Z'), user_id: 1, username: '=HYPERLINK("x")',
    action: 'a,b', entity_type: null, entity_id: '-1', details: { p: 'C:\\x' }, ip_address: '::1' }]);
  const [head, line] = csv.trim().split('\r\n');
  assert.equal(head, 'id,time,user_id,username,action,entity_type,entity_id,details,ip_address');
  assert.equal(line, `1,2026-11-30T10:00:00.000Z,1,"'=HYPERLINK(""x"")","a,b",,'-1,"{""p"":""C:\\\\x""}",::1`);
});

test('the audit API answers administrators only', async () => {
  reset();
  const app = express();
  app.use('/api/audit', auditRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/audit`;
    const as = (u, p = '') => fetch(base + p, { headers: { 'x-test-user': JSON.stringify(u) } });
    assert.equal((await as(viewer)).status, 403);
    assert.equal((await as(viewer, '/export.csv')).status, 403);
    rows = [{ id: 3, created_at: '2026-11-30 10:00:00', user_id: 1, username: 'admin', action: 'auth.login', entity_type: null, entity_id: null, details: null, ip_address: '::1' }];
    const ok = await as(admin, '?q=login&limit=50');
    assert.equal(ok.status, 200);
    assert.deepEqual((await ok.json()).entries.map((e) => e.action), ['auth.login']);
    const csv = await as(admin, '/export.csv');
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-disposition'), /st0r-audit-log\.csv/);
    assert.match(await csv.text(), /^id,time,/);
  } finally {
    server.close();
  }
});

// ── Real MariaDB ────────────────────────────────────────────────────────────
const repo = join(import.meta.dirname, '..', '..');
const noMaria = !existsSync('/usr/sbin/mariadbd') || !existsSync('/usr/bin/mariadb-install-db') || !existsSync('/usr/bin/mariadb') ? 'MariaDB server not installed' : false;
// CI installs MariaDB and sets this, so this test can never silently stop running there (TST-3).
if (noMaria && process.env.ST0R_REQUIRE_MARIADB === '1') throw new Error('ST0R_REQUIRE_MARIADB=1 but MariaDB is not installed');

test('schema, migration 012 and queries against a real MariaDB', { skip: noMaria }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stor-audit-'));
  const port = await new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  // --tmpdir: mariadbd deletes every #sql* file in its tmpdir when it starts, so with the default /tmp a test
  // starting its server would delete the temp tables of another test's mariadb-install-db mid-bootstrap.
  execFileSync('mariadb-install-db', ['--no-defaults', `--datadir=${join(dir, 'data')}`, `--tmpdir=${dir}`, '--auth-root-authentication-method=normal', '--skip-test-db'], { stdio: 'pipe' });
  const d = spawn('mariadbd', ['--no-defaults', `--datadir=${join(dir, 'data')}`, `--tmpdir=${dir}`, `--socket=${join(dir, 'sock')}`, '--bind-address=127.0.0.1',
    `--port=${port}`, '--skip-grant-tables', `--pid-file=${join(dir, 'pid')}`, '--skip-log-bin'], { stdio: 'ignore' });
  after(async () => {
    if (d.exitCode === null) { d.kill(); await new Promise((r) => d.once('exit', r)); }
    rmSync(dir, { recursive: true, force: true });
  });
  const cli = (input, db = 'urbackup_gui') => execFileSync('mariadb', ['--no-defaults', '-h127.0.0.1', `-P${port}`, '-utest', '-ptest', db], { input, encoding: 'utf-8' });
  for (let i = 0; i < 100; i++) {
    try { execFileSync('mariadb', ['--no-defaults', '-h127.0.0.1', `-P${port}`, '-e', 'SELECT 1'], { stdio: 'ignore' }); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  cli('CREATE DATABASE urbackup_gui', 'mysql');
  cli(readFileSync(join(repo, 'database/init/01_schema.sql')));
  const migrations = readdirSync(join(repo, 'database/migrations')).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort();
  for (const f of migrations) cli(readFileSync(join(repo, 'database/migrations', f)));
  cli(readFileSync(join(repo, 'database/migrations/012_audit_log.sql'))); // idempotent
  cli("INSERT INTO app_users (id, username, email, password_hash, is_admin) VALUES (1,'admin','a@x','x',1)");

  const mysql2 = (await import('mysql2/promise')).default;
  const conn = await mysql2.createConnection({ host: '127.0.0.1', port, user: 'test', password: 'test', database: 'urbackup_gui' });
  mysql.real = async (sql, params) => (await conn.query(sql, params))[0];
  try {
    await ensureAuditTable(); // what the backend runs at startup, on top of the migration
    await recordAudit({ userId: 1, username: 'admin', action: 'backup.start', entityType: 'client', entityId: '7', details: { client: 'pc1' }, ip: '::1' });
    await recordAudit({ userId: null, username: 'mallory', action: 'auth.login-failed', details: { reason: 'unknown user' }, ip: '10.0.0.9' });
    await recordAudit({ userId: 1, username: 'admin', action: 'api.delete', entityType: 'api', entityId: '/api/users/5', ip: '::1' });
    const all = await listAudit({});
    assert.deepEqual(all.entries.map((e) => e.action), ['api.delete', 'auth.login-failed', 'backup.start']);
    assert.deepEqual(all.entries[2].details, { client: 'pc1' });
    assert.deepEqual((await listAudit({ action: 'auth.' })).entries.map((e) => e.username), ['mallory']);
    assert.deepEqual((await listAudit({ q: 'pc1' })).entries.map((e) => e.id), [all.entries[2].id]);
    const page = await listAudit({ limit: 2 });
    assert.equal(page.entries.length, 2);
    assert.deepEqual((await listAudit({ before: page.nextBefore })).entries.map((e) => e.action), ['backup.start']);
    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await listAudit({ since: today, until: today })).entries.length, 3);
    // Deleting the account keeps its records and their username.
    cli('DELETE FROM app_users WHERE id = 1');
    assert.deepEqual((await listAudit({ user: 'admin' })).entries.map((e) => e.user_id), [null, null]);
  } finally {
    mysql.real = null;
    await conn.end();
  }
});
