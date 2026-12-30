// npm run build && node --experimental-test-module-mocks tests/database-backup.test.mjs
// St0r's own database backup and restore, with fake mysqldump/mysql programs on
// PATH and a throwaway backup directory (ST0R_DB_BACKUP_DIR). Real gzip/gunzip.
//  - the dump is compressed only after it is completely on disk
//  - a failed dump leaves no partial file behind
//  - a corrupt archive is a failed restore even when mysql exits 0
//  - uploaded files never stay in the temp directory
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm, chmod, access, stat, open } from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'st0r-dbbackup-test-'));
const bin = join(root, 'bin');
const backups = join(root, 'backups');
const uploads = join(root, 'uploads');
const received = join(root, 'mysql-received.sql');
await import('node:fs/promises').then((fs) => Promise.all([fs.mkdir(bin), fs.mkdir(backups), fs.mkdir(uploads)]));

// Fake mysqldump: 8 MiB of SQL in many writes (FAKE_DUMP_FAIL=1: half, then exit 2).
const line = `INSERT INTO t VALUES (${'x'.repeat(1000)});\n`;
await writeFile(join(bin, 'mysqldump'), `#!${process.execPath}
const line = ${JSON.stringify(line)};
const fail = process.env.FAKE_DUMP_FAIL === '1';
let n = 0; const total = 8 * 1024 * 1024 / line.length | 0;
(function more() {
  while (n < total) {
    if (fail && n === total / 2 | 0) { process.stderr.write('boom'); process.exit(2); }
    n++;
    if (!process.stdout.write(line)) return process.stdout.once('drain', more);
  }
})();
`);
// Fake mysql: records everything it reads, exits 0.
await writeFile(join(bin, 'mysql'), `#!${process.execPath}
const fs = require('fs'); const out = fs.createWriteStream(${JSON.stringify(received)});
process.stdin.pipe(out); out.on('finish', () => process.exit(0));
`);
await chmod(join(bin, 'mysqldump'), 0o755);
await chmod(join(bin, 'mysql'), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.ST0R_DB_BACKUP_DIR = backups;
process.env.DB_PASSWORD = 'synthetic-test-password';

mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
const { databaseBackupService: svc } = await import('../dist/services/databaseBackup.js');
test.after(() => rm(root, { recursive: true, force: true }));

const expectedDump = () => line.repeat(8 * 1024 * 1024 / line.length | 0);

/** Permissions and content of a dump, both from the same open file. */
async function readDump(path) {
  const file = await open(path);
  try {
    return { mode: (await file.stat()).mode & 0o777, sql: gunzipSync(await file.readFile()).toString() };
  } finally {
    await file.close();
  }
}

test('backup: the compressed dump holds every byte mysqldump wrote', async () => {
  delete process.env.FAKE_DUMP_FAIL;
  const r = await svc.createBackup();
  assert.equal(r.success, true, r.error);
  const { mode, sql } = await readDump(r.backupPath);
  assert.equal(mode, 0o600, 'only the service account can read a dump');
  assert.equal(sql.length, expectedDump().length);
  assert.equal(sql, expectedDump());
  assert.deepEqual((await readdir(backups)).filter((f) => f.endsWith('.sql')), [], 'no uncompressed copy left');
});

test('backup: files written by earlier versions become private too, others are left alone', async () => {
  const old = join(backups, 'urbackup_gui_db_backup_2026-01-01_00-00-00.sql.gz');
  const other = join(backups, 'notes.txt');
  for (const f of [old, other]) { await writeFile(f, 'x'); await chmod(f, 0o644); }
  assert.equal((await svc.createBackup()).success, true);
  assert.equal((await stat(old)).mode & 0o777, 0o600);
  assert.equal((await stat(other)).mode & 0o777, 0o644);
});

test('backup: a failed dump leaves no partial file', async () => {
  for (const f of await readdir(backups)) await rm(join(backups, f));
  process.env.FAKE_DUMP_FAIL = '1';
  try {
    const r = await svc.createBackup();
    assert.equal(r.success, false);
    assert.match(r.error, /mysqldump exited 2/);
    assert.deepEqual(await readdir(backups), []);
  } finally {
    delete process.env.FAKE_DUMP_FAIL;
  }
});

test('restore: a truncated archive fails even though mysql exits 0', async () => {
  const good = gzipSync(Buffer.from(expectedDump()));
  const bad = join(root, 'truncated.sql.gz');
  await writeFile(bad, good.subarray(0, good.length >> 1));
  const r = await svc.restoreBackup(bad);
  assert.equal(r.success, false);
  assert.match(r.error, /gunzip exited/);

  const ok = join(root, 'good.sql.gz');
  await writeFile(ok, good);
  assert.equal((await svc.restoreBackup(ok)).success, true);
  assert.equal((await readFile(received)).toString(), expectedDump());
});

const gone = async (p) => access(p).then(() => false, () => true);

test('upload restore: temp files are removed on success and on every failure', async () => {
  // Wrong extension: refused, upload removed.
  const u1 = join(uploads, 'u1');
  await writeFile(u1, 'whatever');
  assert.equal((await svc.restoreFromUpload(u1, 'notes.txt')).success, false);
  assert.equal(await gone(u1), true);

  // Plain .sql upload: gzipped (fully flushed) then restored.
  const u2 = join(uploads, 'u2');
  await writeFile(u2, expectedDump());
  const r2 = await svc.restoreFromUpload(u2, 'backup.sql');
  assert.equal(r2.success, true, r2.error);
  assert.equal((await readFile(received)).toString(), expectedDump());
  assert.equal(await gone(u2), true);
  assert.equal(await gone(`${u2}.gz`), true);
  const kept = await readDump(join(backups, r2.savedAs));
  assert.equal(kept.mode, 0o600, 'the kept copy is private');
  assert.equal(kept.sql, expectedDump());

  // Corrupt .gz upload: restore fails, upload removed.
  const u3 = join(uploads, 'u3');
  await writeFile(u3, 'not gzip at all');
  assert.equal((await svc.restoreFromUpload(u3, 'backup.sql.gz')).success, false);
  assert.equal(await gone(u3), true);
});

test('paths outside the backup and temporary directories are refused', async () => {
  assert.equal(svc.getBackupPath('../urbackup_gui_db_backup_1.sql.gz'), null);
  assert.equal((await svc.deleteBackup('../../etc/passwd')).success, false);
  // An absolute path outside the temporary directory is not an upload: refused and left alone.
  const elsewhere = '/var/lib/not-an-upload.sql';
  assert.deepEqual(await svc.restoreFromUpload(elsewhere, 'x.sql'), { success: false, error: 'Invalid upload' });
});
