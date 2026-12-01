// npm run build && node --experimental-test-module-mocks --test tests/urbackup-server-update.test.mjs
// The UrBackup server update (URB-5): st0r-helper starts it as a transient unit and St0r waits for its result.
//
// Regression: the helper used to hand systemd-run an inline `bash -c '...'` script. systemd-run replaces
// ${VAR} in its command line with its own (empty) environment, so `-f="\${Version}"` became a lone
// backslash and the script was a syntax error. Every scheduled update failed, and St0r only said
// "no result within 30 minutes".
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/config/database.js', { namedExports: { query: async () => [], pool: {} } });
mock.module('../dist/utils/privileged.js', { namedExports: { runHelper: async () => ({ stdout: '', stderr: '' }) } });
mock.module('../dist/services/urbackup.js', { namedExports: { UrBackupService: class {} } });
const { waitForResult } = await import('../dist/services/urbackupAutoUpdate.js');

const helper = join(import.meta.dirname, '..', '..', 'setup', 'st0r-helper.sh');

/** Source the helper (which runs nothing), stub commands as shell functions, run `body`. */
function helperShell(body) {
  return spawnSync('bash', ['-c', `source "$HELPER"; set +e; id() { echo 0; }; ${body}`],
    { env: { ...process.env, HELPER: helper }, encoding: 'utf-8' });
}

test('the unit runs a helper action, never a script systemd-run would rewrite', () => {
  const r = helperShell(`start_unit() { printf '%s\\n' "$@"; }; main urbackup-server-update`);
  assert.equal(r.status, 0, r.stderr);
  const args = r.stdout.trim().split('\n');
  assert.deepEqual(args.slice(0, 2), ['urbackup-server-pkg-update', '/var/log/urbackup-server-update.log']);
  assert.equal(args[2], helper, 'the unit runs this helper itself');
  assert.equal(args[3], 'urbackup-server-update-run');
  for (const a of args) assert.doesNotMatch(a, /\$/, `systemd-run would substitute in: ${a}`);
  // No action hands systemd-run an inline shell script that uses variables.
  const src = readFileSync(helper, 'utf-8');
  for (const m of src.matchAll(/start_unit [^\n]*\\\n([^\n]*)/g)) {
    if (/bash -c/.test(m[1])) assert.doesNotMatch(m[1], /\$/, `inline script with variables: ${m[1].trim()}`);
  }
});

const stubs = (before, after, { aptFails = false, restartFails = false } = {}) => `
  n=0
  dpkg-query() { n=$((n+1)); if [ -f "$T/upgraded" ]; then echo -n "${after}"; else echo -n "${before}"; fi; }
  apt-get() { echo "apt-get $*"; ${aptFails ? 'return 100' : `[ "$1" = install ] && [ "${before}" != "${after}" ] && touch "$T/upgraded"; return 0`}; }
  systemctl() { echo "systemctl $*"; ${restartFails ? 'return 1' : 'return 0'}; }
  T=$(mktemp -d); main urbackup-server-update-run; echo "rc=$?"; rm -rf "$T"`;

test('already up to date: SUCCESS, and UrBackup is not restarted', () => {
  const r = helperShell(stubs('2.5.38.0-1', '2.5.38.0-1'));
  assert.match(r.stdout, /^Installed: 2\.5\.38\.0-1$/m);
  assert.match(r.stdout, /^SUCCESS: UrBackup server is up to date \(2\.5\.38\.0-1\)$/m);
  assert.doesNotMatch(r.stdout, /systemctl restart/);
  assert.match(r.stdout, /rc=0/);
});

test('a newer package: SUCCESS with both versions, and UrBackup is restarted', () => {
  const r = helperShell(stubs('2.5.38.0-1', '2.5.39.0-1'));
  assert.match(r.stdout, /apt-get install -y --only-upgrade urbackup-server/);
  assert.match(r.stdout, /^systemctl restart urbackupsrv$/m);
  assert.match(r.stdout, /^SUCCESS: UrBackup server updated from 2\.5\.38\.0-1 to 2\.5\.39\.0-1 and restarted$/m);
});

test('apt failing or the restart failing end in a FAILED line', () => {
  assert.match(helperShell(stubs('1', '1', { aptFails: true })).stdout, /^FAILED: UrBackup server update failed$/m);
  assert.match(helperShell(stubs('1', '2', { restartFails: true })).stdout, /^FAILED: UrBackup server updated to 2 but did not restart$/m);
});

test('the run action takes no arguments', () => {
  const r = helperShell('main urbackup-server-update-run extra');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /takes 0 argument/);
});

test('St0r returns the unit\'s result line', async () => {
  let reads = 0;
  const r = await waitForResult({ pollMs: 1, readLog: async () => (++reads < 3 ? 'Installed: 1\n' : 'Installed: 1\nSUCCESS: UrBackup server is up to date (1)\n'), unitRunning: async () => true });
  assert.equal(r, 'SUCCESS: UrBackup server is up to date (1)');
});

test('a unit that stops without a result fails at once with its last log line', async () => {
  const start = Date.now();
  const r = await waitForResult({
    pollMs: 1, timeoutMs: 60_000,
    readLog: async () => "/bin/bash: -c: line 13: syntax error near unexpected token `('\n",
    unitRunning: async () => false,
  });
  assert.match(r, /^FAILED: the update stopped without a result: \/bin\/bash: -c: line 13: syntax error/);
  assert.ok(Date.now() - start < 5000, 'did not wait for the timeout');
});

test('a result written as the unit stops is still found', async () => {
  let reads = 0;
  const r = await waitForResult({ pollMs: 1, readLog: async () => (++reads < 2 ? '' : 'FAILED: UrBackup server update failed\n'), unitRunning: async () => false });
  assert.equal(r, 'FAILED: UrBackup server update failed');
});

test('a unit still running past the timeout reports the timeout', async () => {
  const r = await waitForResult({ pollMs: 1, timeoutMs: 20, readLog: async () => 'Installed: 1\n', unitRunning: async () => true });
  assert.match(r, /^FAILED: no result within 0 minutes/);
});
