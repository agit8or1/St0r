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
  assert.equal(on.enabled, false);
  assert.match(on.problems.join(), /AGIT8OR_CONNECT_ALLOWED_SOURCES/);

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
  for (const broad of ['0.0.0.0/0', '10.0.0.0/8', '::/0', '2001:db8::/24', '::ffff:192.0.2.0/120', '::/32', 'fe80::1%eth0']) {
    const denied = connectConfig({ AGIT8OR_CONNECT_ENABLED: 'true', AGIT8OR_CONNECT_ALLOWED_SOURCES: broad }, 'https://stor.example.test', okKit);
    assert.equal(denied.enabled, false, broad);
    assert.deepEqual(denied.allowedSources, [], broad);
  }
  const badAllow = connectConfig({ AGIT8OR_CONNECT_ENABLED: 'true', AGIT8OR_CONNECT_ALLOWED_SOURCES: '198.51.100.0/24,hub.example.test,10.0.0.0/33' }, 'https://stor.example.test', okKit);
  assert.equal(badAllow.enabled, false);
  assert.match(badAllow.problems.join(), /hub\.example\.test, 10\.0\.0\.0\/33/);
});

test('installation egress allowlist denies every peer-facing route before protocol authentication', async () => {
  const { ConnectHost } = await import('../dist/connect/host.js');
  const { handleInbound } = await import('../dist/connect/inbound.js');
  const { connectSecrets } = await import('../dist/connect/keys.js');
  const options = { pool: {}, publicUrl: 'https://st0r.example.test', secrets: connectSecrets('cd'.repeat(32)), appVersion: 't', allowedPeers: ['clientst0r'] };
  const denied = new ConnectHost(options);
  const allowed = new ConnectHost({ ...options, allowedSources: ['198.51.100.0/24', '2001:db8::/32'] });
  const endpoints = [
    ['GET', '/.well-known/agit8or-connect'], ['GET', '/connect/v1/health'],
    ['POST', '/connect/v1/pairing/requests'], ['POST', '/connect/v1/token'],
    ['GET', '/connect/v1/connections/00000000-0000-0000-0000-000000000001/jwks'],
    ['POST', '/connect/v1/events'], ['GET', '/connect/v1/capabilities'], ['GET', '/connect/v1/test'],
    ['GET', '/connect/v1/customer-directory'],
  ];
  const request = (host, method, path, source) => handleInbound(host, { method, path, url: host.url(path), headers: {}, body: Buffer.alloc(0), source });
  for (const [method, path] of endpoints) {
    for (const source of ['198.51.100.4', '2001:db8::1', '']) {
      const out = await request(denied, method, path, source);
      assert.equal(out.status, 403, path);
      assert.equal(out.body.error.code, 'source_not_authorised');
    }
    for (const source of ['203.0.113.9', '127.0.0.1', '2001:db9::1', '']) {
      const out = await request(allowed, method, path, source);
      assert.equal(out.status, 403, path);
      assert.equal(out.body.error.code, 'source_not_authorised');
    }
  }
  for (const source of ['198.51.100.4', '::ffff:198.51.100.4', '2001:db8::1']) {
    for (const path of ['/.well-known/agit8or-connect', '/connect/v1/health']) {
      assert.equal((await request(allowed, 'GET', path, source)).status, 200, source);
    }
  }
  assert.throws(() => new ConnectHost({ ...options, allowedSources: ['0.0.0.0/0'] }), /overly broad/);
});

test('only implemented protocol resource routes can select a registered handler', async () => {
  const { ConnectHost } = await import('../dist/connect/host.js');
  const { handleInbound } = await import('../dist/connect/inbound.js');
  const { connectSecrets } = await import('../dist/connect/keys.js');
  const host = new ConnectHost({ pool: {}, publicUrl: 'https://st0r.example.test',
    secrets: connectSecrets('cd'.repeat(32)), appVersion: 't', allowedPeers: ['clientst0r'], allowedSources: ['127.0.0.1'] });
  host.killSwitch = async () => false;
  let calls = 0;
  const unexpected = async () => { calls++; return { status: 200, body: {} }; };
  for (const [method, path] of [['GET', '/connect/v1/constructor'], ['GET', '/connect/v1/__proto__'],
    ['GET', '/connect/v1/unimplemented'], ['POST', '/connect/v1/customer-directory']]) {
    host.resources.set(`${method} ${path}`, unexpected);
    const out = await handleInbound(host, { method, path, url: host.url(path), headers: {}, body: Buffer.alloc(0), source: '127.0.0.1' });
    assert.equal(out.status, 404, path);
    assert.equal(out.body.error.code, 'not_found');
  }
  assert.equal(calls, 0);
});

