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
const pool = { async query(sql) {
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

test('a non-string code is refused before any database call', async () => {
  queryFailure = true;
  const res = response();
  await verify2FA({ user: { userId: 14 }, body: { token: [code] } }, res);
  assert.equal(res.statusCode, 400);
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
    audit(req, 'download-file', { file: marker });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(req.auditRecorded, true);
    assert.equal(stored.username, marker);
    assert.equal(stored.details.file, marker);
    assert.equal(stored.entityId, marker);
    assert.equal(entries.length, failure ? 2 : 1);
    assert.match(entries[0][0], /\[audit\] download-file by user-marker.*192\.0\.2\.1.*file=/);
    for (const args of entries) {
      assert.equal(args.length, 1);
      assert.doesNotMatch(args[0], /[\r\n\u0085\u2028\u2029]|private-database-error/);
    }
  }
});
