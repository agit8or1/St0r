// npm run build && node --experimental-test-module-mocks --test tests/connect-admin.test.mjs
// INTG-5: the Connected Applications admin API. Administrators only; approvals need a fresh re-authentication
// (password, and the 2FA code when 2FA is on); responses never carry a key, token, code hash or request JWS.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { startMariaDb, mariadbMissing } from './fixtures/throwaway-mariadb.mjs';

const dir = mkdtempSync(join(tmpdir(), 'st0r-connect-admin-'));
let db, server, pool;
after(async () => {
  server?.close();
  await pool?.end();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
});

test('admin API: re-authentication gates approvals; nothing secret is returned', { skip: mariadbMissing }, async () => {
  db = await startMariaDb(join(dir, 'db'));
  Object.assign(process.env, db.env, { JWT_SECRET: 'connect-admin-test-secret-0123456789abcdef' });
  const { hashPassword } = await import('../dist/utils/auth.js');
  db.sql(`INSERT INTO app_users (id, username, email, password_hash, is_admin, is_active) VALUES
    (10, 'connect-admin', 'a@example.test', '${await hashPassword('correct horse battery')}', 1, 1),
    (11, 'viewer', 'v@example.test', '${await hashPassword('viewer password 123')}', 0, 1)`);
  const { requireAdmin } = await import('../dist/middleware/auth.js');
  mock.module('../dist/middleware/auth.js', { namedExports: {
    requireAdmin, authenticate: (req, _res, next) => { req.user = JSON.parse(req.headers['x-test-user']); next(); },
  } });
  const { pool: appPool } = await import('../dist/config/database.js');
  pool = appPool;
  const { ConnectHost } = await import('../dist/connect/host.js');
  const { connectSecrets } = await import('../dist/connect/keys.js');
  const { connectAdmin } = await import('../dist/connect/routes.js');
  const host = await new ConnectHost({ pool, publicUrl: 'https://st0r.example.test', secrets: connectSecrets('cd'.repeat(32)), appVersion: 't', allowedPeers: ['clientst0r'] }).init();
  const app = express();
  app.use(express.json());
  app.use('/api/connect', connectAdmin({ config: { enabled: true, requested: true, problems: [], publicUrl: host.base, kit: null }, host: () => host }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api/connect`;
  const admin = { userId: 10, username: 'connect-admin', isAdmin: true };
  const viewer = { userId: 11, username: 'viewer', isAdmin: false };
  const call = (method, path, user, body) => fetch(base + path, { method, headers: { 'x-test-user': JSON.stringify(user), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

  assert.equal((await call('GET', '/connections', viewer)).status, 403);
  assert.equal((await call('POST', '/invitations', viewer, { name: 'x' })).status, 403);

  const noReauth = await call('POST', '/invitations', admin, { name: 'Hub' });
  assert.equal(noReauth.status, 403);
  assert.equal((await noReauth.json()).error, 'reauthentication_required');

  const wrong = await call('POST', '/reauth', admin, { password: 'wrong' });
  assert.equal(wrong.status, 401);
  // A viewer's correct password does not count: re-authentication is for administrators.
  assert.equal((await call('POST', '/reauth', { ...viewer, isAdmin: true }, { password: 'viewer password 123' })).status, 401);
  assert.equal((await call('POST', '/reauth', admin, { password: 'correct horse battery' })).status, 200);

  const inv = await call('POST', '/invitations', admin, { name: 'Hub one' });
  assert.equal(inv.status, 200);
  const { code, expiresAt } = await inv.json();
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
  assert.ok(expiresAt > Date.now() / 1000);
  // Stored only as an HMAC.
  assert.doesNotMatch(db.sql('SELECT code_hash FROM connect_invitation'), new RegExp(code.replace('-', '')));

  // An over-long hub address is refused before anything parses it (the SDK's trailing-slash regex is quadratic).
  const started = Date.now();
  const long = await call('POST', '/connections', admin, { name: 'Hub', base: 'https://hub.example.test' + '/'.repeat(50_000), code: 'AAAAA-AAAAA' });
  assert.equal(long.status, 400);
  assert.equal((await long.json()).error, 'invalid_request');
  assert.ok(Date.now() - started < 2000);

  // An expired re-authentication is refused again.
  db.sql('UPDATE connect_admin_reauth SET reauth_at = reauth_at - 301');
  assert.equal((await call('POST', '/invitations', admin, { name: 'Hub two' })).status, 403);

  // Bad input answers 4xx with a reason, never 500.
  const bad = await call('POST', '/connections/not-a-uuid/test', admin);
  assert.equal(bad.status, 404);
  const killed = await call('POST', '/kill-switch', admin, { engaged: true });
  assert.equal(killed.status, 200);
  assert.equal((await call('POST', '/kill-switch', admin, { engaged: false })).status, 403, 'release needs re-authentication');

  const list = await (await call('GET', '/connections', admin)).json();
  const audit = await (await call('GET', '/audit', admin)).json();
  const text = JSON.stringify([list, audit]);
  assert.doesNotMatch(text, /private_key|a8ck1\.|code_hash|request_jws|eyJ/);
  assert.ok(audit.entries.some((e) => e.record.op === 'admin.reauth' && e.record.result === 'denied'));
  const verify = await (await call('GET', '/audit/verify', admin)).json();
  assert.equal(verify.firstBad, null);
});