test('admin state changes recheck the locked connection and activation rechecks the locked kill switch', async () => {
  const life = await import('../dist/connect/lifecycle.js');
  let kill = 0;
  let locked = { state: 'revoked', inboundScopes: [], tokensNotBefore: 0 };
  let rollbacks = 0;
  let releases = 0;
  const queries = [];
  const db = {
    beginTransaction: async () => {},
    query: async (sql) => {
      queries.push(sql);
      assert.match(sql, /^SELECT kill_switch .* FOR UPDATE$/);
      return [[{ kill_switch: kill }]];
    },
    commit: async () => assert.fail('must not commit a refused transition'),
    rollback: async () => { rollbacks++; },
    release: () => { releases++; },
  };
  const host = {
    pool: { getConnection: async () => db },
    requireConnection: async (_id, q, lock) => {
      assert.equal(typeof q, 'function');
      assert.equal(lock, true);
      return locked;
    },
    killSwitch: async () => false, // the initial check returned an older snapshot
    now: () => 100,
    catalog: () => new Map(),
  };
  const active = { id: 'test', state: 'active', inboundScopes: ['events:publish'], tokensNotBefore: 0 };
  const suspended = { ...active, state: 'suspended' };
  await assert.rejects(life.setGrants(host, active, 1, []), { code: 'invalid_transition' });
  await assert.rejects(life.suspend(host, active, 1), { code: 'invalid_transition' });
  await assert.rejects(life.resume(host, suspended, 1), { code: 'invalid_transition' });
  locked = { state: 'active', inboundScopes: [], tokensNotBefore: 0 };
  await assert.rejects(life.setGrants(host, active, 1, [{ remote_tenant: 't', customer_id: 1, scopes: ['events:publish'] }]), { code: 'invalid_scope' });
  locked = { state: 'suspended', inboundScopes: [], tokensNotBefore: 101 };
  await assert.rejects(life.resume(host, suspended, 1), { code: 'invalid_transition' });
  kill = 1;
  await assert.rejects(life.resume(host, suspended, 1), { code: 'kill_switch' });
  await assert.rejects(life.acceptPairing(host, { ...active, role: 'initiator', state: 'awaiting_local_approval', peerRequestedScopes: [] }, 1, { scopes: [], grants: [] }), { code: 'kill_switch' });
  assert.equal(rollbacks, 7);
  assert.equal(releases, 7);
  assert.equal(queries.length, 4);
});

test('a protected resource uses locked live authorization, never a stale token snapshot', async () => {
  const { withLiveResource } = await import('../dist/connect/inbound.js');
  const { serveDirectory } = await import('../dist/connect/directory.js');
  const snapshot = { id: 'one', state: 'active', tokensNotBefore: 10, inboundScopes: ['connection:read', 'customers:discover'], negotiated: { 'customer-directory': 1 } };
  const auth = { conn: snapshot, scopes: [...snapshot.inboundScopes], issuedAt: 20 };
  let live = { ...snapshot };
  let reads = 0, commits = 0, rollbacks = 0, releases = 0, queries = 0;
  const db = {
    beginTransaction: async () => {},
    query: async () => { queries++; return [[{ id: 1, name: 'Test customer' }]]; },
    commit: async () => { commits++; },
    rollback: async () => { rollbacks++; },
    release: () => { releases++; },
  };
  const host = {
    pool: { getConnection: async () => db },
    getConnection: async (id, q, lock) => {
      assert.equal(id, snapshot.id);
      assert.equal(typeof q, 'function');
      assert.equal(lock, true);
      return live;
    },
  };
  const read = (q, conn, scopes) => { reads++; return serveDirectory(q, conn, scopes); };
  for (const stale of [null, { ...snapshot, state: 'suspended' }, { ...snapshot, state: 'revoked' }, { ...snapshot, tokensNotBefore: 21 }]) {
    live = stale;
    await assert.rejects(withLiveResource(host, auth, read), { code: 'invalid_token' });
  }
  assert.equal(reads, 0);
  live = { ...snapshot, inboundScopes: ['connection:read', 'events:publish'] };
  await assert.rejects(withLiveResource(host, auth, read), { code: 'insufficient_scope' });
  assert.equal(queries, 0, 'removed scope refuses before reading any customer');
  live = { ...snapshot, inboundScopes: [...snapshot.inboundScopes, 'events:publish'] };
  assert.deepEqual(await withLiveResource(host, auth, async (q, conn, scopes) => {
    assert.deepEqual(scopes, auth.scopes, 'a new grant cannot expand an already issued token');
    return read(q, conn, scopes);
  }), { customers: [{ id: 'st0r-customer-1', label: 'Test customer' }] });
  assert.equal(queries, 1);
  assert.equal(commits, 1);
  assert.equal(rollbacks, 5);
  assert.equal(releases, 6);
});

