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
  assert.equal(wrong.status, 403, 'never 401: the web client would sign the administrator out');
  assert.equal((await wrong.json()).error, 'reauthentication_failed');
  // A viewer's correct password does not count: re-authentication is for administrators.
  assert.equal((await call('POST', '/reauth', { ...viewer, isAdmin: true }, { password: 'viewer password 123' })).status, 403);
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
  // Customer-directory decisions and selections need it too, checked before anything else.
  const someId = '00000000-0000-4000-8000-000000000000';
  for (const [m, path, body] of [['POST', `/connections/${someId}/directory/apply`, { decisions: [] }], ['PUT', `/connections/${someId}/directory/export`, { customer_ids: [] }],
    ['PUT', `/connections/${someId}/directory/auto-rename`, { enabled: true }], ['DELETE', `/connections/${someId}/directory/links/1`],
    ['PUT', `/connections/${someId}/routes`, { out: [] }]]) {
    const r = await call(m, path, admin, body);
    assert.equal(r.status, 403, `${m} ${path}`);
    assert.equal((await r.json()).error, 'reauthentication_required');
  }
  assert.equal((await call('GET', `/connections/${someId}/directory`, viewer)).status, 403);
  assert.equal((await call('GET', `/connections/${someId}/directory`, admin)).status, 404);
  for (const [m, path] of [['GET', 'status'], ['GET', 'routes'], ['POST', 'outbox/retry'], ['POST', 'sync']]) {
    assert.equal((await call(m, `/connections/${someId}/${path}`, viewer)).status, 403, path);
    assert.equal((await call(m, `/connections/${someId}/${path}`, admin)).status, 404, path);
  }

  // Bad input answers 4xx with a reason, never 500.
  const bad = await call('POST', '/connections/not-a-uuid/test', admin);
  assert.equal(bad.status, 404);
  const killed = await call('POST', '/kill-switch', admin, { engaged: true });
  assert.equal(killed.status, 200);
  assert.equal((await call('POST', '/kill-switch', admin, { engaged: false })).status, 403, 'release needs re-authentication');
  // The shell command (for operators without the web interface): status, release, engage, all audited as "cli".
  const { runCli } = await import('../dist/connect/cli.js');
  const said = [];
  assert.equal(await runCli(['kill-switch', 'status'], pool, (s) => said.push(s)), 0);
  assert.match(said.at(-1), /ENGAGED/);
  assert.equal(await runCli(['kill-switch', 'off'], pool, (s) => said.push(s)), 0);
  assert.match(said.at(-1), /released/);
  assert.equal(await runCli(['kill-switch', 'on'], pool, (s) => said.push(s)), 0);
  assert.match(said.at(-1), /ENGAGED; active connections: 0/);
  assert.equal(await runCli(['kill-switch', 'maybe'], pool, (s) => said.push(s)), 2);

  const list = await (await call('GET', '/connections', admin)).json();
  const audit = await (await call('GET', '/audit', admin)).json();
  const text = JSON.stringify([list, audit]);
  assert.doesNotMatch(text, /private_key|a8ck1\.|code_hash|request_jws|eyJ/);
  assert.ok(audit.entries.some((e) => e.record.op === 'admin.reauth' && e.record.result === 'denied'));
  assert.ok(audit.entries.some((e) => e.record.op === 'kill_switch.release' && e.record.actor === 'cli'));
  const verify = await (await call('GET', '/audit/verify', admin)).json();
  assert.equal(verify.firstBad, null);
});

test('startup: the runtime advertises only implemented extensions; a bad setup leaves Connect off with the reason', { skip: mariadbMissing }, async () => {
  const { createRuntime } = await import('../dist/connect/runtime.js');
  const kit = { allowed_peers: ['clientst0r'], candidate_extensions: { 'customer-directory': [1], 'st0r-clientst0r': [1] } };
  const good = createRuntime({ requested: true, enabled: true, publicUrl: 'https://st0r.example.test', kit, problems: [] });
  await good.start({ pool, appVersion: 't', env: { APP_SECRET_KEY: 'ef'.repeat(32) } });
  const host = good.host();
  assert.ok(host);
  assert.deepEqual(host.extensions, { 'customer-directory': [1], 'st0r-clientst0r': [1] });
  assert.ok(host.resources.has('GET /connect/v1/customer-directory'));
  assert.deepEqual(host.inboundEvents, ['clientst0r.ticket.status']);
  assert.ok(host.eventHandlers.has('clientst0r.ticket.status'));
  assert.ok(host.profiles?.profiles['st0r-clientst0r/1'], 'the pinned catalog is loaded');
  // A kit that does not list an extension as a candidate never gets it advertised.
  const narrow = createRuntime({ requested: true, enabled: true, publicUrl: 'https://st0r.example.test', kit: { ...kit, candidate_extensions: { 'customer-directory': [1] } }, problems: [] });
  await narrow.start({ pool, appVersion: 't', env: { APP_SECRET_KEY: 'ef'.repeat(32) } });
  assert.deepEqual(narrow.host().extensions, { 'customer-directory': [1] });
  assert.deepEqual(narrow.host().inboundEvents, []);
  assert.ok(host.catalog().asList().some((s) => s.scope === 'customers:discover'));

  const bad = createRuntime({ requested: true, enabled: true, publicUrl: 'https://st0r.example.test', kit, problems: [] });
  await bad.start({ pool, appVersion: 't', env: {} });
  assert.equal(bad.host(), null);
  assert.equal(bad.config.enabled, false);
  assert.equal(bad.config.problems.length, 1);
});
