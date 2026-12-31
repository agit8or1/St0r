// npm run build && node --experimental-test-module-mocks --test tests/restore-files.test.mjs
// RES-2: restoring files from a file backup back to the endpoint. St0r asks UrBackup
// to do it the way UrBackup's own Restore button does (a=backups&sa=clientdl, one
// request per selected entry, with an admin session) and records who restored what.
// UrBackup has no a=restore action: St0r used to call it, got a 404 and the feature
// never worked. The real browse routes, controller, UrBackupService and audit code
// run here against a fake UrBackup API; only the databases and auth are stubbed.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { startFakeUrBackup } from './fixtures/fake-urbackup.mjs';

const ub = await startFakeUrBackup();
process.env.URBACKUP_API_URL = ub.url;
process.env.JWT_SECRET ||= 'restore-files-test-secret-0123456789abcdef';
after(() => ub.close());

const clients = [{ id: 1, name: 'jen-pc' }, { id: 2, name: 'other-pc' }];
// user 10 is assigned to the customer owning jen-pc only.
const assignments = { 10: [{ customer_id: 5, client_name: 'jen-pc' }] };
const auditRows = [];
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
mock.module('../dist/config/database.js', { namedExports: {
  query: async (sql, params) => {
    if (sql.includes('FROM customer_users')) return assignments[params[0]] ?? [];
    if (sql.startsWith('INSERT INTO audit_logs')) {
      const [user_id, username, action, entity_type, entity_id, details] = params;
      auditRows.push({ user_id, username, action, entity_type, entity_id, details: JSON.parse(details) });
      return { affectedRows: 1 };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  },
  pool: {},
} });
mock.module('../dist/config/urbackupDb.js', { namedExports: {
  getUrBackupDb: async () => ({ get: async (_sql, id) => clients.find((c) => c.id === Number(id)) ?? null }),
  openUrBackupSettingsDbReadOnly: async () => { throw new Error('not used'); },
  openUrBackupSettingsDbReadWrite: async () => { throw new Error('not used'); },
} });
mock.module('../dist/services/urbackupDb.js', { namedExports: {
  UrBackupDbService: class {
    async getClients() { return clients; }
    async getFileBackups(clientId) { return clientId === 1 ? [{ id: 7, path: '201130-1200' }] : [{ id: 9, path: 'x' }]; }
  },
} });
const { requireAdmin, authenticate: realAuthenticate } = await import('../dist/middleware/auth.js');
mock.module('../dist/middleware/auth.js', { namedExports: {
  requireAdmin,
  authenticate: (req, _res, next) => { req.user = JSON.parse(req.headers['x-test-user'] || 'null') ?? undefined; next(); },
} });

const browseRoutes = (await import('../dist/routes/browse.js')).default;
const { restoreFiles } = await import('../dist/controllers/browse.js');

const app = express();
app.use(express.json());
app.use('/api/browse', browseRoutes);
// Limited like the server's /api routes; the limit is far above what the tests send.
app.use('/real/', rateLimit({ windowMs: 60_000, limit: 1000 }));
app.use('/real/browse', realAuthenticate, browseRoutes);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
after(() => new Promise((r) => server.close(r)));
const base = `http://127.0.0.1:${server.address().port}/api/browse/restore`;
const realBase = base.replace('/api/', '/real/');

const admin = { userId: 1, username: 'admin', isAdmin: true };
const viewer = { userId: 10, username: 'tech', isAdmin: false };
const flush = () => new Promise((r) => setImmediate(r));
const reset = () => { ub.requests.length = 0; ub.restores.length = 0; ub.restoreReply = { ok: 'true', wait_key: 'wk' }; auditRows.length = 0; };

async function restore(body, user = admin) {
  const r = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-user': JSON.stringify(user) }, body: JSON.stringify(body) });
  const out = { status: r.status, body: await r.json() };
  await flush();
  return out;
}

test('a file and a folder are restored with UrBackup\'s own restore request, and audited', async () => {
  reset();
  const r = await restore({ clientId: 1, backupId: 7, paths: ['/C/Users/jen/Documents/report 2026.docx', '/C/Users/jen/Pictures/'], restorePath: '' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.success, true);
  // Exactly the parameters UrBackup's web UI sends: the folder, the file as a filter, the session.
  assert.deepEqual(ub.restores, [
    { sa: 'clientdl', clientid: '1', backupid: '7', path: '/C/Users/jen/Documents', filter: 'report 2026.docx', ses: 'ses-1' },
    { sa: 'clientdl', clientid: '1', backupid: '7', path: '/C/Users/jen/Pictures', ses: 'ses-1' },
  ]);
  for (const q of ub.requests.filter((x) => x.form.sa === 'clientdl')) assert.deepEqual(q.query, { a: 'backups' });
  // No request ever went to the non-existent a=restore action.
  assert.equal(ub.requests.some((x) => (x.query.a ?? x.form.a) === 'restore'), false);
  assert.deepEqual(auditRows, [{
    user_id: 1, username: 'admin', action: 'restore-files', entity_type: 'client', entity_id: '1',
    details: { client: 'jen-pc', clientId: 1, backupId: 7, paths: ['/C/Users/jen/Documents/report 2026.docx', '/C/Users/jen/Pictures/'] },
  }]);
});

test('a file in the backup root and the whole backup', async () => {
  reset();
  const r = await restore({ clientId: '1', backupId: '7', paths: ['/notes.txt', '/'] });
  assert.equal(r.status, 200);
  assert.deepEqual(ub.restores.map(({ path, filter }) => ({ path, filter })), [{ path: '/', filter: 'notes.txt' }, { path: '/', filter: undefined }]);
});

test('an offline endpoint is reported as such and nothing is audited', async () => {
  reset();
  ub.restoreReply = { err: 'client_not_online' };
  const r = await restore({ clientId: 1, backupId: 7, paths: ['/C/a.txt'] });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /jen-pc is offline/);
  assert.deepEqual(r.body.started, []);
  assert.deepEqual(auditRows, []);
});

test('when UrBackup refuses part way, only what started is audited', async () => {
  reset();
  ub.restoreReply = (_p, n) => (n === 1 ? { ok: 'true' } : { err: 'internal_error' });
  const r = await restore({ clientId: 1, backupId: 7, paths: ['/C/a.txt', '/C/b.txt', '/C/c.txt'] });
  assert.equal(r.status, 502);
  assert.equal(r.body.details, 'internal_error');
  assert.deepEqual(r.body.started, ['/C/a.txt']);
  assert.equal(ub.restores.length, 2); // stops at the first refusal
  assert.deepEqual(auditRows.map((a) => a.details.paths), [['/C/a.txt']]);
});

test('an answer that is not UrBackup\'s success is not reported as success', async () => {
  reset();
  ub.restoreReply = {};
  const r = await restore({ clientId: 1, backupId: 7, paths: ['/C/a.txt'] });
  assert.equal(r.status, 502);
  assert.deepEqual(auditRows, []);
});

test('bad input is refused before UrBackup is asked', async () => {
  reset();
  for (const body of [
    { clientId: 1, backupId: 7 },
    { clientId: 1, backupId: 7, paths: [] },
    { clientId: 1, backupId: 7, paths: '/C/a.txt' },
    { clientId: 1, paths: ['/C/a.txt'] },
    { clientId: '1 OR 1=1', backupId: 7, paths: ['/C/a.txt'] },
    { clientId: 1, backupId: 7, paths: ['/C/../../etc/passwd'] },
    { clientId: 1, backupId: 7, paths: ['C/relative.txt'] },
    { clientId: 1, backupId: 7, paths: ['/C//x'] },
    { clientId: 1, backupId: 7, paths: ['/C\\Windows'] },
    { clientId: 1, backupId: 7, paths: [42] },
    { clientId: 1, backupId: 7, paths: Array.from({ length: 201 }, (_, i) => `/f${i}`) },
    // UrBackup always restores to the original location; an alternative target is not silently ignored.
    { clientId: 1, backupId: 7, paths: ['/C/a.txt'], restorePath: 'D:\\Restore' },
  ]) {
    const r = await restore(body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.equal(ub.restores.length, 0);
  assert.deepEqual(auditRows, []);
});

test('unknown endpoint or backup is a 404', async () => {
  reset();
  assert.equal((await restore({ clientId: 99, backupId: 7, paths: ['/a'] })).status, 404);
  assert.equal((await restore({ clientId: 1, backupId: 8, paths: ['/a'] })).status, 404);
  assert.equal(ub.restores.length, 0);
});

test('only administrators can restore', async () => {
  reset();
  const r = await restore({ clientId: 1, backupId: 7, paths: ['/C/a.txt'] }, viewer);
  assert.equal(r.status, 403);
  assert.equal(ub.restores.length, 0);
  assert.deepEqual(auditRows, []);
});

test('the controller itself refuses another customer\'s endpoint', async () => {
  reset();
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await restoreFiles({ user: viewer, body: { clientId: 2, backupId: 9, paths: ['/a'] }, ip: '::1' }, res);
  assert.equal(res.code, 403);
  assert.equal(ub.restores.length, 0);
});

// ── Who may restore, what "started" means, and which backup is used ──────────────────────────────────────

test('a request without a session, or from a deactivated account, never reaches UrBackup', async () => {
  // The real session check, in front of the same route table the server mounts.
  reset();
  const { default: jwt } = await import('jsonwebtoken');
  const dead = jwt.sign({ userId: 99, username: 'gone', isAdmin: true, credentialVersion: 'x' }, 'some-other-secret');
  for (const headers of [{}, { cookie: 'auth_token=not-a-token' }, { authorization: `Bearer ${dead}` }]) {
    const r = await fetch(realBase, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ clientId: 1, backupId: 7, paths: ['/C/a.txt'] }) });
    assert.equal(r.status, 401);
  }
  assert.equal(ub.restores.length, 0);
  assert.deepEqual(auditRows, []);
});