test('token issuance is serialized with live connection and kill-switch authorization', async () => {
  const { issueLiveToken } = await import('../dist/connect/inbound.js');
  const { connectSecrets, createKey } = await import('../dist/connect/keys.js');
  const { generatePrivateKey, thumbprint, verifyAccessToken } = await import('../dist/vendor/agit8or-connect/typescript/src/index.js');
  const secrets = connectSecrets('cd'.repeat(32));
  const snapshot = { id: 'one', state: 'active', tokensNotBefore: 10, inboundScopes: ['connection:read', 'customers:discover'] };
  const peerKey = generatePrivateKey();
  const jkt = thumbprint(peerKey);
  let keyRow;
  const signingKey = await createKey(async (_sql, args) => {
    keyRow = { kid: args[1], state: args[2], private_key_enc: args[3], retire_after: null };
    return [];
  }, secrets, snapshot.id, 'active', 10);
  let live = { ...snapshot }, kill = 0, peerTrusted = true;
  let commits = 0, rollbacks = 0, keyReads = 0;
  const db = {
    beginTransaction: async () => {},
    query: async (sql) => {
      if (sql.includes('connect_installation')) {
        assert.match(sql, /LOCK IN SHARE MODE$/);
        return [[{ kill_switch: kill }]];
      }
      assert.match(sql, /^SELECT kid, state, private_key_enc, retire_after FROM connect_key/);
      keyReads++;
      return [[keyRow]];
    },
    commit: async () => { commits++; },
    rollback: async () => { rollbacks++; },
    release: () => {},
  };
  const host = {
    pool: { getConnection: async () => db },
    secrets, installationId: 'installation', now: () => 30,
    getConnection: async (id, q, lock) => {
      assert.equal(id, snapshot.id);
      assert.equal(typeof q, 'function');
      assert.equal(lock, true);
      return live;
    },
    remoteKeys: async (q, id) => {
      assert.equal(typeof q, 'function');
      assert.equal(id, snapshot.id);
      return peerTrusted ? new Map([[jkt, peerKey]]) : new Map();
    },
  };
  const issue = (scopes = [], assertionIat = 20, proofIat = 20) => issueLiveToken(host, snapshot, scopes, jkt, assertionIat, proofIat);
  for (const stale of [null, { ...snapshot, state: 'suspended' }, { ...snapshot, state: 'revoked' }, { ...snapshot, tokensNotBefore: 25 }]) {
    live = stale;
    await assert.rejects(issue(), { code: 'invalid_client' });
  }
  live = { ...snapshot };
  await assert.rejects(issue([], 9, 20), { code: 'invalid_client' });
  await assert.rejects(issue([], 20, 9), { code: 'invalid_client' });
  kill = 1;
  await assert.rejects(issue(), { code: 'kill_switch' });
  kill = 0;
  peerTrusted = false;
  await assert.rejects(issue(), { code: 'invalid_client' });
  peerTrusted = true;
  live = { ...snapshot, inboundScopes: ['connection:read', 'events:publish'] };
  await assert.rejects(issue(['customers:discover']), { code: 'invalid_scope' });
  await assert.rejects(issue(['events:publish']), { code: 'invalid_scope' });
  assert.equal(keyReads, 0, 'denied requests never load a private signing key');
  const issued = await issue();
  assert.equal(issued.scope, 'connection:read');
  const claims = verifyAccessToken(issued.access_token, new Map([[thumbprint(signingKey), signingKey]]), { issuer: host.installationId, now: 30 });
  assert.equal(claims.client_id, snapshot.id);
  assert.equal(claims.cnf.jkt, jkt);
  assert.equal(claims.scope, 'connection:read');
  assert.equal(commits, 1);
  assert.equal(rollbacks, 10);
});

