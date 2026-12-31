// npm run build && node --experimental-test-module-mocks --test tests/role-matrix.test.mjs
// Who may do what, over HTTP: the real session check, customer scope, write guard, routes and controllers on a
// throwaway MariaDB, a throwaway UrBackup database and storage tree, and a fake UrBackup API. Nothing is stubbed
// except the logger. The accounts are an administrator, one user for each of two unrelated customers, a user with no
// customer, a visitor without a session, and an account that is deleted while signed in.
// Expected results are written out per action, so a route that opens up or closes changes this file.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import { mariadbMissing, startMariaDb } from './fixtures/throwaway-mariadb.mjs';
import { startFakeUrBackup } from './fixtures/fake-urbackup.mjs';

mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });

const cleanup = [];
after(async () => { for (const f of cleanup.reverse()) await f(); });

/** The tables St0r reads, with the columns of UrBackup 2.5's own schema. */
async function fakeUrBackupDatabases(dir, storage) {
  const file = join(dir, 'backup_server.db');
  const db = await open({ filename: file, driver: sqlite3.Database });
  await db.exec(`
    CREATE TABLE clients (id INTEGER PRIMARY KEY, name TEXT, lastbackup DATE, lastseen DATE, lastbackup_image DATE, bytes_used_files INTEGER,
      bytes_used_images INTEGER, delete_pending INTEGER, virtualmain TEXT, last_filebackup_issues INTEGER DEFAULT 0, os_simple TEXT, os_version_str TEXT,
      client_version_str TEXT, groupid INTEGER DEFAULT 0, file_ok INTEGER, image_ok INTEGER, created INTEGER, uid TEXT, capa INTEGER DEFAULT 0);
    CREATE TABLE backups (id INTEGER PRIMARY KEY, clientid INTEGER, backuptime DATE DEFAULT CURRENT_TIMESTAMP, incremental INTEGER, path TEXT, complete INTEGER,
      running DATE, size_bytes INTEGER, done INTEGER, archived INTEGER, archive_timeout INTEGER, size_calculated INTEGER, resumed INTEGER,
      indexing_time_ms INTEGER, tgroup INTEGER, synctime INTEGER, delete_pending INTEGER);
    CREATE TABLE backup_images (id INTEGER PRIMARY KEY, clientid INTEGER, backuptime DATE DEFAULT CURRENT_TIMESTAMP, incremental INTEGER, incremental_ref INTEGER,
      path TEXT, complete INTEGER, running DATE, size_bytes INTEGER, version INTEGER, letter TEXT, synctime INTEGER, archived INTEGER, archive_timeout INTEGER,
      mounttime INTEGER, delete_pending INTEGER);
    INSERT INTO clients (id, name, file_ok, image_ok) VALUES (1, 'alpha-pc', 1, 1), (2, 'beta-pc', 1, 1);
    INSERT INTO backups (id, clientid, incremental, path, complete, size_bytes, archived) VALUES (11, 1, 0, 'b1', 1, 6, 1), (21, 2, 0, 'b1', 1, 6, 0);
    INSERT INTO backup_images (id, clientid, incremental, path, complete, size_bytes, letter) VALUES
      (12, 1, 0, '${join(storage, 'alpha-pc', 'c.vhd')}', 1, 5, 'C:'), (22, 2, 0, '${join(storage, 'beta-pc', 'c.vhd')}', 1, 5, 'C:');`);
  const settings = await open({ filename: join(dir, 'backup_server_settings.db'), driver: sqlite3.Database });
  await settings.exec('CREATE TABLE settings (key TEXT, value TEXT, clientid INTEGER, value_client TEXT, use INTEGER, use_last_modified INTEGER)');
  await settings.run('INSERT INTO settings (key, value, clientid) VALUES (?, ?, 0)', 'backupfolder', storage);
  await settings.close();
  return { file, db };
}

const ROUTES = {
  '/api/urbackup': 'urbackup', '/api/browse': 'browse', '/api/recovery': 'recovery', '/api/customers': 'customers', '/api/audit': 'audit',
  '/api/users': 'users', '/api/replication': 'replication', '/api/database-backup': 'databaseBackup', '/api/security-center': 'securityCenter',
  '/api/alerts': 'alerts', '/api/client-settings': 'clientSettings', '/api/system-update': 'system', '/api/server-settings': 'serverSettings',
  '/api/logs': 'logs', '/api/groups': 'groups', '/api/disk-guard': 'diskGuard',
};

