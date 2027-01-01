// npm run build && node tests/installer-wrapper.test.mjs
// UrBackup's installers keep an existing client's settings (old name and key),
// so St0r's downloads remove them first. Nothing here touches the real system:
// the Linux header runs against a temp dir, with `id` and `systemctl` stubbed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { historyAddress, identityLines, linuxWrapperHeader, windowsWrapperScript, nsisString, buildWindowsWrapper, readInstaller, MAX_INSTALLER_BYTES, DESKTOP_UI_EXE } from '../dist/services/installerWrapper.js';

test('the Linux header removes the old client settings and runs the installer that follows it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'st0r-wrap-'));
  try {
    const p = join(dir, 'var', 'urbackup');
    mkdirSync(join(p, 'data'), { recursive: true });
    writeFileSync(join(p, 'data', 'settings.cfg'), 'computername=[object Object]\n');
    writeFileSync(join(p, 'server_idents.txt'), 'old\n');
    writeFileSync(join(p, 'urbackup_ecdsa409k1.pub'), 'keep\n');
    // A stand-in for UrBackup's installer, with binary bytes after a marker line
    // the way makeself appends its archive.
    const out = join(dir, 'ran');
    const payload = Buffer.concat([
      Buffer.from(`#!/bin/sh\necho "$@" > "${out}"\nexit 0\n#BIN\n`),
      Buffer.from([0, 255, 10, 13, 0, 1, 2, 10]),
    ]);
    const header = linuxWrapperHeader("Jen's PC").replaceAll('/usr/local/var/urbackup', p);
    const script = join(dir, 'install.sh');
    writeFileSync(script, Buffer.concat([Buffer.from(header), payload]));

    // Not root: refuses and changes nothing.
    const asUser = spawnSync('sh', [script], { encoding: 'utf8' });
    assert.notEqual(asUser.status, 0);
    assert.ok(existsSync(join(p, 'data', 'settings.cfg')));

    // Pretend to be root, and record instead of stopping a real service.
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'id'), '#!/bin/sh\necho 0\n', { mode: 0o755 });
    writeFileSync(join(bin, 'systemctl'), `#!/bin/sh\necho "$@" >> "${dir}/systemctl"\n`, { mode: 0o755 });
    execFileSync('sh', [script, '--force', 'x y'], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(readFileSync(join(dir, 'systemctl'), 'utf8'), 'stop urbackupclientbackend.service\n');
    assert.equal(readFileSync(out, 'utf8'), '--force x y\n');
    assert.ok(!existsSync(join(p, 'data')), 'old settings removed');
    assert.ok(!existsSync(join(p, 'server_idents.txt')), 'old server identity removed');
    assert.ok(existsSync(join(p, 'urbackup_ecdsa409k1.pub')), 'other files kept');

    // The payload is extracted byte for byte.
    const skip = Number(/tail -n \+(\d+)/.exec(header)[1]);
    const extracted = execFileSync('sh', ['-c', `tail -n +${skip} "$0"`, script]);
    assert.deepEqual(extracted, payload);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('NSIS strings cannot break out or expand variables', () => {
  assert.equal(nsisString('a"b`c\nd'), 'a b c d');
  assert.equal(nsisString('$PROGRAMFILES'), '$$PROGRAMFILES');
  const nsi = windowsWrapperScript('Jen $R0 "x"', '/tmp/in.exe', '/tmp/out.exe');
  assert.match(nsi, /Name "UrBackup Client \(Jen \$\$R0 {2}x \)"/);
  assert.match(nsi, /Uninstall\.exe" \/S _\?=\$OLD/);
  assert.match(nsi, /StrCpy \$R1 \$R0 "" -9/);
  assert.match(nsi, /\$R1 != "\\UrBackup"/);
});

const hasMakensis = spawnSync('makensis', ['-VERSION']).status === 0;

test('the Windows wrapper builds and carries the original installer unchanged', { skip: !hasMakensis && 'makensis not installed' }, async () => {
  const inner = Buffer.concat([Buffer.from('MZ fake installer '), Buffer.alloc(4096, 7), Buffer.from('computername=jens house')]);
  const built = await buildWindowsWrapper(inner, 'jens house');
  try {
    const exe = readFileSync(built.path);
    assert.equal(exe.subarray(0, 2).toString(), 'MZ');
    assert.ok(exe.includes(inner), 'inner installer stored uncompressed and unchanged');
  } finally {
    await built.cleanup();
  }
  assert.ok(!existsSync(built.path), 'temp files removed');
});

test('the St0r Desktop UI is only in the installer that asks for it, and has its own uninstaller', () => {
  const plain = windowsWrapperScript('PC', '/tmp/in.exe', '/tmp/out.exe');
  assert.doesNotMatch(plain, /St0r-Desktop|St0r Desktop UI|WriteUninstaller|Section "Uninstall"/);

  const nsi = windowsWrapperScript('PC', '/tmp/in.exe', '/tmp/out.exe', '/srv/St0r-Desktop.exe');
  assert.match(nsi, /File "\/oname=St0r-Desktop\.exe" "\/srv\/St0r-Desktop\.exe"/);
  // After the UrBackup client is in place, never instead of it.
  assert.ok(nsi.indexOf('File "/oname=St0r-Desktop.exe"') > nsi.indexOf('UrBackupClientSetup.exe" /S'));
  // The version it is listed under is the one the program shows on its Settings page.
  const version = /"DisplayVersion" "([\d.]+)"/.exec(nsi)[1];
  assert.ok(readFileSync(new URL('../../desktop/src/pages.h', import.meta.url), 'utf8').includes(`L"Desktop UI ${version}"`), version);
  // On the desktop and in the Start menu, and opened when done, but not as administrator or after a silent install.
  for (const place of ['$DESKTOP', '$SMPROGRAMS']) {
    assert.ok(nsi.includes(`CreateShortcut "${place}\\St0r Desktop UI.lnk"`), place);
    assert.ok(nsi.includes(`Delete "${place}\\St0r Desktop UI.lnk"`), `${place} uninstall`);
  }
  assert.match(nsi, /\$\{IfNot\} \$\{Silent\}\s+Exec '"\$WINDIR\\explorer\.exe" /);
  // UrBackup's own tray program asks the user before a restore overwrites files: it must still start with Windows.
  // The app itself starts with Windows only when chosen, and never touches UrBackup's entry.
  assert.match(nsi, /\$\{If\} \$TRAY == 1\s+WriteRegStr HKLM "[^"]+\\Run" "St0r Desktop UI" '"[^"]+St0r-Desktop\.exe" \/tray'/);
  assert.match(nsi, /Function \.onInit\s+StrCpy \$TRAY 0/);
  assert.doesNotMatch(nsi, /\\Run" "UrBackup/);
  // Its uninstaller removes its own files by name, not a folder tree, and leaves UrBackup alone.
  const uninstall = nsi.slice(nsi.indexOf('Section "Uninstall"'));
  assert.doesNotMatch(uninstall, /RMDir \/r|UrBackup/);
});

const endpoint = { name: 'jens house', authkey: 'aB3dE', server: 'backup.example.com' };

test('an installed client is kept only when it is certainly the same endpoint', () => {
  assert.deepEqual(identityLines(endpoint), ['computername=jens house', 'internet_authkey=aB3dE', 'internet_server=backup.example.com']);
  // Anything missing, or that NSIS could read differently from the file: install it in full, as before.
  assert.deepEqual(identityLines(undefined), []);
  for (const change of [{ name: 'Jürgens PC' }, { name: 'a$R0' }, { name: 'a"b' }, { name: 'a\nb' }, { name: 'x'.repeat(600) }, { authkey: '' }, { server: '' }]) {
    assert.deepEqual(identityLines({ ...endpoint, ...change }), [], JSON.stringify(change));
  }

  const keep = /stays as it is/;
  assert.doesNotMatch(windowsWrapperScript('PC', '/tmp/in.exe', '/tmp/out.exe', undefined, endpoint).split('Section\n')[1], keep); // the plain installer
  assert.doesNotMatch(windowsWrapperScript('PC', '/tmp/in.exe', '/tmp/out.exe', '/srv/d.exe').split('Section\n')[1], keep);
  const section = windowsWrapperScript('PC', '/tmp/in.exe', '/tmp/out.exe', '/srv/d.exe', endpoint).split('Section\n')[1];
  assert.match(section, keep);
  for (const line of identityLines(endpoint)) assert.ok(section.includes(`$R4 S== "${line}"`), line);
  // Decided before anything is stopped or removed, and then only the app is installed.
  const [decide, stop, ready, app] = ['Goto ClientReady', 'sc.exe stop', 'ClientReady:', 'oname=St0r-Desktop.exe'].map((t) => section.indexOf(t));
  assert.ok(decide > 0 && decide < stop && stop < ready && ready < app);
  assert.ok(section.indexOf('UrBackupClientSetup.exe" /S') < ready);
});

test('the app gets an HTTPS address and a token for its history, or neither', () => {
  assert.deepEqual(historyAddress(true, 'backup.example.com'), { host: 'backup.example.com', port: 443 });
  assert.deepEqual(historyAddress(true, '192.0.2.1:8443'), { host: '192.0.2.1', port: 8443 });
  for (const host of [undefined, '', 'a b', 'a"b', 'x$R0', 'a/b', 'a@b', 'a:0', 'a:99999', '[::1]', '-a', 'a\n']) assert.equal(historyAddress(true, host), null, String(host));
  assert.equal(historyAddress(false, 'backup.example.com'), null);

  const ini = /WriteINIStr "\$PROGRAMFILES64\\St0r Desktop UI\\server\.ini"/;
  const script = (...a) => windowsWrapperScript('PC', '/tmp/in.exe', '/tmp/out.exe', ...a);
  const nsi = script('/srv/d.exe', endpoint, { host: 'backup.example.com', port: 443, token: '1.abc' });
  assert.match(nsi, ini);
  assert.match(nsi, /"Server" "Token" "1\.abc"/);
  assert.match(nsi, /Delete "\$INSTDIR\\server\.ini"/);
  // Without one, an earlier endpoint's token must not stay behind.
  assert.doesNotMatch(script('/srv/d.exe', endpoint), ini);
  assert.match(script('/srv/d.exe', endpoint), /Delete "\$PROGRAMFILES64\\St0r Desktop UI\\server\.ini"/);
});

test('the installer with the St0r Desktop UI builds and carries both programs', { skip: !hasMakensis && 'makensis not installed' }, async () => {
  const inner = Buffer.from('MZ fake UrBackup installer');
  const desktop = readFileSync(DESKTOP_UI_EXE);
  assert.equal(desktop.subarray(0, 2).toString(), 'MZ');
  const built = await buildWindowsWrapper(inner, 'jens house', DESKTOP_UI_EXE, endpoint, { host: 'backup.example.com', port: 443, token: '1.abc' });
  try {
    const exe = readFileSync(built.path);
    assert.ok(exe.includes(inner), 'UrBackup installer included');
    assert.ok(exe.includes(desktop), 'Desktop UI included');
  } finally {
    await built.cleanup();
  }
});

test('a short installer download is an error, not a broken installer', async () => {
  const body = Buffer.alloc(1000, 1);
  const ok = new Response(body, { headers: { 'content-length': '1000' } });
  assert.equal((await readInstaller(ok)).length, 1000);
  const short = new Response(body.subarray(0, 900), { headers: { 'content-length': '1000' } });
  await assert.rejects(readInstaller(short), /900 of 1000 bytes/);
});

test('an installer over the size limit is refused, announced or not, without reading the rest', async () => {
  assert.equal(MAX_INSTALLER_BYTES, 256 * 1024 * 1024);
  // Exactly at the limit is fine.
  assert.equal((await readInstaller(new Response(Buffer.alloc(1000, 1)), 1000)).length, 1000);

  // Announced too large: refused before any of the body is read.
  let pulled = 0;
  const announced = new Response(new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(10)); } }),
    { headers: { 'content-length': String(MAX_INSTALLER_BYTES + 1) } });
  await assert.rejects(readInstaller(announced), /larger than the 256 MiB limit/);
  assert.ok(pulled <= 1, `read ${pulled} chunks of a body it should not read`);

  // No Content-Length, but an endless body: stops and cancels as soon as the limit is passed.
  let cancelled = false;
  const endless = new Response(new ReadableStream({
    pull(c) { c.enqueue(new Uint8Array(400)); },
    cancel() { cancelled = true; },
  }));
  await assert.rejects(readInstaller(endless, 1000), /larger than the/);
  assert.ok(cancelled, 'the download was not cancelled');
});