test('in-flight pairing replies cannot replace a revoked or already decided connection', async () => {
  const { withLivePairing } = await import('../dist/connect/outbound.js');
  const snapshot = { id: 'one', role: 'initiator', state: 'awaiting_remote_approval', tokensNotBefore: 0,
    requestId: 'request', requestJti: 'jti', remoteInstallation: 'peer' };
  let live = { ...snapshot }, kill = 0, writes = 0, commits = 0, rollbacks = 0;
  const db = {
    beginTransaction: async () => {},
    query: async (sql) => {
      assert.match(sql, /^SELECT kill_switch .* LOCK IN SHARE MODE$/);
      return [[{ kill_switch: kill }]];
    },
    commit: async () => { commits++; },
    rollback: async () => { rollbacks++; },
    release: () => {},
  };
  const host = {
    pool: { getConnection: async () => db },
    getConnection: async (id, q, lock) => {
      assert.equal(id, snapshot.id);
      assert.equal(typeof q, 'function');
      assert.equal(lock, true);
      return live;
    },
  };
  const write = async (q, current) => { assert.equal(typeof q, 'function'); assert.equal(current, live); writes++; return 'ok'; };
  for (const stale of [null, { ...snapshot, state: 'revoked' }, { ...snapshot, state: 'active' },
    { ...snapshot, state: 'awaiting_local_approval' }, { ...snapshot, state: 'failed' },
    { ...snapshot, requestId: 'different' }, { ...snapshot, requestJti: 'different' },
    { ...snapshot, remoteInstallation: 'different' }, { ...snapshot, tokensNotBefore: 1 }, { ...snapshot, role: 'responder' }]) {
    live = stale;
    await assert.rejects(withLivePairing(host, snapshot, 'awaiting_remote_approval', write), { code: 'invalid_transition' });
  }
  live = { ...snapshot };
  kill = 1;
  await assert.rejects(withLivePairing(host, snapshot, 'awaiting_remote_approval', write), { code: 'kill_switch' });
  kill = 0;
  assert.equal(writes, 0, 'no stale network reply mutates connection state');
  assert.equal(await withLivePairing(host, snapshot, 'awaiting_remote_approval', write), 'ok');
  const pending = { ...snapshot, state: 'pending_pairing' };
  live = { ...pending, state: 'revoked' };
  await assert.rejects(withLivePairing(host, pending, 'pending_pairing', write), { code: 'invalid_transition' });
  live = pending;
  assert.equal(await withLivePairing(host, pending, 'pending_pairing', write), 'ok');
  assert.equal(writes, 2);
  assert.equal(commits, 2);
  assert.equal(rollbacks, 12);
});

test('rotation only promotes its live reservation on the unchanged connection', async () => {
  const { stageRotation, finishRotation } = await import('../dist/connect/outbound.js');
  const { connectSecrets } = await import('../dist/connect/keys.js');
  const { thumbprint } = await import('../dist/vendor/agit8or-connect/typescript/src/index.js');
  const snapshot = { id: 'one', state: 'active', tokensNotBefore: 0, remoteInstallation: 'peer',
    remoteConnectionId: 'remote', remoteEndpoints: { token: 'https://peer.example.test/token' } };
  let live = { ...snapshot }, kill = 0, now = 1000;
  const keys = [{ kid: 'original', state: 'active', created_at: 10, has_private: 1 }];
  const db = {
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    query: async (sql, args) => {
      if (sql.includes('connect_installation')) {
        assert.match(sql, /LOCK IN SHARE MODE$/);
        return [[{ kill_switch: kill }]];
      }
      if (sql.startsWith('SELECT kid')) {
        assert.match(sql, /FOR UPDATE$/);
        return [keys.map((k) => ({ ...k }))];
      }
      if (sql.startsWith('INSERT INTO connect_key')) {
        keys.push({ kid: args[1], state: args[2], created_at: args[5], has_private: 1 });
      } else if (sql.startsWith('UPDATE connect_key')) {
        if (sql.includes('private_key_enc = NULL')) {
          const staged = keys.filter((k) => k.state === args.at(-1) && (args.length === 3 || k.kid === args[2]));
          for (const k of staged) { k.state = args[0]; k.has_private = 0; }
        } else {
          const k = keys.find((k) => k.kid === args[3] && k.state === args[4]);
          assert.ok(k);
          k.state = args[0];
        }
      } else assert.match(sql, /connect_audit/);
      return [[]];
    },
  };
  const host = {
    pool: { getConnection: async () => db }, secrets: connectSecrets('cd'.repeat(32)), now: () => now,
    getConnection: async (id, q, lock) => { assert.equal(id, snapshot.id); assert.equal(typeof q, 'function'); assert.equal(lock, true); return live; },
  };
  kill = 1;
  await assert.rejects(stageRotation(host, snapshot), { code: 'kill_switch' });
  kill = 0;
  live = { ...snapshot, state: 'revoked' };
  await assert.rejects(stageRotation(host, snapshot), { code: 'invalid_transition' });
  live = snapshot;
  const stage = await stageRotation(host, snapshot);
  const kid = thumbprint(stage.key);
  await assert.rejects(stageRotation(host, snapshot), { code: 'invalid_transition' });
  now += 301;
  const next = await stageRotation(host, snapshot);
  const nextKid = thumbprint(next.key);
  const finish = (s, k, accepted = true) => finishRotation(host, snapshot, s.previousKid, k, accepted, 86400);
  assert.equal(await finish(stage, kid), false);
  assert.equal(keys.find((k) => k.kid === nextKid).state, 'staged');
  live = { ...snapshot, tokensNotBefore: 1 };
  assert.equal(await finish(next, nextKid), false);
  assert.equal(keys.find((k) => k.kid === nextKid).has_private, 0);
  live = snapshot;
  const third = await stageRotation(host, snapshot);
  kill = 1;
  assert.equal(await finish(third, thumbprint(third.key)), false);
  kill = 0;
  const fourth = await stageRotation(host, snapshot);
  assert.equal(await finish(fourth, thumbprint(fourth.key), false), false);
  const fifth = await stageRotation(host, snapshot);
  assert.equal(await finish(fifth, thumbprint(fifth.key)), true);
  assert.deepEqual(keys.filter((k) => k.state === 'active').map((k) => k.kid), [thumbprint(fifth.key)]);
  assert.equal(keys.find((k) => k.kid === 'original').state, 'retiring');
});

