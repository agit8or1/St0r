// npm run build && node --experimental-test-module-mocks --test tests/replication.test.mjs
// Replication (REP-1, REP-2, run history and lag of REP-3) end to end against
// disposable infrastructure: a throwaway MariaDB holds St0r's real schema (run
// history, events, encrypted target credentials) and a throwaway sshd on
// 127.0.0.1 plays the standby. Targets are created through the API controller,
// runs go through the real engine: real ssh with the pinned host key, real
// rsync, a real SQLite snapshot. btrfs send/receive needs root and a btrfs
// volume, so for REP-2 fake `btrfs`/`findmnt` executables stand in on PATH
// (locally and on the standby); the engine's detection, subvolume ordering,
// incremental parent selection and the send | ssh receive pipeline are real.
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync, readdirSync, statSync, linkSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { startSshd, sshdMissing, freePort } from './fixtures/throwaway-sshd.mjs';
import { startMariaDb, mariadbMissing } from './fixtures/throwaway-mariadb.mjs';
import { installFakeBtrfs } from './fixtures/fake-btrfs.mjs';

const tools = ['/usr/bin/rsync', '/usr/bin/sqlite3', '/usr/bin/scp'].filter((p) => !existsSync(p));
const skip = mariadbMissing || sshdMissing || (tools.length ? `${tools.join(', ')} not installed` : false);

const root = realpathSync(mkdtempSync(join(tmpdir(), 'stor-repl-')));
const primary = join(root, 'primary');        // this server's files
const standby = join(root, 'standby');        // the standby's filesystem (target_root_path)
const statePath = join(primary, 'etc-urbackup');
const sqlitePath = join(primary, 'db', 'backup_server.db');
const btrfsMount = join(primary, 'btrfs');    // the fake btrfs volume
const storage = join(btrfsMount, 'storage');  // UrBackup storage folder on it
const remoteStorage = join(standby, 'repl', 'storage');
const bigFile = randomBytes(2_600_000);

let db; let sshd; let fake; let mod = {};
const admin = { userId: 1, username: 'admin', isAdmin: true };

function call(handler, { query = {}, params = {}, body = {} } = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(b) { resolve({ code: this.statusCode, body: b }); return this; },
    };
    Promise.resolve(handler({ user: admin, query, params, body, headers: {} }, res)).catch(reject);
  });
}

async function waitIdle(targetId, ms = 40_000) {
  const end = Date.now() + ms;
  while (mod.engine.replicationEngine.isRunning(targetId)) {
    if (Date.now() > end) throw new Error('replication run did not finish');
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function createTarget(over = {}) {
  const r = await call(mod.ctrl.createTarget, { body: {
    name: 'standby-1', host: '127.0.0.1', port: sshd.port, ssh_user: userInfo().username, auth_type: 'ssh_key',
    ssh_private_key: sshd.privateKey, ssh_known_host_fingerprint: sshd.hostPub,
    target_root_path: standby, standby_service_mode: 'running_readonly', btrfs_mode: 'rsync', ...over,
  } });
  assert.equal(r.code, 201, JSON.stringify(r.body));
  return r.body;
}

async function setStateSet(stateSet) {
  const r = await call(mod.ctrl.updateSettings, { body: { state_set_json: stateSet } });
  assert.equal(r.code, 200);
}

/** Trigger a run through the API and wait for it; returns the stored run (with its parsed log). */
async function runToEnd(targetId) {
  const r = await call(mod.ctrl.triggerRun, { params: { id: targetId } });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  await waitIdle(targetId);
  const run = await call(mod.ctrl.getRun, { params: { id: r.body.runId } });
  return run.body;
}

const tree = (dir) => {
  const out = {};
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else out[p.slice(dir.length + 1)] = readFileSync(p).toString('hex'); } };
  if (existsSync(dir)) walk(dir);
  return out;
};
const leftovers = (runId) => readdirSync(tmpdir()).filter((f) => f.includes(runId));

