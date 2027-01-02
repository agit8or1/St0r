// node tests/api-client.test.mjs
// Compiles the real src/services/api.ts and runs it against a local mock API on 127.0.0.1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transformWithOxc } from 'vite';

const requests = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams),
                    type: req.headers['content-type'], body });
    const reply = (status, payload, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
    };
    if (url.pathname === '/api/auth/login') return reply(400, { error: 'Username and password are required' });
    if (url.pathname === '/api/auth/logout') { res.writeHead(204); return res.end(); }
    if (url.pathname === '/api/auth/validate') return reply(401, { error: 'No token provided' });
    if (url.pathname === '/api/servers') return reply(200, 'plain text', 'text/plain');
    reply(200, { ok: true, path: url.pathname });
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

const storage = new Map([['user', '{"id":1}']]);
globalThis.localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) };
const win = globalThis.window = { location: { origin, pathname: '/clients', search: '', href: `${origin}/clients` } };

const dir = await mkdtemp(join(tmpdir(), 'stor-frontend-test-'));
const source = await readFile(new URL('../src/services/api.ts', import.meta.url), 'utf8');
const { code } = await transformWithOxc(source, 'api.ts', { lang: 'ts' });
await writeFile(join(dir, 'api.mjs'), code.replace('../utils/returnPath', './returnPath.mjs'));
const helper = await readFile(new URL('../src/utils/returnPath.ts', import.meta.url), 'utf8');
await writeFile(join(dir, 'returnPath.mjs'), (await transformWithOxc(helper, 'returnPath.ts', { lang: 'ts' })).code);
const { loginPath, returnPath } = await import(join(dir, 'returnPath.mjs'));
const { api, HttpError } = await import(join(dir, 'api.mjs'));
test.after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });

const last = () => requests[requests.length - 1];

test('GET resolves to the parsed JSON body and drops unset params', async () => {
  const data = await api.getJobLogs(undefined, 20);
  assert.deepEqual(data, { ok: true, path: '/api/urbackup/job-logs' });
  assert.deepEqual(last().query, { num: '20' });
  assert.equal(last().type, undefined);
});

test('POST, PATCH and DELETE send JSON bodies', async () => {
  await api.updateClientName(7, 'new-name');
  assert.equal(last().method, 'PATCH');
  assert.equal(last().type, 'application/json');
  assert.equal(JSON.parse(last().body).newName, 'new-name');
  assert.equal(JSON.parse(last().body).serverId, undefined); // undefined fields are dropped, as with axios
  // removeClient sends its body on a DELETE, which axios did through config.data.
  await api.removeClient(7, false);
  assert.deepEqual([last().method, last().path, JSON.parse(last().body)], ['DELETE', '/api/urbackup/clients/7', { deleteData: false }]);
  await api.removeClient(7);
  assert.deepEqual(JSON.parse(last().body), { deleteData: true });
  await api.logout();
  assert.deepEqual([last().method, last().body], ['POST', '']);
});

test('error responses keep the shape pages read: err.response.status / .data.error', async () => {
  const err = await api.login('', '').catch(e => e);
  assert.ok(err instanceof HttpError);
  assert.equal(err.message, 'Request failed with status code 400');
  assert.equal(err.response.status, 400);
  assert.equal(err.response.data.error, 'Username and password are required');
  assert.equal(storage.has('user'), true);
});

test('401 clears the session and sends the user to /login, except from /login itself', async () => {
  win.location.pathname = '/login';
  win.location.href = `${origin}/login`;
  assert.equal(await api.validateToken(), false);
  assert.equal(storage.has('user'), true);
  win.location.pathname = '/clients/a b/browse';
  win.location.search = '?backup=7';
  assert.equal(await api.validateToken(), false);
  assert.equal(storage.has('user'), false);
  assert.equal(win.location.href, `/login?next=${encodeURIComponent('/clients/a b/browse?backup=7')}`);
});

test('signing in returns to a page of St0r, never to another site', () => {
  for (const page of ['/clients/PC%201/browse?backup=7', '/clients', '/']) {
    assert.equal(returnPath(new URL(loginPath(page), origin).search), page);
  }
  for (const bad of ['', 'https://x.test', '//x.test', '/\\x.test', 'javascript:alert(1)', '/login?next=/login', '\t//x.test']) {
    assert.equal(returnPath(`?next=${encodeURIComponent(bad)}`), '/', bad);
  }
  assert.equal(loginPath('/login'), '/login');
});

test('non-JSON bodies come back as text, network failures as an error', async () => {
  assert.equal(await api.getServers(), 'plain text');
  const down = createServer();
  down.listen(0, '127.0.0.1');
  await once(down, 'listening');
  const port = down.address().port;
  await new Promise(resolve => down.close(resolve));
  win.location.origin = `http://127.0.0.1:${port}`;
  const err = await api.getServers().catch(e => e);
  win.location.origin = origin;
  assert.ok(err instanceof HttpError);
  assert.equal(err.message, 'Network Error');
  assert.equal(err.response, undefined);
});

test('the Windows installer with the St0r Desktop UI asks for it and is saved under its own name', async () => {
  const saved = [];
  const { document } = globalThis;
  const { createObjectURL, revokeObjectURL } = URL;
  globalThis.document = { createElement: () => ({ click() { saved.push(this.download); } }) };
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  try {
    await api.downloadWindowsDesktopInstaller('7');
    assert.deepEqual(requests.at(-1).query, { clientid: '7', desktop: '1' });
    await api.downloadWindowsInstaller(undefined, '7');
    assert.deepEqual(requests.at(-1).query, { clientid: '7' });
    assert.deepEqual(saved, ['UrBackupClient-7-St0r-Desktop.exe', 'UrBackupClient-7.exe']);
  } finally {
    globalThis.document = document;
    Object.assign(URL, { createObjectURL, revokeObjectURL });
  }
});
