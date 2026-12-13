// npm run build && node --experimental-test-module-mocks tests/replication-engine.test.mjs
// Replication run bookkeeping, with a mocked database and a fake rsync and ssh on PATH
// (nothing leaves the machine):
//  - a run whose record cannot be created releases the target's lock
//  - rsync progress is written at most every PROGRESS_WRITE_INTERVAL_MS, not
//    once per output chunk
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const calls = [];
let failInsert = false;
const query = async (sql, params = []) => {
  calls.push([sql.trim().split(/\s+/).slice(0, 3).join(' '), params]);
  if (sql.includes('INSERT INTO replication_runs') && failInsert) throw new Error('db down');
  return [];
};
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/config/database.js', { namedExports: { query, pool: {} } });

const root = await mkdtemp(join(tmpdir(), 'st0r-repl-test-'));
// Fake rsync: 400 progress lines over ~0.8 s, lots of stderr, exit 0.
await writeFile(join(root, 'rsync'), `#!${process.execPath}
let i = 0;
process.stderr.write('w'.repeat(200000));
const t = setInterval(() => {
  i++;
  process.stdout.write(\`\\r  \${(i * 1000).toLocaleString('en-US')}  \${Math.min(100, i / 4 | 0)}%   1.00MB/s    0:00:01\`);
  if (i >= 400) { clearInterval(t); process.exit(0); }
}, 2);
`);
await chmod(join(root, 'rsync'), 0o755);
// Fake ssh: the engine creates the remote directory before rsync; succeed without connecting.
await writeFile(join(root, 'ssh'), `#!${process.execPath}\nprocess.exit(0);\n`);
await chmod(join(root, 'ssh'), 0o755);
process.env.PATH = `${root}:${process.env.PATH}`;

const { replicationEngine, PROGRESS_WRITE_INTERVAL_MS } = await import('../dist/services/replicationEngine.js');
test.after(() => rm(root, { recursive: true, force: true }));

test('a failed run record releases the lock instead of blocking the target', async () => {
  failInsert = true;
  await assert.rejects(replicationEngine.runTarget('t1', 'manual'), /db down/);
  assert.equal(replicationEngine.isRunning('t1'), false);
  // The next attempt reaches the database again rather than "already in progress".
  await assert.rejects(replicationEngine.runTarget('t1', 'manual'), /db down/);
  failInsert = false;
});

test('rsync progress writes are throttled (once per interval, not once per chunk)', async () => {
  calls.length = 0;
  const started = Date.now();
  const bytes = await replicationEngine['rsyncPath']('run-1', { ssh_user: 'u', host: 'h' }, [], '/src/', 'u@h:/dst/', [], 0, false);
  const elapsed = Date.now() - started;
  const updates = calls.filter(([s]) => s === 'UPDATE replication_runs SET');
  assert.equal(bytes, 400000);
  // One per interval plus the final one — previously one per chunk (hundreds).
  const allowed = Math.ceil(elapsed / PROGRESS_WRITE_INTERVAL_MS) + 2;
  assert.ok(updates.length >= 1 && updates.length <= allowed, `${updates.length} progress writes in ${elapsed} ms`);
});