before(async () => {
  if (skip) return;
  fake = installFakeBtrfs(join(root, 'fake'), { mount: btrfsMount, remoteFsRoot: standby });
  sshd = await startSshd(join(root, 'sshd'), { extraConfig: [`SetEnv PATH=${fake.bin}:/usr/local/bin:/usr/bin:/bin`] });
  db = await startMariaDb(join(root, 'db'));
  Object.assign(process.env, db.env, { APP_SECRET_KEY: 'cd'.repeat(32), PATH: `${fake.bin}:${process.env.PATH}` });
  mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
  mod.ctrl = await import('../dist/controllers/replication.js');
  mod.engine = await import('../dist/services/replicationEngine.js');
  mod.secrets = await import('../dist/services/secrets.js');
  mod.db = await import('../dist/config/database.js');

  // The primary's state: nested files, a hard-linked pair, a file the state set excludes, and
  // a 2.6 MB file so a bandwidth-limited run takes measurable time.
  mkdirSync(join(statePath, 'sub'), { recursive: true });
  writeFileSync(join(statePath, 'server_ident.key'), 'ident-1');
  writeFileSync(join(statePath, 'sub', 'nested.conf'), 'nested');
  writeFileSync(join(statePath, 'sub', 'scratch.tmp'), 'excluded');
  writeFileSync(join(statePath, 'big.bin'), bigFile);
  linkSync(join(statePath, 'server_ident.key'), join(statePath, 'ident-link.key'));
  mkdirSync(join(primary, 'db'), { recursive: true });
  execFileSync('sqlite3', [sqlitePath, "CREATE TABLE clients (name TEXT); INSERT INTO clients VALUES ('clientA');"]);
});
after(async () => {
  await mod.db?.pool.end().catch(() => {});
  await sshd?.stop();
  await db?.stop();
  rmSync(root, { recursive: true, force: true });
});

// ── REP-1: credentials ────────────────────────────────────────────────────────

test('the SSH private key is stored AES-GCM encrypted and never returned by the API', { skip }, async () => {
  const t = await createTarget({ name: 'enc-check', ssh_password: 'hunter2-password' });
  const stored = db.sql(`SELECT ssh_private_key_encrypted, ssh_password_encrypted FROM replication_targets WHERE id = '${t.id}'`).trim().split('\t');
  for (const [cipher, plain] of [[stored[0], sshd.privateKey], [stored[1], 'hunter2-password']]) {
    assert.match(cipher, /^[0-9a-f]{32}:[0-9a-f]{32}:[0-9a-f]+$/, 'iv:tag:ciphertext');
    assert.ok(!cipher.includes('OPENSSH') && !cipher.includes('hunter2'));
    assert.equal(mod.secrets.decrypt(cipher), plain);
  }
  // A tampered ciphertext fails authentication instead of decrypting to garbage.
  const [iv, tag, data] = stored[0].split(':');
  const flipped = (parseInt(data[0], 16) ^ 1).toString(16) + data.slice(1);
  assert.throws(() => mod.secrets.decrypt(`${iv}:${tag}:${flipped}`));
  // Two encryptions of the same key differ (fresh IV each time).
  assert.notEqual(mod.secrets.encrypt('same'), mod.secrets.encrypt('same'));
  for (const r of [t, (await call(mod.ctrl.getTarget, { params: { id: t.id } })).body, ...(await call(mod.ctrl.getTargets)).body]) {
    assert.ok(!JSON.stringify(r).includes('OPENSSH') && !JSON.stringify(r).includes('hunter2'));
  }
  assert.equal(t.ssh_private_key_encrypted, '***REDACTED***');
  // Saving the form back with the redacted placeholder keeps the real key.
  await call(mod.ctrl.updateTarget, { params: { id: t.id }, body: { ssh_private_key: '***REDACTED***', name: 'enc-check-2' } });
  const after = db.sql(`SELECT ssh_private_key_encrypted FROM replication_targets WHERE id = '${t.id}'`).trim();
  assert.equal(mod.secrets.decrypt(after), sshd.privateKey);
  await call(mod.ctrl.deleteTarget, { params: { id: t.id } });
});

