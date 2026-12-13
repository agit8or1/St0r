// npm run build && node tests/os-updates.test.mjs
// /os-updates runs `apt-get update`, which St0r abandons after 30 s while apt
// keeps going; every further poll started another apt-get that then failed on
// apt's lock. Concurrent requests now share one check. Runs a local test agent
// with fake apt-get/apt programs first on PATH — the real apt is never called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm, chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';

test('concurrent /os-updates requests share one apt-get run', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'stor-agent-apt-test-'));
  const bin = join(dir, 'bin');
  await mkdir(bin);
  const count = join(dir, 'apt-get-runs');
  await writeFile(join(bin, 'apt-get'), `#!/bin/sh\necho run >> "${count}"\nsleep 0.5\n`);
  await writeFile(join(bin, 'apt'), `#!/bin/sh\necho "Listing..."\necho "pkg-a/stable 2.0 amd64 [upgradable from: 1.0]"\necho "pkg-b/stable 3.0 amd64 [upgradable from: 2.0]"\n`);
  await chmod(join(bin, 'apt-get'), 0o755);
  await chmod(join(bin, 'apt'), 0o755);

  const allocator = createServer();
  allocator.listen(0, '127.0.0.1');
  await once(allocator, 'listening');
  const port = allocator.address().port;
  await new Promise((resolve) => allocator.close(resolve));
  await writeFile(join(dir, 'config.json'), JSON.stringify({ api_key: 'synthetic-test-key', port, allowed_ips: ['127.0.0.1'] }));
  const child = spawn(process.execPath, ['dist/index.js'], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STOR_AGENT_CONFIG_DIR: dir, PORT: String(port),
           STOR_AGENT_TLS_CERT: '', STOR_AGENT_TLS_KEY: '', STOR_AGENT_BIND_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'exit'); }
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { if (d.toString().includes('Listening')) resolve(); });
    child.on('exit', (code) => reject(new Error(`agent exited ${code}`)));
  });

  const url = `http://127.0.0.1:${port}/os-updates`;
  const headers = { 'x-stor-agent-key': 'synthetic-test-key' };
  const answers = await Promise.all([1, 2, 3, 4].map(() => fetch(url, { headers }).then((r) => r.json())));
  for (const a of answers) assert.deepEqual(a, { count: 2, packages: ['pkg-a/stable 2.0 amd64 [upgradable from: 1.0]', 'pkg-b/stable 3.0 amd64 [upgradable from: 2.0]'] });
  assert.equal((await readFile(count, 'utf-8')).trim().split('\n').length, 1, 'one apt-get for four concurrent requests');

  // Once finished, the next request checks again (results are not cached).
  await fetch(url, { headers }).then((r) => r.json());
  assert.equal((await readFile(count, 'utf-8')).trim().split('\n').length, 2);
});