test('role and action matrix', { skip: mariadbMissing, timeout: 180_000 }, async (t) => {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'st0r-matrix-')));
  cleanup.push(() => rmSync(work, { recursive: true, force: true }));
  const maria = join(work, 'maria');
  mkdirSync(maria);
  const storage = join(work, 'storage');
  for (const [pc, text] of [['alpha-pc', 'ALPHA!'], ['beta-pc', 'BETA!!']]) {
    mkdirSync(join(storage, pc, 'b1', 'docs'), { recursive: true });
    writeFileSync(join(storage, pc, 'b1', 'docs', 'file.txt'), text);
    writeFileSync(join(storage, pc, 'c.vhd'), pc.slice(0, 5));
  }
  const [sql, ub, urdb] = await Promise.all([startMariaDb(maria), startFakeUrBackup(), fakeUrBackupDatabases(work, storage)]);
  cleanup.push(() => sql.stop(), () => ub.close(), () => urdb.db.close());
  Object.assign(process.env, sql.env, {
    URBACKUP_API_URL: ub.url, URBACKUP_DB_PATH: urdb.file, JWT_SECRET: 'role-matrix-test-secret-0123456789abcdef',
    APP_SECRET_KEY: 'ab'.repeat(32), ST0R_DB_BACKUP_DIR: join(work, 'dumps'),
  });
  sql.sql(`INSERT INTO app_users (id, username, email, password_hash, is_admin) VALUES
      (1, 'root', 'r@example.invalid', 'h1', 1), (2, 'ann', 'a@example.invalid', 'h2', 0), (3, 'bob', 'b@example.invalid', 'h3', 0),
      (4, 'nobody', 'n@example.invalid', 'h4', 0), (5, 'gone', 'g@example.invalid', 'h5', 0);
    INSERT INTO customers (id, name) VALUES (1, 'Alpha Ltd'), (2, 'Beta Ltd');
    INSERT INTO customer_clients (customer_id, server_id, client_name) VALUES (1, 1, 'alpha-pc'), (2, 1, 'Beta-PC');
    INSERT INTO customer_users (customer_id, user_id) VALUES (1, 2), (2, 3), (1, 5);
    INSERT INTO recovery_drills (id, name, kind, client_name) VALUES ('d1', 'Alpha drill', 'file', 'alpha-pc'), ('d2', 'Beta drill', 'file', 'beta-pc');
    INSERT INTO recovery_drill_runs (id, drill_id, client_name, kind, evidence, status, trigger_type, started_at, finished_at) VALUES
      ('r1', 'd1', 'alpha-pc', 'file', 'actual', 'passed', 'manual', NOW(), NOW()), ('r2', 'd2', 'beta-pc', 'file', 'simulated', 'passed', 'manual', NOW(), NOW());`);

  const { pool } = await import('../dist/config/database.js');
  cleanup.push(() => pool.end());
  const { closeUrBackupDb } = await import('../dist/config/urbackupDb.js');
  cleanup.push(closeUrBackupDb);
  const { generateToken, credentialVersion } = await import('../dist/utils/auth.js');
  const { requireWriteAccess } = await import('../dist/middleware/auth.js');
  const { auditChanges } = await import('../dist/utils/audit.js');
  const { ensureAlertTables } = await import('../dist/services/alertRules.js');
  await ensureAlertTables();

  const app = express();
  app.use(cookieParser(), express.json());
  // Limited like the server; the limit is far above what the tests send.
  app.use('/api/', rateLimit({ windowMs: 60_000, limit: 10_000 }));
  app.use('/api/', auditChanges);
  app.use('/api/', requireWriteAccess);
  for (const [path, file] of Object.entries(ROUTES)) app.use(path, (await import(`../dist/routes/${file}.js`)).default);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  cleanup.push(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const token = (id, name, admin) => generateToken({ userId: id, username: name, isAdmin: admin, credentialVersion: credentialVersion(`h${id}`) });
  const tokens = { admin: token(1, 'root', true), ann: token(2, 'ann', false), bob: token(3, 'bob', false), nobody: token(4, 'nobody', false), gone: token(5, 'gone', false) };
  const call = async (who, method, path, body) => {
    const headers = { ...(tokens[who] ? { cookie: `auth_token=${tokens[who]}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
    const r = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    const text = Buffer.from(await r.arrayBuffer()).toString('latin1');
    let json = null;
    try { json = JSON.parse(text); } catch { /* a file */ }
    return { status: r.status, text, json };
  };
  const expect = async (path, wanted, { method = 'GET', body } = {}) => {
    for (const [who, status] of Object.entries(wanted)) {
      const r = await call(who, method, path, body);
      assert.equal(r.status, status, `${who} ${method} ${path}: got ${r.status}, expected ${status}. ${r.text.slice(0, 200)}`);
    }
  };

  await t.test('listing endpoints shows each account only its own customer', async () => {
    const seen = async (who) => (await call(who, 'GET', '/api/urbackup/clients')).json.map((c) => c.name).sort();
    assert.deepEqual(await seen('admin'), ['alpha-pc', 'beta-pc']);
    assert.deepEqual(await seen('ann'), ['alpha-pc']);
    assert.deepEqual(await seen('bob'), ['beta-pc'], 'assignments match without regard to upper and lower case');
    assert.deepEqual(await seen('nobody'), []);
    await expect('/api/urbackup/clients', { visitor: 401 });
    ub.status = [{ id: 1, name: 'alpha-pc', online: true }, { id: 2, name: 'beta-pc', online: false }];
    const versions = async (who) => (await call(who, 'GET', '/api/system-update/client-versions')).json.clients.map((c) => c.name).sort();
    assert.deepEqual([await versions('admin'), await versions('ann'), await versions('bob'), await versions('nobody')], [['alpha-pc', 'beta-pc'], ['alpha-pc'], ['beta-pc'], []]);
  });

  const file = (client, backup) => `clientId=${client}&backupId=${backup}&path=${encodeURIComponent('/docs/file.txt')}`;
  await t.test('browsing and downloading: allowed for the assigned customer, by name and by id', async () => {
    const own = { admin: 200, ann: 200, bob: 403, nobody: 403, visitor: 401 };
    await expect('/api/browse/backups?clientName=alpha-pc', own);
    await expect('/api/browse/files?clientId=1&backupId=11&path=/docs', own);
    await expect(`/api/browse/download?${file(1, 11)}`, own);
    await expect('/api/browse/download-folder?clientId=1&backupId=11&path=/docs', own);
    await expect('/api/urbackup/clients/1/backups', own);
    await expect('/api/urbackup/clients/1/image-backups/12/convert-download', own);
    assert.equal((await call('ann', 'GET', `/api/browse/download?${file(1, 11)}`)).text, 'ALPHA!');
    const listed = await call('ann', 'GET', '/api/browse/backups?clientName=alpha-pc');
    assert.equal(listed.json.backups.length, 1, 'an archived backup is listed like any other');
  });

  await t.test("another customer's backup id does not work with one's own endpoint id", async () => {
    await expect(`/api/browse/files?clientId=1&backupId=21&path=/docs`, { ann: 404 });
    await expect(`/api/browse/download?${file(1, 21)}`, { ann: 404 });
    await expect('/api/urbackup/clients/1/image-backups/22/convert-download', { ann: 404 });
  });

  await t.test('restoring is for administrators, even on an assigned endpoint', async () => {
    const body = { clientId: 1, backupId: 11, paths: ['/docs/file.txt'] };
    await expect('/api/browse/restore', { visitor: 401, ann: 403, bob: 403, nobody: 403 }, { method: 'POST', body });
    assert.equal(ub.restores.length, 0, 'UrBackup was not asked');
    await expect('/api/browse/restore', { admin: 200 }, { method: 'POST', body });
    assert.equal(ub.restores.length, 1);
  });

  await t.test('recovery reports are limited to the own customer, and drills are changed by administrators only', async () => {
    await expect('/api/recovery/report?client=alpha-pc', { admin: 200, ann: 200, bob: 404, nobody: 404, visitor: 401 });
    const runs = async (who) => (await call(who, 'GET', '/api/recovery/runs')).json.map((r) => r.id).sort();
    assert.deepEqual([await runs('admin'), await runs('ann'), await runs('bob'), await runs('nobody')], [['r1', 'r2'], ['r1'], ['r2'], []]);
    await expect('/api/recovery/runs/r2', { ann: 404, bob: 200 });
    await expect('/api/recovery/drills/d1/run', { ann: 403, visitor: 401 }, { method: 'POST' });
    const beta = (await call('bob', 'GET', '/api/recovery/report?client=beta-pc')).json;
    assert.equal(beta.summary.last_verified, null, 'a simulated run is not a verified recovery');
    assert.equal(beta.simulated.length, 1);
  });

  await t.test('customers: only the own one, and no user lists', async () => {
    const seen = async (who) => (await call(who, 'GET', '/api/customers')).json.map((c) => c.name);
    assert.deepEqual([(await seen('admin')).length, await seen('ann'), await seen('bob'), await seen('nobody')], [2, ['Alpha Ltd'], ['Beta Ltd'], []]);
    await expect('/api/customers/1/users', { ann: 403, visitor: 401 });
  });

  await t.test('administration, settings, exports and background jobs are closed to everyone else', async () => {
    const closed = { visitor: 401, ann: 403, bob: 403, nobody: 403 };
    for (const path of ['/api/audit', '/api/audit/export.csv', '/api/users', '/api/replication/settings', '/api/replication/targets', '/api/database-backup/list',
      '/api/security-center', '/api/security-center/export.json', '/api/security-center/export.json?details=1', '/api/system-update/update-log',
      '/api/system-update/metrics', '/api/server-settings', '/api/logs', '/api/groups', '/api/disk-guard', '/api/urbackup/clients/1/authkey',
      '/api/recovery/options', '/api/recovery/hypervisors', '/api/alerts/rules', '/api/urbackup/proxy/progress']) await expect(path, closed);
    for (const [method, path] of [['DELETE', '/api/urbackup/clients/1'], ['DELETE', '/api/urbackup/clients/1/backups/11'], ['POST', '/api/urbackup/backups/start'],
      ['PATCH', '/api/urbackup/clients/1/name'], ['POST', '/api/urbackup/clients/1/regenerate-key'], ['POST', '/api/urbackup/clients/1/disable'],
      ['POST', '/api/customers'], ['DELETE', '/api/customers/2'], ['POST', '/api/users'], ['DELETE', '/api/users/1'], ['POST', '/api/system-update/update'], ['POST', '/api/system-update/urbackup-package-source'],
      ['POST', '/api/security-center/recheck'], ['POST', '/api/security-center/exceptions'], ['DELETE', '/api/security-center/exceptions/x']]) {
      // A visitor's write is stopped by the session check of the route (401).
      await expect(path, { ann: 403, bob: 403, nobody: 403, visitor: 401 }, { method, body: {} });
    }
    assert.equal(sql.sql('SELECT COUNT(*) FROM customers').trim(), '2');
    assert.equal(sql.sql('SELECT COUNT(*) FROM app_users WHERE is_active = 1').trim(), '5');
  });

  await t.test('refusals are in the audit log with the account and the endpoint', async () => {
    await new Promise((r) => setTimeout(r, 200));
    const rows = sql.sql("SELECT username, details FROM audit_logs WHERE action = 'access.refused'");
    assert.match(rows, /bob\t.*endpoint not assigned to the user/);
    assert.match(rows, /ann\t.*administrators only/);
    assert.match(sql.sql("SELECT username FROM audit_logs WHERE action = 'restore-files'"), /^root/);
  });

  await t.test('moving an endpoint to another customer takes effect at once when done in St0r', async () => {
    const id = sql.sql("SELECT id FROM customer_clients WHERE client_name = 'alpha-pc'").trim();
    await expect(`/api/customers/1/clients/${id}`, { admin: 200 }, { method: 'DELETE' });
    await expect(`/api/browse/download?${file(1, 11)}`, { ann: 403 });
    await expect('/api/customers/2/clients', { admin: 201 }, { method: 'POST', body: { server_id: 1, client_name: 'alpha-pc' } });
    await expect(`/api/browse/download?${file(1, 11)}`, { ann: 403, bob: 200 });
  });

  await t.test('a deleted account loses its signed-in session', async () => {
    await expect('/api/customers', { gone: 200 });
    await expect('/api/users/5', { admin: 200 }, { method: 'DELETE' });
    await expect('/api/customers', { gone: 401 });
    await expect(`/api/browse/download?${file(1, 11)}`, { gone: 401 });
  });

  await t.test('a change made directly in the database is seen after the caches expire', { timeout: 60_000 }, async (s) => {
    sql.sql('DELETE FROM customer_users WHERE user_id = 3; UPDATE app_users SET is_active = 0 WHERE id = 4');
    await expect(`/api/browse/download?${file(2, 21)}`, { bob: 200 }); // still cached
    s.mock.timers.enable({ apis: ['Date'], now: Date.now() + 16_000 }); // past the 15 s scope and 10 s account caches
    await expect(`/api/browse/download?${file(2, 21)}`, { bob: 403 });
    await expect('/api/customers', { nobody: 401 });
  });
});
