// npm run build && node --experimental-test-module-mocks --test tests/connect-kit.test.mjs
// INTG-5: the vendored Agit8or Connect kit is the upstream St0r kit, unchanged, for the pinned catalog; Connect is
// off unless requested and possible; while off, the peer-facing paths look like an installation without Connect.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const { verifyKit, kitRoot, KIT_SOURCE_COMMIT, CATALOG_SHA256 } = await import('../dist/connect/kit.js');
const { connectConfig } = await import('../dist/connect/config.js');

const withCopy = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'st0r-kit-'));
  try {
    cpSync(kitRoot(), dir, { recursive: true });
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

test('the vendored kit matches its checksums, the pinned catalog and the St0r spoke role', () => {
  const host = verifyKit();
  assert.equal(host.app, 'st0r');
  assert.equal(host.role, 'spoke');
  assert.deepEqual(host.allowed_peers, ['clientst0r']);
  assert.equal(host.enabled, false);
  assert.deepEqual(host.grants, []);
  assert.deepEqual(host.directory, { enabled: false, scope: 'customers:discover', shared_ids: [] });
  assert.equal(host.catalog_sha256, CATALOG_SHA256);
  assert.deepEqual(Object.keys(host.candidate_extensions).sort(), ['customer-directory', 'st0r-clientst0r']);
  assert.match(KIT_SOURCE_COMMIT, /^[0-9a-f]{40}$/);
  // The SDK package metadata is the reviewed release candidate.
  const pkg = JSON.parse(readFileSync(join(kitRoot(), 'typescript/package.json'), 'utf8'));
  assert.equal(pkg.version, '1.3.0-rc.1');
});

test('every workflow that checks out upstream uses the pinned commit', async () => {
  const { KIT_SOURCE_COMMIT } = await import('../dist/connect/kit.js');
  for (const wf of ['ci.yml', 'connect-sdk.yml']) {
    const text = readFileSync(join(import.meta.dirname, '../../.github/workflows', wf), 'utf8');
    const refs = [...text.matchAll(/repository: agit8or1\/agit8or-connect\n\s+ref: ([0-9a-f]{40})/g)].map((m) => m[1]);
    assert.deepEqual(refs, [KIT_SOURCE_COMMIT], wf);
  }
});

test('a changed, missing or added kit file refuses the kit', () => {
  withCopy((dir) => {
    const f = join(dir, 'typescript/src/directory.ts');
    writeFileSync(f, readFileSync(f, 'utf8') + '\n// edited\n');
    assert.throws(() => verifyKit(dir), /files changed: typescript\/src\/directory\.ts/);
  });
  withCopy((dir) => {
    rmSync(join(dir, 'typescript/src/directory.ts'));
    assert.throws(() => verifyKit(dir), /missing: typescript\/src\/directory\.ts/);
  });
  withCopy((dir) => {
    writeFileSync(join(dir, 'typescript/src/extra.ts'), 'export {};\n');
    assert.throws(() => verifyKit(dir), /unexpected: typescript\/src\/extra\.ts/);
  });
});

test('a kit for another role or peer is refused even with matching checksums', () => {
  withCopy((dir) => {
    const hostPath = join(dir, 'host.json');
    const host = JSON.parse(readFileSync(hostPath, 'utf8'));
    host.allowed_peers = ['clientst0r', 'rem0te'];
    const body = JSON.stringify(host, null, 2) + '\n';
    writeFileSync(hostPath, body);
    const sums = JSON.parse(readFileSync(join(dir, 'SHA256SUMS.json'), 'utf8'));
    sums['host.json'] = sha(body);
    writeFileSync(join(dir, 'SHA256SUMS.json'), JSON.stringify(sums, null, 2));
    assert.throws(() => verifyKit(dir), /not the St0r spoke kit/);
  });
});

test('Connect is off unless requested, and refused without a public HTTPS address or a valid kit', () => {
  const okKit = () => ({ role: 'spoke' });
  assert.deepEqual(connectConfig({}, 'https://stor.example.test', okKit).enabled, false);
  assert.equal(connectConfig({ AGIT8OR_CONNECT_ENABLED: 'false' }, 'https://stor.example.test', okKit).requested, false);

  const on = connectConfig({ AGIT8OR_CONNECT_ENABLED: 'true' }, 'https://stor.example.test', okKit);
  assert.equal(on.enabled, true);
  assert.deepEqual(on.problems, []);

  const noUrl = connectConfig({ AGIT8OR_CONNECT_ENABLED: 'true' }, null, okKit);
  assert.equal(noUrl.enabled, false);
  assert.match(noUrl.problems.join(), /ST0R_PUBLIC_URL/);

  const badKit = connectConfig({ AGIT8OR_CONNECT_ENABLED: 'true' }, 'https://stor.example.test', () => { throw new Error('kit files changed: x'); });
  assert.equal(badKit.enabled, false);
  assert.match(badKit.problems.join(), /kit files changed/);

  // Source allowlist: addresses and CIDR blocks; anything else keeps Connect off with the reason.
  assert.deepEqual(on.allowedSources, []);
  const allow = connectConfig({ AGIT8OR_CONNECT_ENABLED: 'true', AGIT8OR_CONNECT_ALLOWED_SOURCES: ' 198.51.100.0/24, 2001:db8::1 ' }, 'https://stor.example.test', okKit);
  assert.deepEqual(allow.allowedSources, ['198.51.100.0/24', '2001:db8::1']);
  assert.equal(allow.enabled, true);
  const badAllow = connectConfig({ AGIT8OR_CONNECT_ENABLED: 'true', AGIT8OR_CONNECT_ALLOWED_SOURCES: '198.51.100.0/24,hub.example.test,10.0.0.0/33' }, 'https://stor.example.test', okKit);
  assert.equal(badAllow.enabled, false);
  assert.match(badAllow.problems.join(), /hub\.example\.test, 10\.0\.0\.0\/33/);
});

test('peer-facing paths answer 404 while Connect is off; the status API is for administrators only', async () => {
  process.env.JWT_SECRET ||= 'connect-kit-test-secret-0123456789abcdef';
  mock.module('../dist/config/database.js', { namedExports: { query: async () => [], pool: {} } });
  const { requireAdmin } = await import('../dist/middleware/auth.js');
  mock.module('../dist/middleware/auth.js', { namedExports: {
    requireAdmin,
    authenticate: (req, _res, next) => { req.user = JSON.parse(req.headers['x-test-user']); next(); },
  } });
  const { connectAdmin, connectInbound } = await import('../dist/connect/routes.js');
  const rt = { config: connectConfig({}, null), host: () => null };
  const app = express();
  app.use('/.well-known/agit8or-connect', connectInbound(rt));
  app.use('/connect/v1', connectInbound(rt));
  app.use('/api/connect', connectAdmin(rt));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const [method, path] of [['GET', '/.well-known/agit8or-connect'], ['POST', '/connect/v1/token'],
      ['GET', '/connect/v1/customer-directory'], ['POST', '/connect/v1/events']]) {
      const res = await fetch(base + path, { method });
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
    const as = (user) => fetch(base + '/api/connect/status', { headers: { 'x-test-user': JSON.stringify(user) } });
    assert.equal((await as({ userId: 2, username: 'viewer', isAdmin: false })).status, 403);
    const res = await as({ userId: 1, username: 'admin', isAdmin: true });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.enabled, false);
    assert.equal(body.kit.sourceCommit, KIT_SOURCE_COMMIT);
    assert.equal(body.kit.catalogSha256, CATALOG_SHA256);
    // Every other admin route refuses while Connect is off.
    const off = await fetch(base + '/api/connect/connections', { headers: { 'x-test-user': JSON.stringify({ userId: 1, username: 'admin', isAdmin: true }) } });
    assert.equal(off.status, 409);
    assert.equal((await off.json()).error, 'connect_disabled');
  } finally {
    server.close();
  }
});
