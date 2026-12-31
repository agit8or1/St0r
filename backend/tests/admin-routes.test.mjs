// npm run build && node --experimental-test-module-mocks --test tests/admin-routes.test.mjs
// SEC-7: alert rules, St0r settings and server metrics are administrator-only. Requests
// run through the real routers; only authentication and the data behind them are faked.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

mock.module('../dist/config/database.js', { namedExports: { query: async () => [], pool: {} } });
process.env.JWT_SECRET ||= 'admin-routes-test-secret-0123456789abcdef';
const { requireAdmin } = await import('../dist/middleware/auth.js');
mock.module('../dist/middleware/auth.js', { namedExports: {
  requireAdmin,
  // The test sends the account in a header; the real check behind it is requireAdmin.
  authenticate: (req, _res, next) => { req.user = JSON.parse(req.headers['x-test-user']); next(); },
} });
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
const helper = { calls: [], fail: null };
mock.module('../dist/utils/privileged.js', { namedExports: {
  runHelper: async (...args) => { helper.calls.push(args.slice(0, 2)); if (helper.fail) throw new Error(helper.fail); return { stdout: '', stderr: '' }; },
  helperInstalled: () => true, HELPER: '', HelperMissingError: class extends Error {},
} });
mock.module('../dist/services/alertRules.js', { namedExports: {
  getAlertRules: async () => [{ type: 'storage_low', threshold: 90 }],
  updateAlertRule: async () => ({}), validateRuleUpdate: () => null, getActiveAlerts: async () => [], notify: async () => [],
} });
mock.module('../dist/controllers/settings.js', { namedExports: {
  getSettings: (_req, res) => res.json({ urbackupServerPort: '55414' }), updateSettings: (_req, res) => res.json({}),
} });
mock.module('../dist/controllers/system.js', { namedExports: Object.fromEntries([
  'triggerUpdate', 'getUpdateLog', 'getSystemMetrics', 'getUrBackupServerVersion', 'triggerUrBackupServerUpdate',
  'getUrBackupUpdateLog', 'getUrBackupClientVersions',
].map((n) => [n, (_req, res) => res.json({ handler: n })])) });

const app = express();
app.use('/api/alerts', (await import('../dist/routes/alerts.js')).default);
app.use('/api/settings', (await import('../dist/routes/settings.js')).default);
app.use('/api/system-update', (await import('../dist/routes/system.js')).default);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const admin = { userId: 1, username: 'admin', isAdmin: true };
const viewer = { userId: 2, username: 'viewer', isAdmin: false };
const get = (path, user) => fetch(base + path, { headers: { 'x-test-user': JSON.stringify(user) } });

for (const path of ['/api/alerts/rules', '/api/settings', '/api/system-update/metrics']) {
  test(`${path} is refused to non-administrators`, async () => {
    const res = await get(path, viewer);
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'Admin access required' });
  });
  test(`${path} still answers administrators`, async () => {
    assert.equal((await get(path, admin)).status, 200);
  });
}

test('only an administrator can add UrBackup\'s package source, and nothing from the request reaches the helper', async () => {
  const add = (user) => fetch(`${base}/api/system-update/urbackup-package-source`, { method: 'POST', body: '{"url":"https://evil.invalid"}',
    headers: { 'x-test-user': JSON.stringify(user), 'content-type': 'application/json' } });
  assert.equal((await add(viewer)).status, 403);
  assert.deepEqual(helper.calls, []);
  const ok = await add(admin);
  assert.equal(ok.status, 200);
  assert.match((await ok.json()).packageSource, /^(configured|available|none|unknown)$/);
  assert.deepEqual(helper.calls, [['urbackup-add-source', []]]);
  helper.fail = "urbackup-add-source: st0r-helper: UrBackup's package source could not be added";
  const failed = await add(admin);
  assert.equal(failed.status, 500);
  assert.match((await failed.json()).error, /could not be added/);
});
