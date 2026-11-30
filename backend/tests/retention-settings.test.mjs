// npm run build && node --experimental-test-module-mocks --test tests/retention-settings.test.mjs
// STO-1: a server settings save that would put a retention minimum above its maximum is refused
// before anything is written. UrBackup treats min_* as a floor even an out-of-space cleanup keeps, so
// min > max stops pruning and fills the volume (the 2026-08-01 disk-full incident). The controller is
// the real one, reading a real UrBackup settings database in a temp directory; only the UrBackup API
// client and the logger are faked.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sqlite3 from 'sqlite3';

const dir = mkdtempSync(join(tmpdir(), 'stor-retention-'));
after(() => rmSync(dir, { recursive: true, force: true }));
// The controller opens backup_server_settings.db next to URBACKUP_DB_PATH.
process.env.URBACKUP_DB_PATH = join(dir, 'backup_server.db');
await new Promise((resolve, reject) => {
  const db = new sqlite3.Database(join(dir, 'backup_server_settings.db'));
  db.serialize(() => {
    db.run('CREATE TABLE settings (key TEXT, value TEXT, clientid INTEGER)');
    for (const [k, v] of [['min_file_full', '2'], ['max_file_full', '10'], ['min_file_incr', '20'], ['max_file_incr', '40'],
      ['min_image_full', '1'], ['max_image_full', '3'], ['min_image_incr', '5'], ['max_image_incr', '15']]) {
      db.run('INSERT INTO settings (key, value, clientid) VALUES (?, ?, 0)', [k, v]);
    }
  });
  db.close((e) => (e ? reject(e) : resolve()));
});

const saved = [];
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/services/urbackup.js', { namedExports: {
  UrBackupService: class { async setSettings(s) { saved.push(s); } async getSettings() { return {}; } },
} });
mock.module('../dist/services/urbackupDb.js', { namedExports: { UrBackupDbService: class {} } });
mock.module('../dist/services/exclusionSync.js', { namedExports: { syncAllExclusionsSoon() {} } });
const audited = [];
mock.module('../dist/utils/audit.js', { namedExports: { audit: (_req, action, details) => audited.push({ action, details }) } });

const { setServerSettings } = await import('../dist/controllers/serverSettings.js');
const admin = { userId: 1, username: 'admin', isAdmin: true };

async function save(body) {
  saved.length = 0;
  return new Promise((resolve) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { resolve({ code: this.code, body: b }); return this; } };
    setServerSettings({ user: admin, body }, res);
  });
}

test('a minimum above its maximum is refused and nothing is saved', async () => {
  const r = await save({ min_file_incr: 40, max_file_incr: 20 });
  assert.equal(r.code, 400);
  assert.equal(audited.length, 0);
  assert.match(r.body.error, /Minimum incremental file backups \(min_file_incr=40\) cannot be more than the maximum \(max_file_incr=20\)/);
  assert.deepEqual(saved, []);
});

test('changing one side is checked against the stored value of the other', async () => {
  // Stored max_image_incr is 15.
  const r = await save({ min_image_incr: 16 });
  assert.equal(r.code, 400);
  assert.match(r.body.error, /min_image_incr=16.*max_image_incr=15/);
  // Stored min_file_full is 2.
  const r2 = await save({ max_file_full: '1' });
  assert.equal(r2.code, 400);
  assert.match(r2.body.error, /min_file_full=2.*max_file_full=1/);
  assert.deepEqual(saved, []);
});

test('negative counts are refused', async () => {
  const r = await save({ min_image_full: -1 });
  assert.equal(r.code, 400);
  assert.match(r.body.error, /full image backups cannot be negative/);
  assert.deepEqual(saved, []);
});

test('minimum equal to maximum, and valid changes, are saved', async () => {
  const r = await save({ min_file_full: 1, max_file_full: 1 });
  assert.equal(r.code, 200);
  assert.deepEqual(saved, [{ min_file_full: 1, max_file_full: 1 }]);
  // Saved settings are audited by field name only (SEC-9).
  assert.deepEqual(audited.at(-1), { action: 'settings.server.update', details: { fields: ['max_file_full', 'min_file_full'] } });
  const r2 = await save({ max_image_incr: 30, update_freq_incr: 3600 });
  assert.equal(r2.code, 200);
  assert.deepEqual(saved, [{ max_image_incr: 30, update_freq_incr: 3600 }]);
});
