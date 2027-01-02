// npm run build && node tests/endpoint-history.test.mjs
// GET /api/endpoint-history: the St0r Desktop app's token reads one endpoint's history and nothing else.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';

const dir = mkdtempSync(join(tmpdir(), 'st0r-history-'));
process.env.URBACKUP_DB_PATH = join(dir, 'backup_server.db');
process.env.JWT_SECRET = 'test-secret-for-endpoint-history';
const db = await open({ filename: process.env.URBACKUP_DB_PATH, driver: sqlite3.Database });
const settings = await open({ filename: join(dir, 'backup_server_settings.db'), driver: sqlite3.Database });
await db.exec(`
  CREATE TABLE clients (id INTEGER PRIMARY KEY, name TEXT);
  CREATE TABLE backups (id INTEGER PRIMARY KEY, clientid INTEGER, backuptime DATE, incremental INTEGER, path TEXT, complete INTEGER, size_bytes INTEGER, synctime INTEGER, delete_pending INTEGER);
  CREATE TABLE backup_images (id INTEGER PRIMARY KEY, clientid INTEGER, backuptime DATE, incremental INTEGER, path TEXT, complete INTEGER, size_bytes INTEGER, letter TEXT, synctime INTEGER, delete_pending INTEGER);
  CREATE TABLE logs (id INTEGER PRIMARY KEY, clientid INTEGER, created DATE, logdata TEXT, errors INTEGER, image INTEGER, incremental INTEGER, restore INTEGER);
  INSERT INTO clients VALUES (1, 'pc one'), (2, 'pc two'), (3, 'no key'), (11, 'pc eleven');
  INSERT INTO backups VALUES
    (1, 1, '2027-01-01 10:00:00', 0, 'secret-path', 1, 5000, strftime('%s','2027-01-01 10:10:00'), 0),
    (2, 1, '2027-01-01 12:00:00', 1, 'secret-path', 1, 700, strftime('%s','2027-01-01 12:05:00'), NULL),
    (3, 1, '2027-01-01 13:00:00', 1, 'secret-path', 0, 1, NULL, 0),
    (4, 2, '2027-01-01 11:00:00', 0, 'other', 1, 999, strftime('%s','2027-01-01 11:01:00'), 0);
  INSERT INTO backup_images VALUES
    (1, 1, '2027-01-01 08:00:00', 0, 'img', 1, 20, 'ESP', strftime('%s','2027-01-01 08:00:10'), 0),
    (2, 1, '2027-01-01 08:00:20', 0, 'img', 1, 90000, 'C:', strftime('%s','2027-01-01 08:30:00'), 0),
    (3, 1, '2027-01-01 07:00:00', 0, 'img', 1, 0, 'C:', strftime('%s','2027-01-01 07:01:00'), 0);
  INSERT INTO logs VALUES
    (1, 1, '2027-01-01 10:10:30', 'secret-log', 0, 0, 0, 0),
    (2, 1, '2027-01-01 12:05:05', 'secret-log', 2, 0, 1, 0),
    (3, 1, '2027-01-01 08:30:01', 'secret-log', 0, 1, 0, 0),
    (4, 1, '2027-01-01 07:01:00', 'secret-log', 3, 1, 0, 0),
    (5, 1, '2027-01-01 14:00:00', 'secret-log', 1, 0, 1, 0),
    (6, 1, '2026-06-01 09:00:00', 'secret-log', 0, 0, 1, 0),
    (7, 1, '2026-12-01 09:00:00', 'secret-log', 0, 0, 0, 1),
    (8, 2, '2027-01-01 11:01:00', 'secret-log', 0, 0, 0, 0);`);
await settings.exec(`CREATE TABLE settings (key TEXT, value TEXT, clientid INTEGER);
  INSERT INTO settings VALUES ('internet_authkey','shared',0),('internet_authkey','one',1),('internet_authkey','two',2),('internet_authkey','eleven',11);`);

const { endpointHistoryToken, historyToken } = await import('../dist/services/endpointHistory.js');
const { closeUrBackupDb } = await import('../dist/config/urbackupDb.js');
const express = (await import('express')).default;
const server = express().use('/h', (await import('../dist/routes/endpointHistory.js')).default).listen(0, '127.0.0.1');
await once(server, 'listening');
const get = (authorization, query = '') => fetch(`http://127.0.0.1:${server.address().port}/h${query}`, { headers: authorization ? { authorization } : {} });
after(async () => {
  server.close(); await closeUrBackupDb(); await db.close(); await settings.close(); rmSync(dir, { recursive: true, force: true });
});

