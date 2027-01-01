// Run after building with node --experimental-test-module-mocks tests/installer-privacy.test.mjs.
// Exercise the registered handlers without a live installer service or a real endpoint.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

const routes = new Map();
const logs = [];
const capture = (...args) => logs.push(args);
const marker = 'fixture-only-upstream-detail';
const failure = new Error('build failed\r\n' + marker);
let scopeChecks = 0;

mock.module('express', { namedExports: {
  Router: () => ({ get(path, ...handlers) { routes.set(path, handlers.at(-1)); } }),
} });
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info: capture, warn: capture, error: capture } } });
mock.module('../dist/config/urbackupDb.js', { namedExports: { openUrBackupSettingsDbReadOnly: async () => { throw failure; } } });
mock.module('../dist/middleware/auth.js', { namedExports: { authenticate() {} } });
mock.module('../dist/middleware/scope.js', { namedExports: { assertClientAccess: async () => { scopeChecks++; return true; } } });
mock.module('../dist/services/urbackup.js', { namedExports: { UrBackupService: class {
  async getClientSettings() { return { settings: { clientname: 'fixture', internet_authkey: { value: marker } } }; }
} } });
mock.module('../dist/services/installerWrapper.js', { namedExports: {
  DESKTOP_UI_EXE: process.execPath,
  hasMakensis: async () => true,
  historyAddress: () => ({ host: 'fixture', port: 443 }),
  linuxWrapperHeader: () => '',
  readInstaller: async (response) => Buffer.from(await response.arrayBuffer()),
  buildWindowsWrapper: async () => { throw failure; },
} });
mock.module('../dist/services/endpointHistory.js', { namedExports: { endpointHistoryToken: async () => { throw failure; } } });
await import('../dist/controllers/clientInstaller.js');

async function request(path, query) {
  logs.length = 0;
  const res = {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
  };
  await routes.get(path)({ query, secure: true, get: () => 'fixture' }, res);
  return res;
}

function checkPrivacy(res) {
  assert.equal(res.code, 502);
  assert.doesNotMatch(JSON.stringify(res.body), /fixture-only-upstream-detail/);
  assert.ok(logs.length > 0);
  for (const args of logs) {
    assert.equal(args.length, 1, 'no raw errors or other metadata');
    assert.equal(typeof args[0], 'string');
    assert.doesNotMatch(args[0], /fixture-only-upstream-detail|[\r\n]/);
  }
}

test('installer routes reject non-scalar IDs before authorization or logging', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw failure; });
  const before = scopeChecks;
  for (const path of ['/windows', '/linux']) {
    for (const clientId of [['7'], '7\n', {}, '12345678901']) {
      assert.equal((await request(path, { clientId })).code, 400);
      assert.equal(logs.length, 0);
    }
  }
  assert.equal(scopeChecks, before);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('desktop wrapper failures stay out of log metadata and error responses', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('fixture', { headers: { 'content-type': 'application/octet-stream' } }));
  const before = scopeChecks;
  const res = await request('/windows', { clientid: '9876543210', desktop: '1' });
  checkPrivacy(res);
  assert.equal(scopeChecks, before + 1);
  assert.ok(logs.some(([message]) => message.includes('9876543210')), 'numeric audit ID kept');
  assert.ok(logs.some(([message]) => message.includes('Desktop UI')));
});

for (const [status, contentType] of [[200, 'Text/HTML; charset=utf-8'], [200, 'text/plain'], [503, 'application/octet-stream']]) {
  test(`Linux retry discards upstream errors (${status}, ${contentType})`, async (t) => {
    let cancelled = 0;
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new TextEncoder().encode('ERROR\r\n' + marker)); controller.close(); },
      cancel() { cancelled++; },
    }, { highWaterMark: 0 }), { status, headers: { 'content-type': contentType } }));
    const res = await request('/linux', { clientId: '19' });
    checkPrivacy(res);
    assert.equal(fetchMock.mock.callCount(), 2);
    assert.equal(cancelled, 2);
    assert.ok(res.body.hint);
    assert.ok(logs.some(([message]) => message.includes('retrying')));
  });
}
