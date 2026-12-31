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
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/config/database.js', { namedExports: { query: async () => [], pool: {} } });
mock.module('../dist/utils/privileged.js', { namedExports: { runHelper: async () => ({ stdout: '', stderr: '' }) } });
mock.module('../dist/services/urbackup.js', { namedExports: { UrBackupService: class {} } });
const { waitForResult, withoutPackageSource, packageSource } = await import('../dist/services/urbackupAutoUpdate.js');
const { isNewer, latestUrBackupRelease } = await import('../dist/services/urbackupRelease.js');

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

// What apt-cache policy prints with and without a repository that has the package.
const POLICY = (source) => `urbackup-server:
  Installed: 1
  Candidate: 1
  Version table:
 *** 1 500
${source ? `        500 ${source}\n` : ''}        100 /var/lib/dpkg/status`;

const stubs = (before, after, { aptFails = false, restartFails = false, source = 'https://repo.invalid/ubuntu noble/main amd64 Packages' } = {}) => `
  apt-cache() { echo '${POLICY(source)}'; }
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

test('without a package source "nothing to upgrade" is not reported as up to date', () => {
  const r = helperShell(stubs('2.5.34', '2.5.34', { source: '' }));
  assert.match(r.stdout, /^FAILED: no package source for urbackup-server.*\(installed: 2\.5\.34\)$/m);
  assert.doesNotMatch(r.stdout, /SUCCESS|systemctl restart/);
  assert.match(r.stdout, /rc=1/);
  for (const source of ['http://repo.invalid/debian bookworm/main amd64 Packages', 'file:/srv/repo ./ Packages', 'mirror+https://repo.invalid ./ Packages']) {
    assert.match(helperShell(stubs('1', '1', { source })).stdout, /^SUCCESS: UrBackup server is up to date/m, source);
  }
});

test('St0r then compares with the latest release, and never guesses', async () => {
  const { stdout } = helperShell(stubs('2.5.34', '2.5.34', { source: '' }));
  const line = stdout.split('\n').find((l) => l.startsWith('FAILED')); // the helper's own words, so the two cannot drift apart
  const say = (have, newest, source = 'none') => withoutPackageSource(line, async () => have, async () => newest, async () => source);
  assert.match(await say('2.5.34', '2.5.39'), /^FAILED: UrBackup 2\.5\.39 is available, 2\.5\.34 is installed.*by hand$/);
  assert.match(await say('2.5.34', '2.5.39', 'available'), /so add UrBackup's package source on the About page, or install it by hand$/);
  assert.match(await say('2.5.39', '2.5.39'), /^SUCCESS: UrBackup server is up to date \(2\.5\.39, compared/);
  assert.match(await say('2.5.34', null), /^FAILED: no package source.*could not be compared either$/);
  assert.match(await say(null, '2.5.39'), /^FAILED/);
  const never = async () => { throw new Error('asked GitHub although apt has a source'); };
  for (const other of ['SUCCESS: UrBackup server is up to date (1)', 'FAILED: UrBackup server update failed']) assert.equal(await withoutPackageSource(other, never, never), other);
});

test('package versions compare by their upstream part', () => {
  for (const [latest, installed] of [['2.5.40', '2.5.39.0-1ubuntu1~noble'], ['2.5.39', '2.5.9'], ['2.6', '2.5.39-1'], ['3.0.0', '2.9.9']]) assert.ok(isNewer(latest, installed), `${latest} > ${installed}`);
  for (const [latest, installed] of [['2.5.39', '2.5.39.0-1ubuntu1~noble'], ['2.5.39', '2.5.39'], ['2.5.39', '2.5.40.0-1']]) assert.ok(!isNewer(latest, installed), `${latest} <= ${installed}`);
});

test('the latest release is a version or null, whatever GitHub answers', async (t) => {
  const answer = (body, ok = true) => t.mock.method(globalThis, 'fetch', async () => ({ ok, json: async () => body }));
  answer({ tag_name: '2.5.39' }); assert.equal(await latestUrBackupRelease(), '2.5.39');
  answer({ tag_name: 'v2.5.40' }); assert.equal(await latestUrBackupRelease(), '2.5.40');
  for (const bad of [{ tag_name: 'nightly' }, { tag_name: '2.5.39; reboot' }, {}, null]) { answer(bad); assert.equal(await latestUrBackupRelease(), null, JSON.stringify(bad)); }
  answer({ tag_name: '2.5.39' }, false); assert.equal(await latestUrBackupRelease(), null);
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); }); assert.equal(await latestUrBackupRelease(), null);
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

// ── UrBackup's package source for Debian ──
const installSh = join(import.meta.dirname, '..', '..', 'install.sh');
const block = (file) => /# >>> UrBackup package source for Debian[\s\S]*# <<< UrBackup package source for Debian\n/.exec(readFileSync(file, 'utf-8'))?.[0];

test('install.sh and the helper carry the same package source and key', () => {
  assert.ok(block(helper));
  assert.equal(block(installSh), block(helper));
  assert.match(block(helper), /URIs: https:\/\/download\.opensuse\.org\/repositories\/home:\/uroni\//);
});

/** Run `body` in the helper as a Debian server: apt is faked, and its files go to a scratch folder ($T). */
function debian(body, { os = 'ID=debian\nVERSION_ID="12"', arch = 'amd64', update = 'return 0', has = true, installed = '2.5.34' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'st0r-source-'));
  writeFileSync(join(dir, 'os-release'), `${os}\n`);
  const r = helperShell(`T='${dir}'; URBACKUP_SOURCE_FILE=$T/s.sources; URBACKUP_PIN_FILE=$T/pin
    eval "real_$(declare -f urbackup_debian_suite)"; urbackup_debian_suite() { real_urbackup_debian_suite "$T/os-release"; }
    dpkg() { echo '${arch}'; }; dpkg-query() { echo -n '${installed}'; }
    apt-get() { echo "apt-get $*" >> "$T/calls"; ${update}; }
    apt-cache() { printf 'urbackup-server:\\n  Installed: 1\\n'; if [ -f "$URBACKUP_SOURCE_FILE" ] && ${has}; then echo "        -1 $(sed -n 's/^URIs: //p' "$URBACKUP_SOURCE_FILE" | sed 's,/$,,') ./ Packages"; fi; echo '        100 /var/lib/dpkg/status'; }
    ${body}`);
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf-8') : null);
  const out = { ...r, source: read('s.sources'), pin: read('pin'), calls: read('calls'), mode: read('s.sources') && statSync(join(dir, 's.sources')).mode & 0o777 };
  rmSync(dir, { recursive: true, force: true });
  return out;
}

test('adding the source writes it with its own key, and only urbackup-server may come from it', () => {
  for (const v of ['12', '13']) {
    const r = debian('main urbackup-add-source', { os: `ID=debian\nVERSION_ID="${v}"` });
    assert.match(r.stdout, new RegExp(`^SUCCESS: added UrBackup's package source \\(Debian_${v}\\)$`, 'm'), r.stderr);
    assert.match(r.source, new RegExp(`^URIs: https://download\\.opensuse\\.org/repositories/home:/uroni/Debian_${v}/$`, 'm'));
    assert.match(r.source, /^Signed-By:\n -----BEGIN PGP PUBLIC KEY BLOCK-----\n \.\n mQEN/m, 'the key is part of the source, not of the keys apt trusts for everything');
    assert.doesNotMatch(r.source, /trusted=|Trusted:|Allow-Insecure/i);
    assert.match(r.pin, new RegExp(`^Package: \\*\\nPin: release o=obs://build\\.opensuse\\.org/home:uroni/Debian_${v}\\nPin-Priority: -1$`, 'm'));
    assert.match(r.pin, /^Package: urbackup-server\nPin: release .*\nPin-Priority: 500$/m);
    assert.equal(r.mode, 0o644);
    assert.doesNotMatch(r.calls, /install/, 'it installs nothing');
  }
});

