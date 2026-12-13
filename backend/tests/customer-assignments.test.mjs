// npm run build && node --experimental-test-module-mocks tests/customer-assignments.test.mjs
// GET /api/customers/by-client/:serverId returns every endpoint's customer assignment in one query
// (PERF-1: the Endpoints page made one request per endpoint), and a customer-scoped account only gets
// the endpoints it may see. Database and authentication are mocked; scope.js and the route are real.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';

const assignments = [
  { id: 1, server_id: 1, customer_id: 5, client_name: 'clientA', customer_name: 'Acme' },
  { id: 2, server_id: 1, customer_id: 6, client_name: 'clientB', customer_name: 'Globex' },
];
const poolCalls = [];
let currentUser = { userId: 1, username: 'admin', isAdmin: true };

mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/utils/audit.js', { namedExports: { audit() {} } });
mock.module('../dist/config/database.js', { namedExports: {
  pool: { query: async (sql, params) => { poolCalls.push({ sql, params }); return [assignments.filter((a) => a.server_id === Number(params[0]))]; } },
  // scope.js: user 10 belongs to customer 5, which owns clientA.
  query: async (_sql, params) => (params[0] === 10 ? [{ customer_id: 5, client_name: 'clientA' }] : []),
} });
mock.module('../dist/config/urbackupDb.js', { namedExports: { getUrBackupDb: async () => ({}) } });
mock.module('../dist/middleware/auth.js', { namedExports: {
  authenticate: (req, _res, next) => { req.user = currentUser; next(); },
  requireAdmin: (_req, _res, next) => next(),
} });

const { default: express } = await import('express');
const { default: customers } = await import('../dist/routes/customers.js');
const app = express();
app.use('/api/customers', customers);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
after(() => server.close());
const get = async (path) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
  return { status: r.status, body: await r.json() };
};

test('an administrator gets every assignment on the server from one query', async () => {
  currentUser = { userId: 1, username: 'admin', isAdmin: true };
  poolCalls.length = 0;
  const r = await get('/api/customers/by-client/1');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.map((a) => a.client_name), ['clientA', 'clientB']);
  assert.equal(poolCalls.length, 1, 'one query for all endpoints');
  assert.deepEqual(poolCalls[0].params, ['1']);
});

test('a customer-scoped account only gets its own endpoints', async () => {
  currentUser = { userId: 10, username: 'tech-a', isAdmin: false };
  const r = await get('/api/customers/by-client/1');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.map((a) => a.client_name), ['clientA']);
});

test('an account with no customer gets nothing', async () => {
  currentUser = { userId: 11, username: 'nobody', isAdmin: false };
  const r = await get('/api/customers/by-client/1');
  assert.deepEqual(r.body, []);
});

test('the single-endpoint lookup still answers', async () => {
  currentUser = { userId: 1, username: 'admin', isAdmin: true };
  const r = await get('/api/customers/by-client/1/clientA');
  assert.equal(r.status, 200);
});
