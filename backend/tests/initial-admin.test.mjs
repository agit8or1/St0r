// npm run build && node --experimental-test-module-mocks tests/initial-admin.test.mjs
// First start: the administrator's generated password goes to an owner-only file, never to the log, and
// no account is created when that file cannot be written (nobody could know its password).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lines = [];
const log = (...a) => lines.push(a.map(String).join(' '));
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info: log, warn: log, error: log, debug() {} } } });
const { ensureInitialAdmin } = await import('../dist/services/initialAdmin.js');

function deps(users = []) {
  const queries = [];
  return {
    queries,
    getAllUsers: async () => users,
    hashPassword: async (p) => `hash(${p})`,
    comparePassword: async (p, h) => h === `hash(${p})`,
    query: async (sql, params) => { queries.push({ sql, params }); },
  };
}

test('first start: password saved owner-only, account created, password not logged', async () => {
  lines.length = 0;
  const dir = mkdtempSync(join(tmpdir(), 'stor-initial-admin-'));
  try {
    const file = join(dir, 'initial-admin-password.txt');
    const d = deps();
    assert.equal(await ensureInitialAdmin(file, d), 'created');
    const password = readFileSync(file, 'utf8').trim();
    assert.match(password, /^[A-Za-z0-9_-]{24}$/);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(d.queries.length, 1);
    assert.match(d.queries[0].sql, /INSERT INTO app_users/);
    assert.equal(d.queries[0].params[2], `hash(${password})`);
    assert.ok(!lines.join('\n').includes(password), 'the password is not in the log');
    assert.match(lines.join('\n'), /initial-admin-password\.txt/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the password file cannot be written: no account, an actionable error, retried next start', async () => {
  lines.length = 0;
  const d = deps();
  d.writePasswordFile = () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); };
  assert.equal(await ensureInitialAdmin('/nonexistent/initial-admin-password.txt', d), 'not-created');
  assert.equal(d.queries.length, 0, 'no account whose password nobody knows');
  assert.match(lines.join('\n'), /No administrator account was created.*EACCES.*restart St0r/s);
});

test('existing installs: accounts still on the old shared default must change it', async () => {
  const d = deps([
    { id: 1, username: 'admin', password_hash: 'hash(admin123)', must_change_password: 0 },
    { id: 2, username: 'ops', password_hash: 'hash(other)', must_change_password: 0 },
  ]);
  assert.equal(await ensureInitialAdmin('/unused', d), 'exists');
  assert.deepEqual(d.queries.map((q) => q.params), [[1]]);
});