test('a source apt does not accept, or without the package, leaves no files behind', () => {
  for (const bad of [{ update: 'echo "W: GPG error: NO_PUBKEY"; return 100' }, { has: false }]) {
    const r = debian('main urbackup-add-source', bad);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /could not be added/);
    assert.equal(r.source, null); assert.equal(r.pin, null);
  }
});

test('no source is added on another system, without UrBackup, or when apt already has one', () => {
  for (const other of [{ os: 'ID=debian\nVERSION_ID="11"' }, { os: 'ID=debian' }, { os: 'ID=ubuntu\nVERSION_ID="12"' }, { os: 'ID=raspbian\nVERSION_ID="12"' }, { arch: 's390x' }]) {
    const r = debian('main urbackup-add-source', other);
    assert.match(r.stderr, /Debian 12 and 13 only/, JSON.stringify(other)); assert.equal(r.source, null);
  }
  assert.match(debian('main urbackup-add-source', { installed: '' }).stderr, /not installed/);
  const twice = debian('main urbackup-add-source; main urbackup-add-source');
  assert.match(twice.stdout, /^SUCCESS: apt already has a package source/m);
  assert.notEqual(debian('main urbackup-add-source x').status, 0, 'it takes no arguments');
});

test('an update keeps the source current, and respects one that was switched off or removed', () => {
  const after = (change) => debian(`main urbackup-add-source; ${change}; urbackup_refresh_source`).source;
  assert.match(after(`sed -i 's/Debian_12/Debian_11/; s/mQEN/old/' "$URBACKUP_SOURCE_FILE"`), /Debian_12\/$[\s\S]* mQEN/m);
  assert.match(after(`sed -i 's/Debian_12/Debian_11/; s/^Suites/Enabled: no\\nSuites/' "$URBACKUP_SOURCE_FILE"`), /Debian_11/);
  assert.equal(after('rm "$URBACKUP_SOURCE_FILE"'), null);
});

test('St0r offers the source only where it can be added', async () => {
  const ask = (os, { policy = POLICY('').replace('Installed: 1', 'Installed: 2.5.34'), arch = 'amd64' } = {}) =>
    packageSource(async (cmd) => (cmd === 'dpkg' ? `${arch}\n` : policy), async () => os);
  assert.equal(await ask('ID=debian\nVERSION_ID="12"\n'), 'available');
  assert.equal(await ask('PRETTY_NAME="Debian"\nVERSION_ID="13"\nID=debian\n'), 'available');
  for (const os of ['ID=debian\nVERSION_ID="11"', 'ID=debian', 'ID=ubuntu\nVERSION_ID="24.04"', 'ID=raspbian\nVERSION_ID="12"']) assert.equal(await ask(os), 'none', os);
  assert.equal(await ask('ID=debian\nVERSION_ID="12"', { arch: 's390x' }), 'none');
  assert.equal(await ask('ID=debian\nVERSION_ID="12"', { policy: 'urbackup-server:\n  Installed: (none)\n' }), 'none');
  assert.equal(await ask('ID=debian\nVERSION_ID="12"', { policy: POLICY('https://repo.invalid ./ Packages') }), 'configured');
  assert.equal(await ask('ID=debian\nVERSION_ID="12"', { policy: POLICY('').replace('        100', '        -1 https://repo.invalid ./ Packages\n        100') }), 'configured');
  assert.equal(await packageSource(async () => { throw new Error('no apt'); }), 'unknown');
});
