// npm run build && node --experimental-test-module-mocks tests/urbackup-session-sharing.test.mjs
// UrBackupService is created in about twenty places (one per background monitor,
// some per call). Every instance used to log in to UrBackup separately and keep
// its own status cache. Against a fake UrBackup API on loopback: all instances
// share one session, concurrent callers share one login and one status fetch.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';

const hits = { salt: 0, login: 0, status: 0 };
const settingsSaves = [];
let statusDelayMs = 50;
let progress = [];
const server = createServer((req, res) => {
  const requested = new URL(req.url, 'http://x').searchParams.get('a');
  const action = ['salt', 'login', 'status', 'settings', 'progress'].includes(requested) ? requested : 'other';
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    hits[action] = (hits[action] ?? 0) + 1;
    const send = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (action === 'salt') return send({ ses: 'salt-ses', error: 0 }); // no-password mode
    if (action === 'login') return setTimeout(() => send({ success: true, session: 'S1' }), 30);
    if (action === 'status') return setTimeout(() => send({ status: [{ id: 1, name: 'alpha', online: true }] }), statusDelayMs);
    if (action === 'progress') return send({ progress });
    if (action === 'settings') {
      const form = new URLSearchParams(body);
      if (form.get('sa')?.endsWith('_save')) { settingsSaves.push(form); return send({ saved_ok: true }); }
      return send({ settings: { backup_window: { value: '1-7/0-24' } } });
    }
    send({});
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
process.env.URBACKUP_API_URL = `http://127.0.0.1:${server.address().port}/x`;
// Settings DB path that cannot exist: getBackupEnablement() falls back to "not disabled".
process.env.URBACKUP_DB_PATH = '/nonexistent-st0r-test-dir/backup_server.db';

mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/config/database.js', { namedExports: { query: async () => [], pool: {} } });
const fakeDb = { all: async () => [{ id: 1, name: 'alpha', file_ok: 1, image_ok: 1 }], get: async () => null };
mock.module('../dist/config/urbackupDb.js', { namedExports: {
  getUrBackupDb: async () => fakeDb,
  openUrBackupDbReadWrite: async () => { throw new Error('not in this test'); },
  openUrBackupSettingsDbReadWrite: async () => { throw new Error('not in this test'); },
  openUrBackupSettingsDbReadOnly: async () => { throw new Error('not in this test'); },
} });

const { UrBackupService, resetUrBackupSessionCache } = await import('../dist/services/urbackup.js');
test.after(() => server.close());

test('instances share one login and one status fetch, also when called concurrently', async () => {
  resetUrBackupSessionCache();
  for (const k of Object.keys(hits)) hits[k] = 0;
  const services = [new UrBackupService(), new UrBackupService(), new UrBackupService()];
  const results = await Promise.all(services.flatMap((s) => [s.getClients(), s.getClients()]));
  for (const clients of results) {
    assert.equal(clients.length, 1);
    assert.equal(clients[0].online, true); // live status merged in
  }
  assert.equal(hits.salt, 1);
  assert.equal(hits.login, 1);
  assert.equal(hits.status, 1);

  // A new instance (as the replication trigger makes every 30 s) reuses both.
  await new UrBackupService().getClients();
  assert.equal(hits.login, 1);
  assert.equal(hits.status, 1);
});

test('removing a client drops the shared status cache for every instance', async () => {
  resetUrBackupSessionCache();
  for (const k of Object.keys(hits)) hits[k] = 0;
  const a = new UrBackupService();
  const b = new UrBackupService();
  await a.getClients();
  assert.equal(hits.status, 1);
  await b.markClientForRemoval(1); // a=status&remove_client=1, through apiCall
  const before = hits.status;
  await a.getClients();
  assert.equal(hits.status, before + 1, 'status is fetched again after the removal');
  assert.equal(hits.login, 1, 'still one login');
});

test('regenerated client auth keys come from the crypto RNG, not Math.random', async () => {
  const { UrBackupService } = await import('../dist/services/urbackup.js');
  const saved = [];
  class Capture extends UrBackupService {
    async setClientSettings(id, settings) { saved.push({ id, key: settings.internet_authkey }); return {}; }
  }
  const realRandom = Math.random;
  Math.random = () => 0.5; // a Math.random-based key would now be the same every time
  try {
    const svc = new Capture();
    const a = await svc.regenerateClientAuthkey('3');
    const b = await svc.regenerateClientAuthkey(3);
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.match(b, /^[0-9a-f]{64}$/);
    assert.notEqual(a, b);
    assert.deepEqual(saved.map((s) => s.id), ['3', '3']);
    assert.equal(saved[0].key, a);
  } finally {
    Math.random = realRandom;
  }
});

test('setSettings ignores prototype keys from the request and saves the rest', async () => {
  const service = new UrBackupService();
  settingsSaves.length = 0;
  // As express.json() parses it: "__proto__" and "constructor" are own keys of the body.
  await service.setSettings(JSON.parse('{"__proto__": {"polluted": "1"}, "constructor": "x", "update_freq_incr": "3600"}'));
  assert.equal(settingsSaves.length, 1);
  const saved = settingsSaves[0];
  assert.equal(saved.get('sa'), 'general_save');
  assert.equal(saved.get('update_freq_incr'), '3600');
  assert.equal(saved.get('backup_window'), '1-7/0-24', 'current settings are kept');
  for (const k of ['__proto__', 'constructor', 'polluted']) assert.equal(saved.has(k), false, k);
  assert.equal({}.polluted, undefined);
});

test('a backup that is still looking for changed files is preparing, not at 0% of nothing', async () => {
  const running = { action: 1, clientid: 1, name: 'alpha', done_bytes: 0, total_bytes: -1, eta_ms: 1620195, speed_bpms: 0, paused: false };
  progress = [{ ...running, id: 19, pcdone: -1 }, { ...running, id: 20, pcdone: 0, total_bytes: 1000 }];
  const [indexing, copying] = await new UrBackupService().getCurrentActivities();
  assert.deepEqual([indexing.preparing, indexing.pcdone, indexing.eta_ms], [true, 0, 1620195]);
  assert.equal(copying.preparing, false);
});
