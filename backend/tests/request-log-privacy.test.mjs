// Capture the arguments before Winston formats them, including secondary error objects.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const entries = [];
const record = (...args) => entries.push(args);
const marker = 'user-marker\r\nforged-line\u2028new-line';
const code = '934165';
const secret = 'private-seed';
let stored, failStore, queryFailure, valid;
const queries = [];
const pool = { async query(sql, params) {
  queries.push({ sql, params });
  if (queryFailure) throw new Error(marker);
  if (sql.startsWith('SELECT')) return [[{ totp_secret: secret }]];
  return [];
} };
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info: record, error: record, warn: record } } });
mock.module('../dist/config/database.js', { namedExports: { pool, query: pool.query } });
mock.module('../dist/config/urbackupDb.js', { namedExports: { getUrBackupDb() { throw new Error('unexpected lookup'); } } });
mock.module('../dist/services/auditLog.js', { namedExports: { async recordAudit(event) {
  stored = event;
  if (failStore) throw new Error('private-database-error');
} } });
mock.module('../dist/utils/totp.js', { namedExports: {
  generateTotpSecret() { throw new Error('unexpected setup'); },
  verifyTotp(key, token) { return valid && key === secret && token === code; },
} });
const { verify2FA } = await import('../dist/controllers/twofa.js');
const { assertClientAccess } = await import('../dist/middleware/scope.js');
const { audit } = await import('../dist/utils/audit.js');
const response = () => ({
  statusCode: 200,
  status(value) { this.statusCode = value; return this; },
  json(value) { this.body = value; },
});

test('verification never logs the code prefix, identity, secret or database exception', async () => {
  for (const status of [200, 400, 500]) {
    entries.length = 0;
    queryFailure = status === 500;
    valid = status === 200;
    const res = response();
    await verify2FA({ user: { userId: 876543 }, body: { token: code } }, res);
    assert.equal(res.statusCode, status);
    assert.ok(entries.length);
    const text = inspect(entries, { depth: null });
    for (const part of [code.slice(0, 2), '876543', secret, 'user-marker', 'forged-line']) assert.ok(!text.includes(part));
  }
});

test('missing identity and malformed verification codes never reach the database', async () => {
  queries.length = 0;
  queryFailure = false;
  valid = true;
  const anonymous = response();
  await verify2FA({ body: { token: code } }, anonymous);
  assert.equal(anonymous.statusCode, 401);
  for (const token of [undefined, [code], Number(code), {}, '', '12345', '1234567', '12345x', '123\n456']) {
    const res = response();
    await verify2FA({ user: { userId: 14 }, body: { token } }, res);
    assert.equal(res.statusCode, 400);
  }
  assert.equal(queries.length, 0);
});

test('a correctly formatted but unverified code cannot enable 2FA', async () => {
  queries.length = 0;
  valid = false;
  queryFailure = false;
  const res = response();
  await verify2FA({ user: { userId: 14 }, body: { token: code, userId: 15 } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(queries.length, 1);
  assert.match(queries[0].sql, /^SELECT/);
  assert.deepEqual(queries[0].params, [14]);
});

test('a verified code enables only the authenticated account', async () => {
  queries.length = 0;
  valid = true;
  queryFailure = false;
  const res = response();
  await verify2FA({ user: { userId: 14 }, body: { token: ' ' + code + ' ', userId: 15 } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(queries.length, 2);
  assert.match(queries[1].sql, /^UPDATE/);
  assert.deepEqual(queries.map(q => q.params), [[14], [14]]);
});

test('a scope denial logs the decision without names or client identifiers', async () => {
  entries.length = 0;
  const req = { user: { username: marker }, scope: { clientNames: new Set() } };
  const res = response();
  assert.equal(await assertClientAccess(req, res, { name: marker }), false);
  assert.equal(res.statusCode, 403);
  assert.match(inspect(entries), /outside assigned customers/);
  assert.doesNotMatch(inspect(entries), /user-marker|forged-line/);
});

test('audit fallback stays on one line and the stored event retains its original data', async () => {
  for (const failure of [false, true]) {
    entries.length = 0;
    failStore = failure;
    const req = { user: { userId: 14, username: marker }, ip: '192.0.2.1' };
    const details = { file: marker, ['key' + marker]: 'a="b"\u0085\u2029\x1b[31m' };
    audit(req, 'download-file', details);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(req.auditRecorded, true);
    assert.equal(stored.username, marker);
    assert.equal(stored.details.file, marker);
    assert.equal(stored.entityId, marker);
    assert.equal(entries.length, failure ? 2 : 1);
    assert.ok(entries[0][0].startsWith('[audit] '));
    assert.deepEqual(JSON.parse(entries[0][0].slice('[audit] '.length)), stored);
    assert.deepEqual(stored.details, details);
    for (const args of entries) {
      assert.equal(args.length, 1);
      assert.doesNotMatch(args[0], /[\r\n\u0085\u2028\u2029]|private-database-error/);
    }
  }
});

test('audit storage errors identify safe actions without echoing arbitrary text', async () => {
  failStore = true;
  try {
    for (const [action, label] of [['download-file', 'download-file'], ['auth.login-failed', 'auth.login-failed'],
      [marker, 'event'], ['api.post\n', 'event'], ['x'.repeat(65), 'event'], ['', 'event']]) {
      entries.length = 0;
      audit({}, action, {});
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(entries.length, 2);
      assert.equal(JSON.parse(entries[0][0].slice('[audit] '.length)).action, action);
      assert.deepEqual(entries[1], [`[audit] could not store ${label} in audit_logs (the journal line above is the record)`]);
    }
  } finally {
    failStore = false;
  }
});
