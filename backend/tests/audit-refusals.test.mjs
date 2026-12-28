// npm run build && node --experimental-test-module-mocks --test tests/audit-refusals.test.mjs
// SEC-9: a request refused because the signed-in user lacks access is recorded in the audit log.
// Real Express, sessions, write guard, scoping and customer routes; only the databases and logger are faked.
import { test, mock, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import express from 'express';
import { rateLimit } from 'express-rate-limit';

process.env.JWT_SECRET ||= 'audit-refusals-test-secret-0123456789abcdef';
const stored = [];
const users = {
  1: { id: 1, username: 'admin', is_admin: 1, password_hash: 'h1', must_change_password: 0 },
  2: { id: 2, username: 'viewer', is_admin: 0, password_hash: 'h2', must_change_password: 0 },
  3: { id: 3, username: 'newcomer', is_admin: 0, password_hash: 'h3', must_change_password: 1 },
};
const clients = { 7: 'pc-own', 8: 'pc-other' };
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/models/user.js', { namedExports: { findUserById: async (id) => users[id] ?? null } });
mock.module('../dist/services/auditLog.js', { namedExports: { recordAudit: async (e) => { stored.push(e); } } });
const query = async () => [{ customer_id: 5, client_name: 'pc-own' }];
mock.module('../dist/config/database.js', { namedExports: { query, pool: { query: async () => [[]] } } });
mock.module('../dist/config/urbackupDb.js', { namedExports: {
  getUrBackupDb: async () => ({ get: async (_sql, id) => (clients[id] ? { name: clients[id] } : undefined) }),
  openUrBackupSettingsDbReadWrite() { throw new Error('unused'); }, openUrBackupSettingsDbReadOnly() { throw new Error('unused'); },
  openUrBackupDbReadWrite() { throw new Error('unused'); },
} });

const { authenticate, requireAdmin, requireWriteAccess } = await import('../dist/middleware/auth.js');
const { assertClientAccess } = await import('../dist/middleware/scope.js');
const { generateToken, credentialVersion } = await import('../dist/utils/auth.js');
const { audit, auditChanges, REFUSAL_WINDOW_MS } = await import('../dist/utils/audit.js');
const customers = (await import('../dist/routes/customers.js')).default;

let server, base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/', rateLimit({ windowMs: 60_000, limit: 1000 })); // before the audit hook, as in server.ts
  app.use('/api/', auditChanges);
  app.use('/api/', requireWriteAccess);
  app.use('/api/customers', customers);
  app.get('/api/users', authenticate, requireAdmin, (_q, r) => r.json([]));
  app.put('/api/users/:id', authenticate, requireAdmin, (_q, r) => r.json({}));
  app.get('/api/client/:id', authenticate, async (q, r) => { if (await assertClientAccess(q, r, { id: q.params.id })) r.json({}); });
  app.get('/api/not-a-refusal', authenticate, (q, r) => { q.refusal = false; r.status(403).json({}); });
  app.get('/api/unmarked', authenticate, (_q, r) => { r.status(403).json({}); });
  app.get('/api/recorded', authenticate, (q, r) => { audit(q, 'own.event', {}); r.status(403).json({}); });
  app.get('/api/odd', authenticate, (q, r) => {
    q.refusal = { reason: 'odd', clientId: { toString: 1 }, client: ['x'], path: 'f'.repeat(9000) };
    r.status(403).json({});
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
// Move past the repeat window, so tests do not affect each other.
let clock = Date.now();
const realNow = Date.now;
after(() => { Date.now = realNow; });
beforeEach(() => { stored.length = 0; clock += REFUSAL_WINDOW_MS + 1; Date.now = () => clock; });

const token = (id) => generateToken({ userId: id, username: users[id].username, isAdmin: !!users[id].is_admin, credentialVersion: credentialVersion(users[id].password_hash) });
async function call(id, path, method = 'GET', body) {
  const headers = { 'content-type': 'application/json' };
  if (id) headers.authorization = `Bearer ${token(id)}`;
  const r = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
  await r.text();
  await new Promise((done) => setImmediate(done));
  return r.status;
}

test('a write by a read-only account is recorded with who, what, why and from where', async () => {
  assert.equal(await call(2, '/api/users/5?token=in-query', 'PUT', { password: 'in-body' }), 403);
  assert.equal(stored.length, 1);
  const [e] = stored;
  assert.deepEqual([e.userId, e.username, e.action, e.entityType, e.entityId], [2, 'viewer', 'access.refused', 'api', '/api/users/5']);
  assert.match(e.ip, /127\.0\.0\.1/);
  assert.deepEqual(e.details, { method: 'PUT', path: '/api/users/5', status: 403, reason: 'read-only account' });
  assert.doesNotMatch(JSON.stringify(e), /in-query|in-body/);
});

test('administrator-only pages, other endpoints and other customers are recorded', async () => {
  assert.equal(await call(2, '/api/users'), 403);
  assert.equal(await call(2, '/api/client/8'), 403);
  assert.equal(await call(2, '/api/customers/9/clients'), 403);
  assert.equal(await call(2, '/api/customers/by-client/1/pc-other'), 403);
  assert.deepEqual(stored.map((e) => e.details.reason), ['administrators only', 'endpoint not assigned to the user',
    'customer not assigned to the user', 'endpoint not assigned to the user']);
  assert.deepEqual([stored[1].entityType, stored[1].entityId, stored[1].details.client], ['client', '8', 'pc-other']);
  assert.equal(stored[3].details.client, 'pc-other');
});

test('an account that must change its password first is named', async () => {
  assert.equal(await call(3, '/api/users'), 403);
  assert.deepEqual(stored.map((e) => [e.username, e.details.reason]), [['newcomer', 'password change required']]);
});

test('allowed requests, missing sessions and other uses of 403 are not refusals', async () => {
  assert.equal(await call(2, '/api/client/7'), 200);
  assert.equal(await call(1, '/api/users'), 200);
  assert.equal(await call(null, '/api/users'), 401);
  assert.equal(await call(2, '/api/not-a-refusal'), 403);
  assert.deepEqual(stored, []);
  assert.equal(await call(1, '/api/users/5', 'PUT', {}), 200);
  assert.deepEqual(stored.map((e) => e.action), ['api.put']);
});

test('a refusal without a stated reason is still recorded, and one already audited is not repeated', async () => {
  await call(2, '/api/unmarked');
  await call(2, '/api/recorded');
  assert.deepEqual(stored.map((e) => e.action), ['access.refused', 'own.event']);
});

test('values taken from the request are bounded and cannot break the server', async () => {
  assert.equal(await call(2, '/api/odd'), 403);
  assert.equal(stored[0].details.clientId, undefined);
  assert.equal(stored[0].details.client, undefined);
  assert.equal(stored[0].details.file.length, 500);
});

test('an identical refusal is recorded once per window; a different target or user is not suppressed', async () => {
  for (let i = 0; i < 5; i++) await call(2, '/api/client/8');
  assert.equal(stored.length, 1);
  await call(2, '/api/client/9');
  await call(3, '/api/client/8');
  assert.equal(stored.length, 3);
  clock += REFUSAL_WINDOW_MS - 1;
  await call(2, '/api/client/8');
  assert.equal(stored.length, 3);
  clock += 1;
  await call(2, '/api/client/8');
  assert.equal(stored.length, 4);
});

test('the server audits before the write guard, which answers some refusals itself', () => {
  const src = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8');
  const at = (s) => { const i = src.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.ok(at("app.use('/api/', auditChanges)") < at("app.use('/api/', requireWriteAccess)"));
  assert.ok(at("app.use('/api/', requireWriteAccess)") < at("app.use('/api/auth', authRoutes)"));
});

test('the write guard records the route without installer or recovery credentials', async () => {
  for (const route of ['agent-install', 'AGENT-package', 'recovery/artifacts']) {
    const path = '/api/' + route;
    for (const suffix of ['first-value', 'second-value']) {
      assert.equal(await call(2, path + '/' + suffix + '/private-file?query=value', 'POST'), 403);
    }
    const event = stored.at(-1);
    assert.equal(event.action, 'access.refused');
    assert.equal(event.details.path, path + '/[redacted]');
    assert.equal(event.entityId, event.details.path);
  }
  assert.equal(stored.length, 3);
  assert.doesNotMatch(JSON.stringify(stored), /first-value|second-value|private-file|query=value/);
});
