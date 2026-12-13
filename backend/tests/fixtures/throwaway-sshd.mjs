// A throwaway sshd on 127.0.0.1 that plays an offsite standby (the second
// UrBackup server a replication target writes to). It has its own host key and
// one authorised client key, both generated per run, and accepts only that key.
// Shared by the recovery drill and replication tests.
import { mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';

export const sshdMissing = !existsSync('/usr/sbin/sshd') || !existsSync('/usr/bin/ssh-keygen') ? 'sshd/ssh-keygen not installed' : false;

export function freePort() {
  return new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

const portInUse = (port) => new Promise((resolve) => {
  const s = createServer();
  s.once('error', () => resolve(true));
  s.listen(port, '127.0.0.1', () => s.close(() => resolve(false)));
});

/**
 * Start sshd in `dir`. `extraConfig` lines are appended to sshd_config (e.g.
 * `SetEnv PATH=...` so remote commands find fake tools).
 * Returns { port, pid, hostPub ("type base64", the line a target pins),
 * privateKey (the authorised client key, PEM), stop() }.
 */
export async function startSshd(dir, { extraConfig = [] } = {}) {
  mkdirSync(dir, { recursive: true });
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'host'), '-C', '']);
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'client'), '-C', '']);
  writeFileSync(join(dir, 'authorized_keys'), readFileSync(join(dir, 'client.pub')));
  chmodSync(join(dir, 'authorized_keys'), 0o600);
  const port = await freePort();
  writeFileSync(join(dir, 'sshd_config'), [
    `Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${join(dir, 'host')}`, `AuthorizedKeysFile ${join(dir, 'authorized_keys')}`,
    'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'UsePAM no', 'StrictModes no', `PidFile ${join(dir, 'pid')}`,
    'LogLevel ERROR', ...extraConfig, '',
  ].join('\n'));
  const sshd = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', join(dir, 'sshd_config')], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; sshd.stderr.on('data', (x) => { err += x; });
  for (let i = 0; i < 100; i++) {
    if (await portInUse(port)) break;
    if (sshd.exitCode !== null) throw new Error(`sshd exited: ${err}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  const hostPub = readFileSync(join(dir, 'host.pub'), 'utf-8').trim().split(' ').slice(0, 2).join(' ');
  const pid = sshd.pid;
  return {
    port, pid, hostPub,
    privateKey: readFileSync(join(dir, 'client'), 'utf-8'),
    // Kill exactly this sshd (by its PID), never a pattern.
    stop: async () => {
      if (sshd.exitCode !== null || sshd.signalCode !== null) return;
      const gone = new Promise((r) => sshd.once('exit', r));
      try { process.kill(pid, 'SIGTERM'); } catch { return; }
      await gone;
    },
  };
}
