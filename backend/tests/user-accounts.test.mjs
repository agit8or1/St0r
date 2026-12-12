// npm run build && node --experimental-test-module-mocks --test tests/user-accounts.test.mjs
// Accounts are created, renamed and deleted through the real users router against a throwaway MariaDB with
// the installer's schema and migrations (skipped when MariaDB is not installed; ST0R_REQUIRE_MARIADB=1 makes
// that a failure). Deleted accounts stay in app_users (inactive) so the audit log keeps naming them, and their
// username and email stay unique: reusing one must be a clear 409, not a 500.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';

const db = { query: null };
mock.module('../dist/config/database.js', { namedExports: { query: (sql, params) => db.query(sql, params), pool: {} } });
const errors = [];
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, debug() {}, error: (...a) => errors.push(a.join(' ')) } } });
process.env.JWT_SECRET ||= 'user-accounts-test-secret-0123456789abcdef';
const realAuth = await import('../dist/middleware/auth.js');
mock.module('../dist/middleware/auth.js', { namedExports: {
  ...realAuth,
  authenticate: (req, _res, next) => { req.user = { userId: 1, username: 'admin', isAdmin: true }; next(); },
} });

const repo = join(import.meta.dirname, '..', '..');
const noMaria = !existsSync('/usr/sbin/mariadbd') || !existsSync('/usr/bin/mariadb-install-db') || !existsSync('/usr/bin/mariadb') ? 'MariaDB server not installed' : false;
if (noMaria && process.env.ST0R_REQUIRE_MARIADB === '1') throw new Error('ST0R_REQUIRE_MARIADB=1 but MariaDB is not installed');

test('a deleted account\'s username and email cannot be reused, and the error says why', { skip: noMaria }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stor-users-'));
  const port = await new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  // --tmpdir: mariadbd deletes every #sql* file in its tmpdir when it starts, so with the default /tmp a test
  // starting its server would delete the temp tables of another test's mariadb-install-db mid-bootstrap.
  execFileSync('mariadb-install-db', ['--no-defaults', `--datadir=${join(dir, 'data')}`, `--tmpdir=${dir}`, '--auth-root-authentication-method=normal', '--skip-test-db'], { stdio: 'pipe' });
  const d = spawn('mariadbd', ['--no-defaults', `--datadir=${join(dir, 'data')}`, `--tmpdir=${dir}`, `--socket=${join(dir, 'sock')}`, '--bind-address=127.0.0.1',
    `--port=${port}`, '--skip-grant-tables', `--pid-file=${join(dir, 'pid')}`, '--skip-log-bin'], { stdio: 'ignore' });
  let server;
  after(async () => {
    server?.close();
    if (d.exitCode === null) { d.kill(); await new Promise((r) => d.once('exit', r)); }
    rmSync(dir, { recursive: true, force: true });
  });
  const cli = (input, name = 'urbackup_gui') => execFileSync('mariadb', ['--no-defaults', '-h127.0.0.1', `-P${port}`, '-utest', '-ptest', name], { input, encoding: 'utf-8' });
  for (let i = 0; i < 100; i++) {
    try { execFileSync('mariadb', ['--no-defaults', '-h127.0.0.1', `-P${port}`, '-e', 'SELECT 1'], { stdio: 'ignore' }); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  cli('CREATE DATABASE urbackup_gui', 'mysql');
  cli(readFileSync(join(repo, 'database/init/01_schema.sql')));
  for (const f of readdirSync(join(repo, 'database/migrations')).filter((n) => /^\d{3}_.*\.sql$/.test(n)).sort()) {
    cli(readFileSync(join(repo, 'database/migrations', f)));
  }
  cli("INSERT INTO app_users (id, username, email, password_hash, is_admin) VALUES (1, 'admin', 'admin@example.invalid', 'x', 1)");

  const mysql2 = (await import('mysql2/promise')).default;
  const conn = await mysql2.createConnection({ host: '127.0.0.1', port, user: 'test', password: 'test', database: 'urbackup_gui' });
  after(() => conn.end());
  db.query = async (sql, params) => (await conn.query(sql, params))[0];

  const app = express();
  app.use(express.json());
  app.use('/api/users', (await import('../dist/routes/users.js')).default);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };

  const bob = await call('POST', '/api/users', { username: 'bob', email: 'bob@example.invalid', password: 'a-long-password-1', isAdmin: false });
  assert.equal(bob.status, 201);
  assert.equal((await call('POST', '/api/users', { username: 'bob', password: 'a-long-password-2' })).status, 409, 'an active name is refused');
  assert.equal((await call('DELETE', `/api/users/${bob.body.userId}`)).status, 200);
  assert.deepEqual((await call('GET', '/api/users')).body.map((u) => u.username), ['admin'], 'bob is no longer listed');
  assert.equal(cli("SELECT is_active FROM app_users WHERE username = 'bob'").trim().split('\n')[1], '0', 'but kept, inactive');

  const again = await call('POST', '/api/users', { username: 'bob', email: 'bob2@example.invalid', password: 'a-long-password-3' });
  assert.equal(again.status, 409);
  assert.match(again.body.error, /^That username belongs to another account, possibly a deleted one/);

  const sameEmail = await call('POST', '/api/users', { username: 'robert', email: 'bob@example.invalid', password: 'a-long-password-4' });
  assert.equal(sameEmail.status, 409);
  assert.match(sameEmail.body.error, /^That email address belongs to another account/);

  const carol = await call('POST', '/api/users', { username: 'carol', email: 'carol@example.invalid', password: 'a-long-password-5' });
  assert.equal(carol.status, 201);
  const rename = await call('PUT', `/api/users/${carol.body.userId}`, { username: 'bob' });
  assert.equal(rename.status, 409, 'renaming to a deleted account\'s name is refused too');
  assert.match(rename.body.error, /That username belongs to another account/);
  assert.deepEqual(errors, [], 'nothing was logged as a server error');
});
