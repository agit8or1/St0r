// Exercise the real service, including debug logging, with no server or database.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const lines = [];
const record = (...args) => lines.push(inspect(args, { depth: null }));
const logger = { info: record, error: record, warn: record, debug: record, isDebugEnabled: () => true };
mock.module('../dist/utils/logger.js', { namedExports: { logger } });
mock.module('../dist/services/urbackupDb.js', { namedExports: { UrBackupDbService: class {} } });
mock.module('../dist/config/urbackupDb.js', { namedExports: { openUrBackupSettingsDbReadWrite() {} } });
const { UrBackupService } = await import('../dist/services/urbackup.js');
const value = 'private-marker\r\nforged-event';
const id = '17' + value;
const failure = new Error(value);

function setup(t) {
  lines.length = 0;
  t.after(() => {
    assert.ok(lines.length > 0);
    assert.doesNotMatch(lines.join('\n'), /private-marker|forged-event/);
  });
  const service = new UrBackupService();
  service.login = async () => value;
  return service;
}

for (const [method, type] of [
  ['startFullFileBackup', 'full_file'],
  ['startIncrementalFileBackup', 'incr_file'],
  ['startFullImageBackup', 'full_image'],
  ['startIncrementalImageBackup', 'incr_image'],
]) {
  test(method + ' keeps request, response and failure details out of logs', async (t) => {
    const service = setup(t);
    const replies = [{ error: 1 }, { message: value }];
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
      const form = new URLSearchParams(options.body);
      assert.equal(form.get('start_type'), type);
      assert.equal(form.get('start_client'), '17');
      if (!replies.length) throw failure;
      return Response.json(replies.shift());
    });
    assert.deepEqual(await service[method](value, id), { message: value });
    await assert.rejects(service[method](value, id), { cause: failure });
  });
}

test('registration returns the key without logging names, server IDs or failures', async (t) => {
  const service = setup(t);
  let added = false;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(new URLSearchParams(options.body).get('clientname'), value);
    if (added) throw failure;
    added = true;
    return Response.json({ ok: true, new_clientid: id, new_authkey: value });
  });
  assert.deepEqual(await service.addClient(value), { success: true, clientid: id, authkey: value });
  await assert.rejects(service.addClient(value), { cause: failure });
});

test('renames and key operations keep client data and database errors out of logs', async (t) => {
  const service = setup(t);
  service.dbService.getClientAuthkey = async () => value;
  assert.equal(await service.getClientAuthkey(id), value);
  let saved;
  service.setClientSettings = async (_id, settings) => { saved = settings; };
  await service.updateClientName(id, value);
  assert.deepEqual(saved, { name: value });
  const key = await service.regenerateClientAuthkey(id);
  assert.equal(saved.internet_authkey, key);
  assert.ok(!lines.join('\n').includes(key));
  service.dbService.getClientAuthkey = service.setClientSettings = async () => { throw failure; };
  await assert.rejects(service.getClientAuthkey(id), { cause: failure });
  await assert.rejects(service.updateClientName(id, value), { cause: failure });
  await assert.rejects(service.regenerateClientAuthkey(id), { cause: failure });
});

test('settings retry excludes form values, status text and invalid response bodies', async (t) => {
  const service = setup(t);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return Response.json({ error: 2 });
    return new Response('private-marker', { status: 500, statusText: 'private-marker' });
  });
  await assert.rejects(service.apiCall('settings', { name: value }), /UrBackup API error: 2/);
  assert.equal(calls, 2);
});
