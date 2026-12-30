// npm run build && node --experimental-test-module-mocks --test tests/client-versions.test.mjs
// GET /api/system-update/client-versions over HTTP: the endpoint list follows the customer assignments like every other
// list. The session check, the customer scope, the route and the controller are real; the databases are mocked and
// UrBackup is a throwaway HTTP server.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)));
const urbackup = createServer((req, res) => {
  const action = new URL(req.url, 'http://x').searchParams.get('a');
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(action === 'login' ? { success: true, session: 's' }
    : { status: [{ id: 1, name: 'alpha-pc', online: true, client_version_string: '2.5.32' }, { id: 2, name: 'beta-pc', online: false }] }));
});
process.env.URBACKUP_API_URL = `${await listen(urbackup)}/x`;
process.env.JWT_SECRET = 'client-versions-test-secret-0123456789abcdef';

const accounts = { 1: { username: 'root', is_admin: 1 }, 2: { username: 'ann', is_admin: 0 }, 3: { username: 'bob', is_admin: 0 }, 4: { username: 'nobody', is_admin: 0 } };
const assignments = { 2: [{ customer_id: 1, client_name: 'alpha-pc' }], 3: [{ customer_id: 2, client_name: 'Beta-PC' }] };
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/config/database.js', { namedExports: { pool: {}, query: async (sql, params = []) => {
  if (/customer/.test(sql)) return assignments[params[0]] ?? [];
  if (/app_users/.test(sql)) return accounts[params[0]] ? [{ id: params[0], is_active: 1, password_hash: `h${params[0]}`, ...accounts[params[0]] }] : [];
  return [];
} } });

const { generateToken, credentialVersion } = await import('../dist/utils/auth.js');
const app = express();
app.use(cookieParser());
app.use('/api/system-update', (await import('../dist/routes/system.js')).default);
const server = createServer(app);
const base = await listen(server);
after(() => { server.close(); urbackup.close(); });

const names = async (id) => {
  const token = generateToken({ userId: id, username: accounts[id].username, isAdmin: !!accounts[id].is_admin, credentialVersion: credentialVersion(`h${id}`) });
  const r = await fetch(`${base}/api/system-update/client-versions`, { headers: { cookie: `auth_token=${token}` } });
  assert.equal(r.status, 200);
  return (await r.json()).clients.map((c) => c.name);
};

test('client versions: administrators see every endpoint, others only those of their customers', async () => {
  assert.deepEqual(await names(1), ['alpha-pc', 'beta-pc']);
  assert.deepEqual(await names(2), ['alpha-pc']);
  assert.deepEqual(await names(3), ['beta-pc'], 'assignments match without regard to upper and lower case');
  assert.deepEqual(await names(4), []);
});

test('client versions: no answer without a session', async () => {
  assert.equal((await fetch(`${base}/api/system-update/client-versions`)).status, 401);
});
