// npm run build && node --experimental-test-module-mocks --test tests/client-id-param.test.mjs
// The :clientId route parameter must be a positive integer. regenerateClientKey only
// checked that it was present, so "abc" reached UrBackup as t_clientid=NaN, and the
// shared parser read "12abc" as 12. Only UrBackup is faked here.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
class FakeUrBackupService {
  async regenerateClientAuthkey(id) { calls.push(['regenerate', id]); return 'f'.repeat(64); }
}
mock.module('../dist/services/urbackup.js', { namedExports: { UrBackupService: FakeUrBackupService } });
mock.module('../dist/config/database.js', { namedExports: { query: async () => [], pool: {} } });
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/services/endpointState.js', { namedExports: {
  disableEndpoint: async (id) => { calls.push(['disable', id]); return true; },
  enableEndpoint: async (id) => { calls.push(['enable', id]); return true; },
} });
mock.module('../dist/utils/audit.js', { namedExports: { audit: () => {} } });

const { regenerateClientKey, disableClient, enableClient } = await import('../dist/controllers/urbackup.js');

function run(handler, clientId) {
  const res = { statusCode: 200, body: undefined,
    status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  return handler({ params: { clientId }, user: { username: 'admin', isAdmin: true } }, res).then(() => res);
}

const INVALID = ['abc', '12abc', '0', '-1', '1.5', '', ' 7', '0x10', '1e3', '99999999999', undefined];

test('regenerateClientKey refuses anything but a positive integer, before calling UrBackup', async () => {
  calls.length = 0;
  for (const id of INVALID) {
    const res = await run(regenerateClientKey, id);
    assert.equal(res.statusCode, 400, JSON.stringify(id));
    assert.match(res.body.error, /valid client ID/);
  }
  assert.deepEqual(calls, []);
});

test('regenerateClientKey passes a valid ID to UrBackup as a number', async () => {
  calls.length = 0;
  const res = await run(regenerateClientKey, '42');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { success: true, authkey: 'f'.repeat(64), clientId: '42' });
  assert.deepEqual(calls, [['regenerate', 42]]);
});

test('disable and enable share the strict parser', async () => {
  calls.length = 0;
  for (const handler of [disableClient, enableClient]) {
    for (const id of INVALID) assert.equal((await run(handler, id)).statusCode, 400, JSON.stringify(id));
  }
  assert.deepEqual(calls, []);
  assert.equal((await run(disableClient, '7')).statusCode, 200);
  assert.equal((await run(enableClient, '7')).statusCode, 200);
  assert.deepEqual(calls, [['disable', 7], ['enable', 7]]);
});