test('the whole history of the endpoint, and nothing that could be private', async () => {
  const res = await get(`Bearer ${await endpointHistoryToken(1)}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const text = await res.text();
  assert.doesNotMatch(text, /secret|pc two|pc eleven|path/);
  const at = (t) => Date.parse(`${t}Z`) / 1000;
  assert.deepEqual(JSON.parse(text), { version: 1, name: 'pc one', total: 7, jobs: [
    { id: 0, time: at('2027-01-01T14:00:00'), kind: 'file', full: false, state: 'failed', size: -1, volume: '' },
    { id: 2, time: at('2027-01-01T12:00:00'), kind: 'file', full: false, state: 'errors', size: 700, volume: '' },
    { id: 1, time: at('2027-01-01T10:00:00'), kind: 'file', full: true, state: 'ok', size: 5000, volume: '' },
    { id: 2, time: at('2027-01-01T08:00:20'), kind: 'image', full: true, state: 'ok', size: 90000, volume: 'C:' }, // not the boot partition
    { id: 0, time: at('2027-01-01T07:01:00'), kind: 'image', full: true, state: 'failed', size: -1, volume: '' }, // "complete" but empty
    { id: 0, time: at('2026-12-01T09:00:00'), kind: 'restore', full: true, state: 'ok', size: -1, volume: '' },
    { id: 0, time: at('2026-06-01T09:00:00'), kind: 'file', full: false, state: 'removed', size: -1, volume: '' },
  ] });
});

test('a token opens only its own endpoint', async () => {
  const two = await (await get(`Bearer ${await endpointHistoryToken(2)}`)).json();
  assert.deepEqual([two.total, two.jobs[0].size], [1, 999]);
  const one = await endpointHistoryToken(1);
  const mac = one.split('.')[1];
  for (const bad of [undefined, 'Bearer', `Basic ${one}`, `Bearer 2.${mac}`, `Bearer 11.${mac}`, `Bearer 01.${mac}`, `Bearer 1.${mac.toUpperCase()}`,
    `Bearer 1.${mac.slice(0, -1)}`, `Bearer 1.${'0'.repeat(64)}`, `Bearer 99.${mac}`, `Bearer 1 OR 1=1.${mac}`, `Bearer ${one}x`]) {
    const res = await get(bad);
    assert.equal(res.status, 401, String(bad));
    assert.deepEqual(await res.json(), { error: 'Not authorized' });
  }
  assert.equal((await get(undefined, `?token=${one}`)).status, 401, 'not accepted in an address, which ends up in logs');
  // An endpoint without a key of its own gets none, rather than one made from the shared key.
  assert.equal(await endpointHistoryToken(3), null);
  assert.equal((await get(`Bearer ${historyToken(3, 'no key', 'shared')}`)).status, 401);
});

test('a token ends with a new key, a new name, a removed endpoint or a new JWT_SECRET', async () => {
  const token = `Bearer ${await endpointHistoryToken(1)}`;
  const status = async () => (await get(token)).status;
  await settings.run("UPDATE settings SET value = 'new' WHERE clientid = 1"); assert.equal(await status(), 401);
  await settings.run("UPDATE settings SET value = 'one' WHERE clientid = 1"); assert.equal(await status(), 200);
  await db.run("UPDATE clients SET name = 'other' WHERE id = 1"); assert.equal(await status(), 401);
  await db.run("UPDATE clients SET name = 'pc one' WHERE id = 1");
  process.env.JWT_SECRET = 'another-secret-for-endpoint-history'; assert.equal(await status(), 401);
  process.env.JWT_SECRET = 'short-enough-to-guess'; await assert.rejects(endpointHistoryToken(1), /shorter than 32/); assert.equal(await status(), 500);
  process.env.JWT_SECRET = 'test-secret-for-endpoint-history'; assert.equal(await status(), 200);
  await db.run('DELETE FROM clients WHERE id = 1'); assert.equal(await status(), 401);
});