test('an accepted request is reported as started, never as recovered', async () => {
  reset();
  const r = await restore({ clientId: 1, backupId: 7, paths: ['/C/a.txt'] });
  assert.equal(r.status, 200);
  assert.match(r.body.message, /initiated/i);
  assert.doesNotMatch(JSON.stringify(r.body), /complete|recovered|verified|finished/i);
  // St0r asks once and does not follow the transfer: nothing here can know how it ended.
  assert.equal(ub.requests.filter((q) => q.form.sa === 'clientdl').length, 1);
  assert.deepEqual(auditRows.map((a) => a.action), ['restore-files'], 'the audit entry records the request, too, not an outcome');
});

test('a restore goes to the endpoint the backup came from, and nowhere else', async () => {
  reset();
  // Backup 9 belongs to the other endpoint: selecting it for this one is refused.
  assert.equal((await restore({ clientId: 1, backupId: 9, paths: ['/C/a.txt'] })).status, 404);
  assert.equal((await restore({ clientId: 1, backupId: 7, paths: ['/C/a.txt'], restorePath: 'D:\\elsewhere' })).status, 400);
  assert.equal(ub.restores.length, 0);
  // A target named in the body is ignored; UrBackup gets the endpoint of the backup.
  assert.equal((await restore({ clientId: 2, backupId: 9, paths: ['/C/a.txt'], targetClientId: 1, restore_clientid: 1 })).status, 200);
  assert.deepEqual(ub.restores.map(({ clientid, backupid, ...rest }) => ({ clientid, backupid, extra: 'restore_clientid' in rest })), [{ clientid: '2', backupid: '9', extra: false }]);
});