// The collector and route tests both import host modules that reference the product database.
// Neither uses that global database; each supplies its own test host.
mock.module('../dist/config/database.js', { namedExports: { query: async () => [], pool: {} } });

test('backup collection rechecks the live installation and connection after external reads', async () => {
  const { collect } = await import('../dist/connect/status.js');
  const conn = { id: 'one', state: 'active', negotiated: { 'st0r-clientst0r': 1 }, outboundScopes: ['events:publish'] };
  let kill = 0, live = conn, reads = 0;
  const db = {
    beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
    query: async (sql) => {
      assert.match(sql, /^SELECT kill_switch .* LOCK IN SHARE MODE$/);
      return [[{ kill_switch: kill }]];
    },
  };
  const host = {
    listConnections: async () => [conn], killSwitch: async () => false, now: () => 30,
    pool: { getConnection: async () => db },
    getConnection: async (id, q, lock) => { assert.equal(id, conn.id); assert.equal(typeof q, 'function'); assert.equal(lock, true); reads++; return live; },
  };
  const source = { clients: async () => { kill = 1; return []; }, rules: async () => [] };
  assert.equal((await collect(host, source)).queued, 0);
  assert.equal(reads, 0, 'a kill switch engaged during collection stops all connection reads');
  kill = 0;
  const changed = { ...source, clients: async () => { live = { ...conn, state: 'revoked' }; return []; } };
  assert.equal((await collect(host, changed)).queued, 0);
  assert.equal(reads, 1);
});

test('peer-facing paths answer 404 while Connect is off; the status API is for administrators only', async () => {
  process.env.JWT_SECRET ||= 'connect-kit-test-secret-0123456789abcdef';
  const { requireAdmin } = await import('../dist/middleware/auth.js');
  mock.module('../dist/middleware/auth.js', { namedExports: {
    requireAdmin,
    authenticate: (req, _res, next) => { req.user = JSON.parse(req.headers['x-test-user']); next(); },
  } });
  const { connectAdmin, connectInbound } = await import('../dist/connect/routes.js');
  let peerHost = null;
  const rt = { config: connectConfig({}, null), host: () => peerHost };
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

    // A directly connected peer cannot spoof an allowed egress with a forwarding header.
    // Even an oversized request from that peer is refused by the source gate before express.raw.
    const { ConnectHost } = await import('../dist/connect/host.js');
    const { connectSecrets } = await import('../dist/connect/keys.js');
    peerHost = new ConnectHost({
      pool: {}, publicUrl: 'https://st0r.example.test', secrets: connectSecrets('cd'.repeat(32)),
      appVersion: 't', allowedPeers: ['clientst0r'], allowedSources: ['198.51.100.4/32'],
    });
    rt.config.enabled = true;
    const spoofed = await fetch(base + '/.well-known/agit8or-connect', { headers: { 'X-Forwarded-For': '198.51.100.4' } });
    assert.equal(spoofed.status, 403);
    assert.equal((await spoofed.json()).error.code, 'source_not_authorised');
    const large = await fetch(base + '/connect/v1/token', { method: 'POST', body: 'x'.repeat(1024 * 1024 + 1) });
    assert.equal(large.status, 403);
    assert.equal((await large.json()).error.code, 'source_not_authorised');
  } finally {
    server.close();
  }
});
