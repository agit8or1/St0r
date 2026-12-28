// Exercise the direct SQLite paths without opening a database or deleting a file.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const marker = 'private-marker\r\nforged-event';
const failure = new Error(marker);
const entries = [];
const record = (...args) => entries.push(args);
let main, settings, helper;
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info: record, warn: record, error: record } } });
mock.module('../dist/config/database.js', { namedExports: { pool: {} } });
mock.module('../dist/config/urbackupDb.js', { namedExports: {
  openUrBackupDbReadWrite: async () => main, getUrBackupDb: async () => main,
} });
mock.module('../dist/utils/privileged.js', { namedExports: { runHelper: (...args) => helper(...args) } });
mock.module('sqlite3', { defaultExport: { Database: class {}, OPEN_READONLY: 1, OPEN_READWRITE: 2 } });
mock.module('sqlite', { namedExports: { open: async () => settings } });
const { UrBackupDbService } = await import('../dist/services/urbackupDb.js');

function setup(t) {
  entries.length = 0;
  main = { close: t.mock.fn(), run: async () => ({ lastID: 23 }) };
  settings = { close: t.mock.fn(async () => {}), run: async () => {}, get: async () => ({ value: marker }) };
  t.after(() => {
    assert.ok(entries.length);
    assert.doesNotMatch(inspect(entries, { depth: null }), /private-marker|forged-event/);
  });
  return new UrBackupDbService();
}

test('registration and key lookup return existing values privately and close both handles', async t => {
  const db = setup(t);
  assert.deepEqual(await db.addClient(marker), { clientId: 23, authkey: marker });
  assert.equal(await db.getClientAuthkey(23), marker);
  assert.equal(main.close.mock.callCount(), 1);
  assert.equal(settings.close.mock.callCount(), 2);
});

test('a missing key keeps its wire format without relying on Math.random', async t => {
  const db = setup(t);
  settings.get = async () => undefined;
  const random = t.mock.method(Math, 'random', () => 0);
  const key = await db.getClientAuthkey(marker);
  assert.equal(random.mock.callCount(), 0);
  assert.match(key, /^[A-Za-z0-9]{26}$/);
  assert.ok(!inspect(entries).includes(key));
});

test('failed key lookup and deletion propagate the original error privately', async t => {
  const db = setup(t);
  settings.get = main.get = async () => { throw failure; };
  await assert.rejects(db.getClientAuthkey(marker), err => err === failure);
  await assert.rejects(db.deleteBackup(marker, false), err => err === failure);
  assert.equal(main.close.mock.callCount(), 1);
  assert.equal(settings.close.mock.callCount(), 1);
  assert.equal(entries.length, 2);
});

for (const fail of [false, true]) {
  test('background deletion keeps paths private on ' + (fail ? 'failure' : 'success'), async t => {
    const db = setup(t);
    db.getBackupFolder = async () => '/storage';
    main.get = async () => ({ clientname: marker, path: 'snapshot' });
    helper = t.mock.fn(async () => { if (fail) throw failure; });
    assert.deepEqual(await db.deleteBackup(7, false), { success: true, backupId: 7, isImage: false });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(helper.mock.callCount(), 1);
    assert.deepEqual(helper.mock.calls[0].arguments.slice(0, 2), ['delete-backup', ['/storage/' + marker + '/snapshot']]);
    assert.equal(entries.length, 2);
    assert.match(entries[1][0], fail ? /failed/ : /complete/);
  });
}

test('settings failures preserve registration errors and the default backup folder', async t => {
  const db = setup(t);
  settings.get = async () => { throw failure; };
  await assert.rejects(db.addClient(marker), err => err === failure);
  assert.equal(await db.getBackupFolder(), '/var/urbackup');
  assert.equal(main.close.mock.callCount(), 1);
  assert.equal(settings.close.mock.callCount(), 2);
  assert.equal(entries.length, 2);
});