// ── REP-1 + REP-3: a real run and its history ─────────────────────────────────

let mainTarget;
test('a run copies the state paths to the standby over SSH/rsync and records it in the run history', { skip }, async () => {
  await setStateSet({ include_paths: [statePath], repo_paths: [], exclude_patterns: ['*.tmp'], db: { type: 'sqlite', sqlite_path: sqlitePath } });
  mainTarget = await createTarget({ bandwidth_limit_mbps: 1, verify_after_sync: true });
  const inodeBefore = statSync(sqlitePath).ino;
  const t0 = Date.now();
  const run = await runToEnd(mainTarget.id);
  assert.equal(run.status, 'success', run.error_message);
  assert.ok(Date.now() - t0 < 30_000, 'no step waits out a timeout');
  // The standby has the state tree under target_root_path, minus the excluded file.
  const remote = join(standby, statePath);
  const want = tree(statePath); delete want['sub/scratch.tmp'];
  assert.deepEqual(tree(remote), want);
  assert.equal(statSync(join(remote, 'ident-link.key')).ino, statSync(join(remote, 'server_ident.key')).ino, 'hard links are kept (-H)');
  // The SQLite snapshot was taken and moved into place on the standby (same path; here the same host,
  // so the file was replaced by the snapshot: new inode, same data).
  assert.notEqual(statSync(sqlitePath).ino, inodeBefore, run.details_json.log);
  assert.equal(execFileSync('sqlite3', [sqlitePath, 'SELECT name FROM clients'], { encoding: 'utf-8' }).trim(), 'clientA');
  assert.equal(readdirSync(standby).filter((f) => f.startsWith('repl_db_tmp_')).length, 0);
  // Run history.
  assert.equal(run.trigger_type, 'manual');
  assert.equal(run.step, 'completed');
  assert.equal(run.progress, 100);
  assert.ok(run.finished_at && run.snapshot_timestamp, 'finished and snapshot times recorded');
  assert.ok(run.bytes_sent >= bigFile.length, `bytes_sent ${run.bytes_sent}`);
  assert.equal(run.error_message, null);
  // The step log is kept with the run.
  assert.match(run.details_json.log, /preflight: testing SSH connectivity/);
  assert.match(run.details_json.log, /syncing state path/);
  assert.match(run.details_json.log, /creating SQLite snapshot/);
  assert.match(run.details_json.log, /Completed successfully/);
  assert.doesNotMatch(run.details_json.log, /Warning|ERROR/);
  // Lag: how far behind the primary the standby is when the run ends, measured from the point in time
  // that was replicated (the snapshot). The 1 Mbit/s limit makes the copy take over two seconds.
  const expected = Number(db.sql(`SELECT TIMESTAMPDIFF(SECOND, snapshot_timestamp, finished_at) FROM replication_runs WHERE id = '${run.id}'`));
  assert.ok(expected >= 2, `the bandwidth-limited copy took ${expected}s`);
  assert.ok(Math.abs(run.lag_seconds - expected) <= 1, `lag_seconds ${run.lag_seconds}, expected ~${expected}`);
  // The success event, and no credentials left in the temp directory.
  assert.match(db.sql(`SELECT type, severity FROM replication_events WHERE target_id = '${mainTarget.id}'`), /run_finished\tinfo/);
  assert.deepEqual(leftovers(run.id), []);
  // Status and run list show it.
  const status = (await call(mod.ctrl.getStatus)).body.find((s) => s.target.id === mainTarget.id);
  assert.equal(status.lastRun.id, run.id);
  assert.equal(status.lastRun.status, 'success');
  assert.equal(status.lastRun.lag_seconds, run.lag_seconds);
  assert.equal(status.isRunning, false);
  assert.ok(!JSON.stringify(status).includes('OPENSSH'));
  const runs = (await call(mod.ctrl.getRuns, { query: { target_id: mainTarget.id } })).body;
  assert.deepEqual(runs.map((r) => r.id), [run.id]);
});

