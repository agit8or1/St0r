// npm run build && node --experimental-test-module-mocks tests/desktop-installer.test.mjs
// GET /windows?desktop=1: the Windows client with the St0r Desktop UI. It must never quietly hand out an
// installer without it, and it follows the same per-endpoint access rule as the plain installer.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let makensis = true, allowed = true, buildFails = false;
const builds = [];
const dir = mkdtempSync(join(tmpdir(), 'st0r-desk-'));
const exe = join(dir, 'St0r-Desktop.exe');
let token = '1.abc';
writeFileSync(exe, 'MZ');

mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/config/urbackupDb.js', { namedExports: { openUrBackupSettingsDbReadOnly: async () => ({
  all: async () => [{ key: 'internet_server', value: 'backup.example.com' }], close: async () => {},
}) } });
mock.module('../dist/services/urbackup.js', { namedExports: { UrBackupService: class {
  async getClientSettings() { return { settings: { clientname: 'pc1', internet_authkey: { value: 'key' } } }; }
} } });
mock.module('../dist/services/endpointHistory.js', { namedExports: { endpointHistoryToken: async () => token } });
mock.module('../dist/middleware/auth.js', { namedExports: { authenticate: (_req, _res, next) => next() } });
mock.module('../dist/middleware/scope.js', { namedExports: {
  assertClientAccess: async (_req, res) => { if (!allowed) res.status(403).json({ error: 'no' }); return allowed; },
} });
mock.module('../dist/services/installerWrapper.js', { namedExports: {
  DESKTOP_UI_EXE: exe,
  historyAddress: (secure, host) => (secure ? { host, port: 443 } : null),
  hasMakensis: async () => makensis,
  linuxWrapperHeader: () => '',
  readInstaller: async (r) => Buffer.from(await r.arrayBuffer()),
  buildWindowsWrapper: async (inner, name, desktop, identity, history) => {
    if (buildFails) throw new Error('makensis failed');
    const path = join(dir, `out-${builds.length}`);
    writeFileSync(path, `built:${inner}:${desktop ? 'desktop' : 'plain'}`);
    builds.push({ name, desktop, path, identity, history });
    return { path, cleanup: async () => rmSync(path) };
  },
} });

const express = (await import('express')).default;
const router = (await import('../dist/controllers/clientInstaller.js')).default;
const realFetch = globalThis.fetch;

test('the Desktop UI installer', async () => {
  const server = express().set('trust proxy', 'loopback').use(router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const get = (q) => realFetch(`http://127.0.0.1:${server.address().port}/windows?${q}`);
  globalThis.fetch = async () => new Response('urbackup', { headers: { 'content-type': 'application/octet-stream' } });
  try {
    let res = await get('clientid=1&desktop=1');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /UrBackupClient-1-St0r-Desktop\.exe/);
    assert.equal(await res.text(), 'built:urbackup:desktop');
    assert.equal(builds[0].desktop, exe);
    // What tells the installer that a computer already has this endpoint's client.
    assert.deepEqual(builds[0].identity, { name: 'pc1', authkey: 'key', server: 'backup.example.com' });
    for (let i = 0; i < 100 && existsSync(builds[0].path); i++) await new Promise((r) => setTimeout(r, 20)); // removed just after the response ends
    assert.ok(!existsSync(builds[0].path), 'temporary build removed');

    res = await get('clientid=1');
    assert.match(res.headers.get('content-disposition'), /UrBackupClient-1\.exe/);
    assert.equal(await res.text(), 'built:urbackup:plain');
    assert.equal(builds[1].identity, undefined);
    assert.equal(builds[0].history, undefined, 'no token over plain HTTP');

    allowed = false;
    assert.equal((await get('clientid=1&desktop=1')).status, 403);
    allowed = true;
    assert.equal((await get('clientid=x&desktop=1')).status, 400);

    // Over HTTPS the app gets this endpoint's token, and the plain installer never does.
    const https = (q) => realFetch(`http://127.0.0.1:${server.address().port}/windows?${q}`, { headers: { 'x-forwarded-proto': 'https' } });
    await (await https('clientid=1&desktop=1')).text();
    assert.equal(builds[2].history.token, '1.abc');
    await (await https('clientid=1')).text();
    assert.equal(builds[3].history, undefined);
    token = null;
    await (await https('clientid=1&desktop=1')).text();
    assert.equal(builds[4].history, undefined, 'an endpoint without a key');

    // No fallback to an installer without it.
    makensis = false;
    res = await get('clientid=1&desktop=1');
    assert.equal(res.status, 503);
    assert.match((await res.json()).hint, /nsis/);
    makensis = true;
    buildFails = true;
    assert.equal((await get('clientid=1&desktop=1')).status, 502);
    assert.equal(builds.length, 5);
  } finally {
    globalThis.fetch = realFetch;
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