test('a second run is incremental: changes and deletions reach the standby', { skip }, async () => {
  writeFileSync(join(statePath, 'sub', 'nested.conf'), 'nested v2');
  rmSync(join(statePath, 'ident-link.key'));
  writeFileSync(join(statePath, 'new.conf'), 'new');
  await call(mod.ctrl.updateTarget, { params: { id: mainTarget.id }, body: { bandwidth_limit_mbps: 0 } });
  const run = await runToEnd(mainTarget.id);
  assert.equal(run.status, 'success', run.error_message);
  const want = tree(statePath); delete want['sub/scratch.tmp'];
  assert.deepEqual(tree(join(standby, statePath)), want);
  assert.ok(run.bytes_sent < bigFile.length, `only the changes were sent (${run.bytes_sent} bytes)`);
  const runs = (await call(mod.ctrl.getRuns, { query: { target_id: mainTarget.id } })).body;
  assert.equal(runs.length, 2);
});

test('only one run per target at a time', { skip }, async () => {
  const first = await mod.engine.replicationEngine.runTarget(mainTarget.id, 'schedule');
  await assert.rejects(mod.engine.replicationEngine.runTarget(mainTarget.id, 'hook'), /already in progress/);
  assert.equal(mod.engine.replicationEngine.isRunning(mainTarget.id), true);
  await waitIdle(mainTarget.id);
  assert.equal(db.sql(`SELECT status, trigger_type FROM replication_runs WHERE id = '${first}'`).trim(), 'success\tschedule');
});

// ── REP-1: host key pinning and failures ─────────────────────────────────────

test('a standby presenting a different host key than the pinned one is refused', { skip }, async () => {
  const other = join(root, 'otherkey');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', other, '-C', '']);
  const otherPub = readFileSync(`${other}.pub`, 'utf-8').trim().split(' ').slice(0, 2).join(' ');
  const dest = join(root, 'standby-mitm');
  const t = await createTarget({ name: 'mitm', ssh_known_host_fingerprint: otherPub, target_root_path: dest });
  const run = await runToEnd(t.id);
  assert.equal(run.status, 'failed');
  assert.equal(run.step, 'failed');
  assert.match(run.error_message, /Host key verification failed/);
  assert.ok(run.finished_at);
  assert.ok(!existsSync(dest), 'nothing was written to the standby');
  assert.match(run.details_json.log, /ERROR: SSH exec failed/);
  assert.match(db.sql(`SELECT type, severity FROM replication_events WHERE target_id = '${t.id}'`), /failed\tcritical/);
  assert.deepEqual(leftovers(run.id), [], 'the decrypted key and known_hosts file are removed after a failure too');
  const status = (await call(mod.ctrl.getStatus)).body.find((s) => s.target.id === t.id);
  assert.equal(status.lastRun.status, 'failed');
  await call(mod.ctrl.deleteTarget, { params: { id: t.id } });
});

test('an unreachable standby fails the run with the error recorded', { skip }, async () => {
  const t = await createTarget({ name: 'gone', port: await freePort() });
  const run = await runToEnd(t.id);
  assert.equal(run.status, 'failed');
  assert.match(run.error_message, /SSH exec failed.*(refused|closed)/is);
  await call(mod.ctrl.deleteTarget, { params: { id: t.id } });
});

test('a standby service command with shell syntax is refused before anything runs', { skip }, async () => {
  const pwned = join(root, 'pwned');
  const t = await createTarget({ name: 'inject', standby_service_mode: 'stopped', service_stop_cmd: `systemctl stop x; touch ${pwned}` });
  const run = await runToEnd(t.id);
  assert.equal(run.status, 'failed');
  assert.match(run.error_message, /Refused to run service_stop_cmd/);
  assert.ok(!existsSync(pwned));
  await call(mod.ctrl.deleteTarget, { params: { id: t.id } });
});

// ── REP-2: btrfs send/receive ────────────────────────────────────────────────

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function makeSubvol(rel, content) {
  mkdirSync(join(btrfsMount, rel, 'C'), { recursive: true });
  writeFileSync(join(btrfsMount, rel, 'C', 'file.txt'), content);
}
// Two clients; both took a backup at the same minute (same folder name), as scheduled backups do.
const subvols = [
  { id: 256, gen: 10, uuid: uuid(1), parent: null, rel: 'storage/clientA/261108-1000' },
  { id: 257, gen: 11, uuid: uuid(2), parent: null, rel: 'storage/clientB/261108-1000' },
  { id: 258, gen: 20, uuid: uuid(3), parent: uuid(1), rel: 'storage/clientA/261109-1100' },
  { id: 259, gen: 21, uuid: uuid(4), parent: uuid(2), rel: 'storage/clientB/261109-1100' },
];
let btrfsTarget;
const sends = () => fake.calls().filter((c) => c.tool === 'btrfs' && c.args[0] === 'send').map((c) => c.args.map((a) => a.replace(`${btrfsMount}/`, '')));
const receives = () => fake.calls().filter((c) => c.tool === 'btrfs' && c.args[0] === 'receive').map((c) => c.args[1]);

test('auto mode detects btrfs and replicates every backup subvolume by send/receive, incrementally', { skip }, async () => {
  for (const s of subvols) makeSubvol(s.rel, `data of ${s.rel}`);
  fake.configure({ subvols });
  fake.clearCalls();
  await setStateSet({ include_paths: [], repo_paths: [], exclude_patterns: [], db: { type: 'sqlite', sqlite_path: '' } });
  btrfsTarget = await createTarget({ name: 'btrfs', btrfs_mode: 'auto', target_repo_paths_map: { [storage]: remoteStorage } });
  const run = await runToEnd(btrfsTarget.id);
  assert.equal(run.status, 'success', `${run.error_message}\n${run.details_json.log}`);
  // Detection ran on the storage folder.
  assert.ok(fake.calls().some((c) => c.tool === 'findmnt' && c.args.includes('FSTYPE') && c.args.includes(storage)));
  // Oldest generation first; a backup whose parent is on the standby is sent incrementally against it.
  assert.deepEqual(sends(), [
    ['send', 'storage/clientA/261108-1000'],
    ['send', 'storage/clientB/261108-1000'],
    ['send', '-p', 'storage/clientA/261108-1000', 'storage/clientA/261109-1100'],
    ['send', '-p', 'storage/clientB/261108-1000', 'storage/clientB/261109-1100'],
  ]);
  assert.deepEqual(receives(), ['clientA', 'clientB', 'clientA', 'clientB'].map((c) => `${remoteStorage}/${c}`));
  // Both clients' backups are on the standby, with their own contents.
  for (const s of subvols) {
    assert.equal(readFileSync(join(standby, 'repl', s.rel, 'C', 'file.txt'), 'utf-8'), `data of ${s.rel}`);
  }
  assert.match(run.details_json.log, /btrfs: done — 4 sent, 0 already present, 0 failed/);
  assert.ok(!fake.calls().some((c) => c.args.includes('rsync')), 'rsync was not used for the btrfs path');
});

test('the next btrfs run sends only new backups, incrementally against what the standby has', { skip }, async () => {
  const next = { id: 260, gen: 30, uuid: uuid(5), parent: uuid(3), rel: 'storage/clientA/261110-1200' };
  makeSubvol(next.rel, 'newest');
  fake.configure({ subvols: [...subvols, next] });
  fake.clearCalls();
  const run = await runToEnd(btrfsTarget.id);
  assert.equal(run.status, 'success', run.error_message);
  assert.deepEqual(sends(), [['send', '-p', 'storage/clientA/261109-1100', 'storage/clientA/261110-1200']]);
  assert.match(run.details_json.log, /btrfs: done — 1 sent, 4 already present, 0 failed/);
  assert.equal(readFileSync(join(standby, 'repl', next.rel, 'C', 'file.txt'), 'utf-8'), 'newest');
  subvols.push(next);
});

test('a subvolume that fails to send fails the run (the others are still sent)', { skip }, async () => {
  const a = { id: 261, gen: 40, uuid: uuid(6), parent: uuid(4), rel: 'storage/clientB/261111-0900' };
  const b = { id: 262, gen: 41, uuid: uuid(7), parent: uuid(5), rel: 'storage/clientA/261111-0900' };
  makeSubvol(a.rel, 'b-new'); makeSubvol(b.rel, 'a-new');
  fake.configure({ subvols: [...subvols, a, b], failSend: ['261111-0900'] });
  fake.clearCalls();
  let run = await runToEnd(btrfsTarget.id);
  assert.equal(run.status, 'failed', 'missing backups on the standby are not reported as a successful replication');
  assert.match(run.error_message, /failed for 2 of 2 new subvolumes/);
  assert.match(run.details_json.log, /send ioctl failed/);
  assert.match(db.sql(`SELECT type FROM replication_events WHERE target_id = '${btrfsTarget.id}' ORDER BY created_at`), /failed/);
  // Once sending works again the next run catches up.
  fake.configure({ failSend: [] });
  run = await runToEnd(btrfsTarget.id);
  assert.equal(run.status, 'success', run.error_message);
  assert.equal(readFileSync(join(standby, 'repl', a.rel, 'C', 'file.txt'), 'utf-8'), 'b-new');
  assert.equal(readFileSync(join(standby, 'repl', b.rel, 'C', 'file.txt'), 'utf-8'), 'a-new');
});

test('auto mode on a non-btrfs path, and rsync mode on a btrfs path, use rsync', { skip }, async () => {
  // Not on btrfs: the plain storage folder is rsynced.
  const plain = join(primary, 'plain-storage');
  mkdirSync(join(plain, 'clientC', '261108-1000'), { recursive: true });
  writeFileSync(join(plain, 'clientC', '261108-1000', 'f'), 'plain');
  const remotePlain = join(standby, 'repl', 'plain-storage');
  const t = await createTarget({ name: 'auto-plain', btrfs_mode: 'auto', target_repo_paths_map: { [plain]: remotePlain } });
  fake.clearCalls();
  let run = await runToEnd(t.id);
  assert.equal(run.status, 'success', run.error_message);
  assert.deepEqual(sends(), []);
  assert.equal(readFileSync(join(remotePlain, 'clientC', '261108-1000', 'f'), 'utf-8'), 'plain');
  // rsync mode never looks at the file system and never sends.
  const forced = join(standby, 'repl-forced');
  await call(mod.ctrl.updateTarget, { params: { id: t.id }, body: { btrfs_mode: 'rsync', target_repo_paths_map: { [storage]: forced } } });
  fake.clearCalls();
  run = await runToEnd(t.id);
  assert.equal(run.status, 'success', run.error_message);
  assert.deepEqual(fake.calls().filter((c) => c.tool === 'findmnt' || c.args[0] === 'send'), []);
  assert.equal(readFileSync(join(forced, 'clientA', '261108-1000', 'C', 'file.txt'), 'utf-8'), 'data of storage/clientA/261108-1000');
  await call(mod.ctrl.deleteTarget, { params: { id: t.id } });
});

test('btrfs_send mode checks for btrfs on the standby and falls back to rsync when there are no subvolumes', { skip }, async () => {
  const empty = join(btrfsMount, 'empty-storage');
  mkdirSync(join(empty, 'x'), { recursive: true });
  writeFileSync(join(empty, 'x', 'f'), 'loose');
  const t = await createTarget({ name: 'forced-btrfs', btrfs_mode: 'btrfs_send', target_repo_paths_map: { [empty]: join(standby, 'repl', 'empty-storage') } });
  fake.clearCalls();
  const run = await runToEnd(t.id);
  assert.equal(run.status, 'success', run.error_message);
  assert.match(run.details_json.log, /checking btrfs-progs on remote/);
  assert.match(run.details_json.log, /no subvolumes found — falling back to rsync/);
  assert.equal(readFileSync(join(standby, 'repl', 'empty-storage', 'x', 'f'), 'utf-8'), 'loose');
  await call(mod.ctrl.deleteTarget, { params: { id: t.id } });
});
