// npm run build && AGIT8OR_CONNECT_UPSTREAM=/path/to/agit8or-connect node --test tests/connect-interop.test.mjs
// INTG-5: St0r's Connect installation (real MariaDB, real HTTPS on 127.0.0.1) against upstream's independent
// Python reference peer acting as a ClientSt0r hub (fixtures/connect-hub.mjs). Both pairing directions, SAS,
// approvals, DPoP tokens, signed events, duplicates, rotation on both sides, revocation, the kill switch, two hub
// installations with identical tenant ids, restart recovery and refused inputs. Synthetic data only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { startMariaDb, mariadbMissing } from './fixtures/throwaway-mariadb.mjs';
import { hubMissing, makePki, makeNetwork, startHub } from './fixtures/connect-hub.mjs';
import { freePort } from './fixtures/throwaway-sshd.mjs';

const skip = mariadbMissing || hubMissing;
const dir = mkdtempSync(join(tmpdir(), 'st0r-connect-'));
let db, pool, st0r, hub1, hub2, server, net, pki, mk;
const S = {};

after(async () => {
  // On CI (or with CONNECT_DEBUG) the hubs' stderr is printed, so a failure there can be diagnosed from the log.
  if (process.env.CONNECT_DEBUG || process.env.CI) console.error('hub1 stderr:', hub1?.stderr(), '\nhub2 stderr:', hub2?.stderr());
  await hub1?.stop(); await hub2?.stop();
  server?.close();
  await pool?.end();
  await db?.stop();
  rmSync(dir, { recursive: true, force: true });
});

test('setup: MariaDB, test CA, St0r over HTTPS and two stand-in ClientSt0r hubs', { skip }, async () => {
  db = await startMariaDb(join(dir, 'db'));
  Object.assign(process.env, db.env, { JWT_SECRET: 'connect-interop-test-secret-0123456789abcdef' });
  const ports = { st0r: await freePort(), hub1: await freePort(), hub2: await freePort() };
  const names = { st0r: 'st0r.example.test', hub1: 'hub-one.example.test', hub2: 'hub-two.example.test' };
  pki = makePki(join(dir, 'pki'), Object.values(names));
  net = makeNetwork(dir, [{ name: names.st0r, port: ports.st0r }, { name: names.hub1, port: ports.hub1 }, { name: names.hub2, port: ports.hub2 }]);

  const mysql = (await import('mysql2/promise')).default;
  pool = mysql.createPool({ ...{ host: '127.0.0.1', port: Number(db.env.DB_PORT), user: 'test', password: 'test', database: 'urbackup_gui' }, connectionLimit: 8 });
  const { ConnectHost } = await import('../dist/connect/host.js');
  const { connectSecrets } = await import('../dist/connect/keys.js');
  const { connectInbound } = await import('../dist/connect/routes.js');
  const { enableFeatures } = await import('../dist/connect/scheduler.js');
  const { profileCatalog } = await import('../dist/connect/kit.js');
  mk = (extra = {}) => new ConnectHost({
    allowedSources: ['127.0.0.1/32'], ...extra, pool, publicUrl: `https://${names.st0r}:${ports.st0r}`, secrets: connectSecrets('ab'.repeat(32)), appVersion: '3.2.162-test',
    allowedPeers: ['clientst0r'], extensions: { 'customer-directory': [1], 'st0r-clientst0r': [1] }, profiles: profileCatalog(),
    inboundEvents: ['clientst0r.ticket.status'], transport: { resolver: net.resolver, _dialer: net.dialer },
  }).init().then((h) => { enableFeatures(h); return h; });
  st0r = await mk();
  const app = express();
  const rt = { config: { enabled: true }, host: () => st0r };
  app.use('/.well-known/agit8or-connect', connectInbound(rt));
  app.use('/connect/v1', connectInbound(rt));
  server = createServer({ cert: readFileSync(pki.leaves[names.st0r].cert), key: readFileSync(pki.leaves[names.st0r].key) }, app);
  await new Promise((r) => server.listen(ports.st0r, '127.0.0.1', r));

  const st0rPeer = [{ name: names.st0r, port: ports.st0r }];
  hub1 = await startHub(join(dir, 'hub1'), { name: names.hub1, port: ports.hub1, ...pki.leaves[names.hub1], net, caPem: pki.caPem, peers: st0rPeer });
  hub2 = await startHub(join(dir, 'hub2'), { name: names.hub2, port: ports.hub2, ...pki.leaves[names.hub2], net, caPem: pki.caPem, peers: st0rPeer });
  for (const n of ['Acme Dental', 'Acme Dental', 'Birch Legal']) db.sql(`INSERT INTO customers (name) VALUES ('${n}')`);
  S.names = names;
  S.dest = (name) => ({ addresses: [{ net: `${net.ipOf(name)}/32` }], caPem: pki.caPem });
});

test('discovery: St0r publishes a same-origin document; off-path and unknown routes answer 404', { skip }, async () => {
  const { handleInbound } = await import('../dist/connect/inbound.js');
  const d = await handleInbound(st0r, { method: 'GET', path: '/.well-known/agit8or-connect', url: st0r.url('/.well-known/agit8or-connect'), headers: {}, body: Buffer.alloc(0), source: '127.0.0.1' });
  assert.equal(d.status, 200);
  assert.equal(d.body.app.type, 'st0r');
  assert.equal(d.body.app.installation_id, st0r.installationId);
  for (const ep of Object.values(d.body.endpoints)) assert.ok(String(ep).startsWith(st0r.base), ep);
  assert.deepEqual(d.body.extensions, { 'customer-directory': 1, 'st0r-clientst0r': 1 }); // only what is implemented
  const nf = await handleInbound(st0r, { method: 'GET', path: '/connect/v1/nope', url: st0r.url('/connect/v1/nope'), headers: {}, body: Buffer.alloc(0), source: '127.0.0.1' });
  assert.equal(nf.status, 404);
});

test('hub initiates, St0r responds: SAS match, approvals on both sides, tokens and events both ways', { skip }, async () => {
  const life = await import('../dist/connect/lifecycle.js');
  const { code } = await life.createInvitation(st0r, 1, 'Hub one');
  const started = await hub1.ok('start_pairing', { base: `https://${S.names.st0r}:${net.dial[net.ipOf(S.names.st0r)]}`, code, scopes: ['connection:read', 'customers:discover', 'events:publish'] });
  const [row] = await pool.query('SELECT id FROM connect_connection WHERE request_id = ?', [started.request_id]).then(([r]) => r);
  let conn = await st0r.requireConnection(row.id);
  assert.equal(conn.state, 'awaiting_local_approval');
  assert.equal(conn.sas, started.sas, 'both administrators see the same SAS');
  assert.equal(await hub1.ok('poll', { connection_id: started.connection_id }).then((r) => r.status), 'pending');

  // A refused approval (unknown customer) changes nothing: the transaction rolls back.
  await assert.rejects(life.approveRequest(st0r, conn, 1, { scopes: ['events:publish'], grants: [{ remote_tenant: 'clientst0r-1', customer_id: 999, scopes: ['events:publish'] }], requestedScopes: ['connection:read', 'events:publish'], destination: S.dest(S.names.hub1) }), /does not exist/);
  conn = await st0r.requireConnection(row.id);
  assert.equal(conn.state, 'awaiting_local_approval');
  assert.equal(Number((await pool.query('SELECT COUNT(*) n FROM connect_tenant_grant'))[0][0].n), 0);
  // A scope St0r does not offer is refused.
  await assert.rejects(life.approveRequest(st0r, conn, 1, { scopes: ['backups:delete'], grants: [], requestedScopes: [], destination: S.dest(S.names.hub1) }), /invalid_scope/);

  conn = await life.approveRequest(st0r, conn, 1, { scopes: ['connection:read', 'customers:discover', 'events:publish'], grants: [{ remote_tenant: 'clientst0r-1', customer_id: 1, scopes: ['events:publish'] }], requestedScopes: ['connection:read', 'events:publish'], destination: S.dest(S.names.hub1) });
  assert.equal(conn.state, 'active');
  assert.equal(await hub1.ok('poll', { connection_id: started.connection_id }).then((r) => r.status), 'approved');
  await hub1.ok('accept', { connection_id: started.connection_id, scopes: ['connection:read', 'events:publish'], tenant_grants: [{ remote_tenant: 'st0r-customer-1', local_tenant: 'clientst0r-1', scopes: ['events:publish'] }] });

  // The hub calls St0r with a DPoP-bound token.
  const t = await hub1.ok('call', { connection_id: started.connection_id, url: `${st0r.base}/connect/v1/test` });
  assert.equal(t.status, 200);
  assert.deepEqual(t.body.scopes, ['connection:read', 'customers:discover', 'events:publish']);
  const tenant = await hub1.ok('call', { connection_id: started.connection_id, url: `${st0r.base}/connect/v1/test`, tenant: 'clientst0r-1' });
  assert.equal(tenant.body.tenant, 'granted');
  const caps = await hub1.ok('call', { connection_id: started.connection_id, url: `${st0r.base}/connect/v1/capabilities` });
  assert.deepEqual(caps.body.tenants, [{ tenant: 'clientst0r-1', scopes: ['events:publish'] }]);

  // A signed connection event, then the same id again.
  const eid = randomUUID();
  assert.equal((await hub1.ok('send_event', { connection_id: started.connection_id, type: 'connect.test', event_id: eid })).body.status, 'accepted');
  assert.equal((await hub1.ok('send_event', { connection_id: started.connection_id, type: 'connect.test', event_id: eid })).body.status, 'duplicate');
  // A profile event St0r does not implement yet is refused, and does not consume its id.
  const refused = await hub1.ok('send_event', { connection_id: started.connection_id, type: 'clientst0r.ticket.status', tenant: 'clientst0r-1', event_id: randomUUID(), data: {} });
  assert.equal(refused.status, 403);

  // St0r's own test: discovery, token, permissions, capabilities, signed connect.test — all against the hub.
  const steps = await life.testConnection(st0r, await st0r.requireConnection(row.id), 1);
  assert.deepEqual(steps.map((s) => [s.step, s.ok]), [['discovery', true], ['authentication', true], ['permissions', true], ['customer_mapping', true], ['event_delivery', true]]);
  S.a = { st0r: row.id, hub: started.connection_id };
});

test('rotation on both sides: the peer fetches the endorsed JWKS and accepts the new key', { skip }, async () => {
  const life = await import('../dist/connect/lifecycle.js');
  const before = (await pool.query("SELECT kid FROM connect_key WHERE connection_id = ? AND state = 'active'", [S.a.st0r]))[0][0].kid;
  assert.equal(await life.rotate(st0r, await st0r.requireConnection(S.a.st0r), 1), true);
  const keys = (await pool.query('SELECT kid, state FROM connect_key WHERE connection_id = ? ORDER BY created_at', [S.a.st0r]))[0];
  assert.ok(keys.some((k) => k.kid === before && k.state === 'retiring'));
  assert.ok(keys.some((k) => k.kid !== before && k.state === 'active'));
  const steps = await life.testConnection(st0r, await st0r.requireConnection(S.a.st0r), 1);
  assert.ok(steps.every((s) => s.ok), JSON.stringify(steps));
  // The hub rotates; its token request with the staged key makes St0r refresh the hub's endorsed JWKS.
  await pool.query('UPDATE connect_connection SET remote_keys_fetched_at = 0 WHERE id = ?', [S.a.st0r]);
  assert.equal((await hub1.ok('rotate', { connection_id: S.a.hub })).rotated, true);
  assert.equal((await hub1.ok('call', { connection_id: S.a.hub, url: `${st0r.base}/connect/v1/test` })).status, 200);
});

test('key rotation reservations serialize and stale decisions cannot reactivate keys', { skip }, async () => {
  const { stageRotation, finishRotation } = await import('../dist/connect/outbound.js');
  const { thumbprint } = await import('../dist/vendor/agit8or-connect/typescript/src/index.js');
  const life = await import('../dist/connect/lifecycle.js');
  const conn = await st0r.requireConnection(S.a.st0r);
  const keys = async () => (await pool.query('SELECT kid, state, private_key_enc IS NOT NULL AS has_private FROM connect_key WHERE connection_id = ?', [conn.id]))[0];
  const [one, two] = await Promise.allSettled([stageRotation(st0r, conn), stageRotation(st0r, conn)]);
  const winner = [one, two].find((r) => r.status === 'fulfilled').value;
  assert.equal([one, two].filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal([one, two].find((r) => r.status === 'rejected').reason.code, 'invalid_transition');
  const kid = thumbprint(winner.key);
  assert.equal((await keys()).filter((k) => k.state === 'staged').length, 1);
  // A crash can leave a stage; after its deadline a new reservation wipes it, even if an old reply arrives.
  await pool.query('UPDATE connect_key SET created_at = ? WHERE connection_id = ? AND kid = ?', [st0r.now() - 301, conn.id, kid]);
  const next = await stageRotation(st0r, conn);
  const nextKid = thumbprint(next.key);
  assert.equal(await finishRotation(st0r, conn, winner.previousKid, kid, true, 86400), false);
  assert.ok((await keys()).some((k) => k.kid === kid && k.state === 'failed' && Number(k.has_private) === 0));
  assert.ok((await keys()).some((k) => k.kid === nextKid && k.state === 'staged'));
  // Suspension while the exchange is in flight refuses the reply and destroys just that stage.
  await life.suspend(st0r, conn, 1);
  assert.equal(await finishRotation(st0r, conn, next.previousKid, nextKid, true, 86400), false);
  assert.ok((await keys()).some((k) => k.kid === nextKid && k.state === 'failed' && Number(k.has_private) === 0));
  assert.deepEqual((await keys()).filter((k) => k.state === 'active').map((k) => k.kid), [winner.previousKid]);
  await assert.rejects(stageRotation(st0r, conn), { code: 'invalid_transition' });
  await life.resume(st0r, await st0r.requireConnection(conn.id), 1);
});

test('customer directory export: the hub sees only what an administrator selected, fresh on every read', { skip }, async () => {
  const dir = await import('../dist/connect/directory.js');
  const read = () => hub1.ok('call', { connection_id: S.a.hub, url: `${st0r.base}/connect/v1/customer-directory` });
  let r = await read();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { customers: [] }, 'empty by default');
  const conn = await st0r.requireConnection(S.a.st0r);
  await assert.rejects(dir.setExportSelection(st0r, conn, 1, [1, 999]), /does not exist/);
  await assert.rejects(dir.setExportSelection(st0r, conn, 1, [1, 1]), /duplicate/);
  await assert.rejects(dir.setExportSelection(st0r, conn, 1, Array.from({ length: 501 }, (_, i) => i + 1)), /at most 500/);
  db.sql("INSERT INTO customers (id, name) VALUES (40, 'Bad\\tname')");
  await assert.rejects(dir.setExportSelection(st0r, conn, 1, [40]), /cannot be shared/);
  assert.deepEqual(await dir.setExportSelection(st0r, conn, 1, [1, 3]), { selected: 2 });
  r = await read();
  assert.deepEqual(r.body, { customers: [{ id: 'st0r-customer-1', label: 'Acme Dental' }, { id: 'st0r-customer-3', label: 'Birch Legal' }] });
  assert.equal(r.status, 200);
  // A deleted customer drops out at once; nothing else is listed.
  db.sql('UPDATE customers SET is_active = 0 WHERE id = 3');
  assert.deepEqual((await read()).body.customers.map((c) => c.id), ['st0r-customer-1']);
  db.sql('UPDATE customers SET is_active = 1 WHERE id = 3');
  // Without customers:discover on the connection, the hub is refused.
  const scopes = (await st0r.requireConnection(S.a.st0r)).inboundScopes;
  await pool.query('UPDATE connect_connection SET inbound_scopes = ? WHERE id = ?', [JSON.stringify(scopes.filter((x) => x !== 'customers:discover')), S.a.st0r]);
  const refused = await hub1.op('call', { connection_id: S.a.hub, url: `${st0r.base}/connect/v1/customer-directory` });
  assert.ok(!refused.ok || refused.result.status === 403, JSON.stringify(refused));
  await pool.query('UPDATE connect_connection SET inbound_scopes = ? WHERE id = ?', [JSON.stringify(scopes), S.a.st0r]);
  // Deterministically remove the grant after DPoP verification, just before the
  // resource transaction. The pre-auth snapshot still includes customers:discover.
  const originalCheck = st0r.limits.check.bind(st0r.limits);
  let changed = false;
  st0r.limits.check = async (...args) => {
    const result = await originalCheck(...args);
    if (!changed && args[0] === 'api.connection' && args[1] === S.a.st0r) {
      await pool.query('UPDATE connect_connection SET inbound_scopes = ? WHERE id = ?', [JSON.stringify(scopes.filter((x) => x !== 'customers:discover')), S.a.st0r]);
      changed = true;
    }
    return result;
  };
  try {
    const raced = await hub1.op('call', { connection_id: S.a.hub, url: `${st0r.base}/connect/v1/customer-directory` });
    assert.equal(changed, true, 'the grant was removed during authentication');
    assert.equal(raced.ok, true, JSON.stringify(raced));
    assert.equal(raced.result.status, 403);
    assert.equal(raced.result.body.error.code, 'insufficient_scope');
    assert.equal(raced.result.body.customers, undefined);
  } finally {
    st0r.limits.check = originalCheck;
    await pool.query('UPDATE connect_connection SET inbound_scopes = ? WHERE id = ?', [JSON.stringify(scopes), S.a.st0r]);
  }
  assert.equal((await read()).status, 200);
  const audit = (await pool.query('SELECT record FROM connect_audit'))[0].map((x) => x.record).join('\n');
  assert.doesNotMatch(audit, /Acme Dental|Birch Legal/);
});

test('refused: bearer tokens, forged signatures, unknown connections; restart keeps working', { skip }, async () => {
  const { handleInbound } = await import('../dist/connect/inbound.js');
  const call = (path, headers, body = '') => handleInbound(st0r, { method: body ? 'POST' : 'GET', path, url: st0r.url(path), headers, body: Buffer.from(body), source: '127.0.0.1' });
  assert.equal((await call('/connect/v1/test', { authorization: 'Bearer abc' })).status, 401);
  const forged = await call('/connect/v1/events', { 'agit8or-connection': S.a.st0r, 'agit8or-event-id': randomUUID(), 'agit8or-timestamp': String(Math.floor(Date.now() / 1000)), 'agit8or-key-id': 'x', 'agit8or-signature': 'AAAA' }, '{}');
  assert.equal(forged.status, 401);
  const unknown = await call('/connect/v1/events', { 'agit8or-connection': randomUUID() }, '{}');
  assert.equal(unknown.status, 401);
  const tok = await call('/connect/v1/token', { 'content-type': 'application/x-www-form-urlencoded' }, `grant_type=client_credentials&client_id=${S.a.st0r}`);
  assert.equal(tok.status, 400);
  // A new process (same database, same APP_SECRET_KEY) keeps the identity, keys and connection.
  const id = st0r.installationId;
  st0r = await mk();
  assert.equal(st0r.installationId, id);
  assert.equal((await hub1.ok('call', { connection_id: S.a.hub, url: `${st0r.base}/connect/v1/test` })).status, 200);
});

test('a second hub installation with the same tenant ids stays separate', { skip }, async () => {
  const life = await import('../dist/connect/lifecycle.js');
  const { code } = await life.createInvitation(st0r, 1, 'Hub two');
  const started = await hub2.ok('start_pairing', { base: st0r.base, code, scopes: ['connection:read', 'events:publish'] });
  const [[row]] = await pool.query('SELECT id FROM connect_connection WHERE request_id = ?', [started.request_id]);
  await life.approveRequest(st0r, await st0r.requireConnection(row.id), 1, { scopes: ['connection:read', 'events:publish'], grants: [{ remote_tenant: 'clientst0r-1', customer_id: 2, scopes: ['events:publish'] }], requestedScopes: ['connection:read'], destination: S.dest(S.names.hub2) });
  await hub2.ok('poll', { connection_id: started.connection_id });
  await hub2.ok('accept', { connection_id: started.connection_id, scopes: ['connection:read'], tenant_grants: [] });
  const { resolveGrant } = await import('../dist/connect/inbound.js');
  assert.equal((await resolveGrant(st0r.q(), S.a.st0r, 'clientst0r-1')).customerId, 1);
  assert.equal((await resolveGrant(st0r.q(), row.id, 'clientst0r-1')).customerId, 2);
  assert.equal(await resolveGrant(st0r.q(), row.id, 'st0r-customer-1'), null); // our own ids are never accepted as-is
  const caps = await hub2.ok('call', { connection_id: started.connection_id, url: `${st0r.base}/connect/v1/capabilities` });
  assert.deepEqual(caps.body.tenants, [{ tenant: 'clientst0r-1', scopes: ['events:publish'] }]);
  S.b = { st0r: row.id, hub: started.connection_id };
});

test('source allowlist: peers outside it are refused before anything else; discovery is protected', { skip }, async () => {
  // The hub reaches St0r from 127.0.0.1 (the test network maps every name to a local port).
  const previous = st0r;
  try {
    st0r = await mk({ allowedSources: ['198.51.100.0/24', '2001:db8::/32'] });
    const r = await hub1.op('call', { connection_id: S.a.hub, url: `${st0r.base}/connect/v1/test` });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'source_not_authorised');
    const { handleInbound } = await import('../dist/connect/inbound.js');
    const doc = await handleInbound(st0r, { method: 'GET', path: '/.well-known/agit8or-connect', url: '', headers: {}, body: Buffer.alloc(0), source: '127.0.0.1' });
    assert.equal(doc.status, 403);
    assert.equal(doc.body.error.code, 'source_not_authorised');
    const inside = await handleInbound(st0r, { method: 'POST', path: '/connect/v1/token', url: '', headers: {}, body: Buffer.alloc(0), source: '198.51.100.9' });
    assert.notEqual(inside.body?.error?.code, 'source_not_authorised', 'an allowed address gets past the check');
    st0r = await mk({ allowedSources: ['127.0.0.1/32'] });
    const ok = await hub1.ok('call', { connection_id: S.a.hub, url: `${st0r.base}/connect/v1/test` });
    assert.equal(ok.status, 200);
  } finally {
    st0r = previous;
  }
});

test('kill switch: every API call answers 503 and connections are suspended; release resumes nothing', { skip }, async () => {
  const life = await import('../dist/connect/lifecycle.js');
  const old = await hub1.ok('get_token', { connection_id: S.a.hub, scopes: ['connection:read'] });
  await new Promise((r) => setTimeout(r, 1100)); // tokens_not_before has one-second resolution
  await life.setKillSwitch(st0r, true, 'cli');
  // The hub's token request is answered 503 kill_switch (the harness reports it as a failed op).
  const r = await hub1.op('call', { connection_id: S.a.hub, url: `${st0r.base}/connect/v1/test` });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'kill_switch');
  const { handleInbound } = await import('../dist/connect/inbound.js');
  const direct = await handleInbound(st0r, { method: 'POST', path: '/connect/v1/token', url: st0r.url('/connect/v1/token'), headers: {}, body: Buffer.alloc(0), source: '127.0.0.1' });
  assert.equal(direct.status, 503);
  assert.equal(direct.body.error.code, 'kill_switch');
  const health = await handleInbound(st0r, { method: 'GET', path: '/connect/v1/health', url: st0r.url('/connect/v1/health'), headers: {}, body: Buffer.alloc(0), source: '127.0.0.1' });
  assert.equal(health.status, 200, 'discovery and health still answer');
  assert.equal((await st0r.requireConnection(S.a.st0r)).state, 'suspended');
  await life.setKillSwitch(st0r, false, 1);
  assert.equal((await st0r.requireConnection(S.a.st0r)).state, 'suspended');
  await life.resume(st0r, await st0r.requireConnection(S.a.st0r), 1);
  await life.resume(st0r, await st0r.requireConnection(S.b.st0r), 1);
  // Tokens issued before the suspension are refused (tokens_not_before); a fresh one works.
  const url = `${st0r.base}/connect/v1/test`;
  assert.equal((await hub1.ok('call', { connection_id: S.a.hub, url, token: old.access_token })).status, 401);
  const fresh = await hub1.ok('get_token', { connection_id: S.a.hub, scopes: ['connection:read'] });
  assert.equal((await hub1.ok('call', { connection_id: S.a.hub, url, token: fresh.access_token })).status, 200);
});

test('disconnect: the hub is told and revokes its side; St0r keeps customers and audit', { skip }, async () => {
  const life = await import('../dist/connect/lifecycle.js');
  const active = await st0r.requireConnection(S.a.st0r);
  await life.suspend(st0r, active, 1);
  const suspended = await st0r.requireConnection(S.a.st0r);
  await life.resume(st0r, suspended, 1);
  const out = await life.revoke(st0r, await st0r.requireConnection(S.a.st0r), 1, true);
  assert.equal(out.peerNotified, true);
  const info = await hub1.ok('info');
  assert.equal(info.connections[S.a.hub].state, 'revoked');
  assert.equal((await st0r.requireConnection(S.a.st0r)).state, 'revoked');
  // Concurrent admin requests may have read an earlier connection snapshot.
  await assert.rejects(life.setGrants(st0r, active, 1, [{ remote_tenant: 'clientst0r-1', customer_id: 1, scopes: ['events:publish'] }]), { code: 'invalid_transition' });
  await assert.rejects(life.suspend(st0r, active, 1), { code: 'invalid_transition' });
  await assert.rejects(life.resume(st0r, suspended, 1), { code: 'invalid_transition' });
  assert.equal((await st0r.requireConnection(S.a.st0r)).state, 'revoked');
  assert.equal(Number((await pool.query('SELECT COUNT(*) n FROM connect_tenant_grant WHERE connection_id = ? AND active = 1', [S.a.st0r]))[0][0].n), 0);
  assert.equal(Number((await pool.query("SELECT COUNT(*) n FROM connect_key WHERE connection_id = ? AND private_key_enc IS NOT NULL", [S.a.st0r]))[0][0].n), 0);
  assert.equal(Number((await pool.query('SELECT COUNT(*) n FROM customers'))[0][0].n), 4); // 3 + one added by the export test
  const { verifyAuditChain } = await import('../dist/connect/stores.js');
  const chain = await verifyAuditChain(pool);
  assert.ok(chain.entries > 10);
  assert.equal(chain.firstBad, null);
  const text = (await pool.query('SELECT record FROM connect_audit'))[0].map((r) => r.record).join('\n');
  assert.doesNotMatch(text, /eyJ[\w-]{10,}\.[\w-]{10,}\./, 'no JWS in the audit');
});

test('St0r initiates, the hub responds: invitation code, SAS, both approvals, test', { skip }, async () => {
  const life = await import('../dist/connect/lifecycle.js');
  const { code } = await hub1.ok('create_invitation');
  const conn = await life.pairWithCode(st0r, 1, { name: 'Hub one again', base: hub1.base, code, requestedScopes: ['connection:read', 'customers:discover', 'events:publish'], destination: S.dest(S.names.hub1) });
  assert.equal(conn.state, 'awaiting_remote_approval');
  const hubConnId = (await hub1.ok('info')).requests[conn.requestId];
  assert.equal(await hub1.ok('sas', { connection_id: hubConnId }), conn.sas);
  await hub1.ok('approve', { request_id: conn.requestId, scopes: ['connection:read', 'customers:discover', 'events:publish'], requested_scopes: ['connection:read', 'events:publish'], tenant_grants: [{ remote_tenant: 'st0r-customer-3', local_tenant: 'clientst0r-1', scopes: ['events:publish'] }] });
  assert.equal(await life.poll(st0r, await st0r.requireConnection(conn.id)), 'approved');
  await life.acceptPairing(st0r, await st0r.requireConnection(conn.id), 1, { scopes: ['connection:read', 'events:publish'], grants: [] });
  const live = await st0r.requireConnection(conn.id);
  assert.deepEqual(live.outboundScopes, ['connection:read', 'customers:discover', 'events:publish']);
  S.c = { st0r: conn.id, hub: hubConnId };
  const steps = await life.testConnection(st0r, live, 1);
  assert.ok(steps.every((s) => s.ok), JSON.stringify(steps));
  assert.equal((await hub1.ok('call', { connection_id: hubConnId, url: `${st0r.base}/connect/v1/test` })).status, 200);
});

test('customer directory import: preview, create, link, rename, conflicts, stale reviews; nothing else changes', { skip }, async () => {
  const dir = await import('../dist/connect/directory.js');
  const { tick } = await import('../dist/connect/scheduler.js');
  const count = async (sql) => Number((await pool.query(sql))[0][0].n);
  db.sql("INSERT INTO customers (id, name) VALUES (50, 'shared COMPANY')");
  await hub1.ok('share', { connection_id: S.c.hub, ids: ['clientst0r-1', 'private'] });
  const conn = () => st0r.requireConnection(S.c.st0r);
  const grantsBefore = await count('SELECT COUNT(*) n FROM connect_tenant_grant');
  const usersBefore = await count('SELECT COUNT(*) n FROM customer_users');
  const customersBefore = await count('SELECT COUNT(*) n FROM customers');

  let p = await dir.previewDirectory(st0r, await conn());
  const byId = (id) => p.rows.find((r) => r.id === id);
  assert.deepEqual(p.rows.map((r) => [r.id, r.label, r.action]), [['clientst0r-1', 'Shared company', 'new'], ['private', 'Unselected company', 'new']]);
  assert.deepEqual(byId('clientst0r-1').suggestions, [{ id: 50, name: 'shared COMPANY' }], 'a name match is a suggestion only');
  assert.equal(await count('SELECT COUNT(*) n FROM connect_customer_link'), 0, 'preview writes nothing');

  await assert.rejects(dir.applyDecisions(st0r, S.c.st0r, 1, Array.from({ length: 501 }, () => ({ review: 'a'.repeat(64), action: 'skip' }))), /1 to 500/);
  await assert.rejects(dir.applyDecisions(st0r, S.c.st0r, 1, [{ review: byId('private').review, action: 'merge' }]), /unknown action/);
  let res = await dir.applyDecisions(st0r, S.c.st0r, 1, [
    { review: byId('clientst0r-1').review, action: 'link', customer_id: 50 },
    { review: byId('private').review, action: 'create' },
    { review: 'f'.repeat(64), action: 'create' },
  ]);
  assert.deepEqual(res.map((r) => r.result), ['applied', 'applied', 'stale']);
  assert.equal(res[0].customer_id, 50);
  assert.equal(await count('SELECT COUNT(*) n FROM customers'), customersBefore + 1);
  // The same reviews again are stale: the state they were made against has changed.
  res = await dir.applyDecisions(st0r, S.c.st0r, 1, [{ review: byId('private').review, action: 'create' }]);
  assert.equal(res[0].result, 'stale');

  // Linking kept St0r's name; the hub's is now offered as a rename.
  p = await dir.previewDirectory(st0r, await conn());
  assert.deepEqual(p.rows.map((r) => r.action), ['rename', 'unchanged']);
  res = await dir.applyDecisions(st0r, S.c.st0r, 1, [{ review: byId('clientst0r-1').review, action: 'rename' }]);
  assert.equal(res[0].result, 'applied');
  assert.equal(db.sql('SELECT name FROM customers WHERE id = 50').trim(), 'Shared company');

  // Both sides changed the name since the last sync: a conflict, which only use_remote or keep_local resolves.
  db.sql("UPDATE customers SET name = 'Local edit' WHERE id = 50");
  db.sql("UPDATE connect_customer_link SET last_label = 'Older name' WHERE customer_id = 50");
  p = await dir.previewDirectory(st0r, await conn());
  assert.equal(byId('clientst0r-1').action, 'conflict');
  res = await dir.applyDecisions(st0r, S.c.st0r, 1, [{ review: byId('clientst0r-1').review, action: 'rename' }]);
  assert.equal(res[0].result, 'stale');
  res = await dir.applyDecisions(st0r, S.c.st0r, 1, [{ review: byId('clientst0r-1').review, action: 'keep_local' }]);
  assert.equal(res[0].result, 'applied');
  p = await dir.previewDirectory(st0r, await conn());
  assert.equal(byId('clientst0r-1').action, 'kept_local');
  assert.equal(db.sql('SELECT name FROM customers WHERE id = 50').trim(), 'Local edit');
  res = await dir.applyDecisions(st0r, S.c.st0r, 1, [{ review: byId('clientst0r-1').review, action: 'use_remote' }]);
  assert.equal(res[0].result, 'applied');
  assert.equal(db.sql('SELECT name FROM customers WHERE id = 50').trim(), 'Shared company');

  // The schedule records counts; automatic renames only when turned on, and only pure renames.
  db.sql("UPDATE customers SET name = 'Renamed here' WHERE id = 50");
  db.sql("UPDATE connect_customer_link SET last_label = 'Renamed here' WHERE customer_id = 50");
  await pool.query('UPDATE connect_directory_status SET checked_at = 0');
  assert.ok((await tick(st0r)).previews >= 1);
  assert.equal(db.sql('SELECT name FROM customers WHERE id = 50').trim(), 'Renamed here', 'no automatic rename by default');
  await dir.setAutoRename(st0r, S.c.st0r, 1, true);
  await pool.query('UPDATE connect_directory_status SET checked_at = 0');
  await tick(st0r);
  assert.equal(db.sql('SELECT name FROM customers WHERE id = 50').trim(), 'Shared company');
  assert.equal((await tick(st0r)).previews, 0, 'not again within the interval');
  const status = await dir.directoryStatus(st0r, S.c.st0r);
  assert.equal(status.counts.offered, 2);
  assert.equal(status.autoRename, true);

  // The hub stops offering a row: nothing is deleted.
  await hub1.ok('share', { connection_id: S.c.hub, ids: [] });
  p = await dir.previewDirectory(st0r, await conn());
  assert.equal(p.counts.no_longer_offered, 2);
  assert.equal(await count('SELECT COUNT(*) n FROM connect_customer_link'), 2);
  assert.equal(await count('SELECT COUNT(*) n FROM customers'), customersBefore + 1);

  // No access was granted by any of it, and the audit names no customer.
  assert.equal(await count('SELECT COUNT(*) n FROM connect_tenant_grant'), grantsBefore);
  assert.equal(await count('SELECT COUNT(*) n FROM customer_users'), usersBefore);
  const audit = (await pool.query('SELECT record FROM connect_audit'))[0].map((x) => x.record).join('\n');
  assert.doesNotMatch(audit, /Shared company|Unselected company|Local edit/);

  // Unlinking keeps the customer.
  await dir.unlink(st0r, S.c.st0r, 1, 50);
  assert.equal(db.sql('SELECT COUNT(*) FROM customers WHERE id = 50').trim(), '1');
});

test('collection reads live grants and incident episodes in the same second have distinct IDs', { skip }, async () => {
  const st = await import('../dist/connect/status.js');
  const life = await import('../dist/connect/lifecycle.js');
  const conn = await st0r.requireConnection(S.c.st0r);
  const grants = [{ remote_tenant: 'clientst0r-1', customer_id: 3, scopes: ['events:publish'] }];
  const asset = 'st0r:1:700';
  const clock = st0r.now;
  const fixed = st0r.now();
  const client = { id: 700, name: 'pc-isolation-test', file_ok: false, image_backups_disabled: true, lastbackup: fixed * 1000 };
  const rules = [{ type: 'backup_failure', enabled: true, threshold: null }];
  const source = { clients: async () => [client], rules: async () => rules };
  try {
    st0r.now = () => fixed;
    await life.setGrants(st0r, conn, 1, grants);
    await st.setRoutes(st0r, conn.id, 1, { out: ['alert.raised', 'alert.updated', 'alert.resolved', 'st0r.backup.health'] });
    await pool.query('INSERT INTO customer_clients (customer_id, server_id, client_name, client_id) VALUES (?, ?, ?, ?)', [3, 1, client.name, '700']);
    const stale = await st.collect(st0r, { ...source, clients: async () => {
      await life.setGrants(st0r, conn, 1, []);
      return [client];
    } });
    assert.equal(stale.queued, 0, 'a grant removed during the external read is not used');
    await life.setGrants(st0r, conn, 1, grants);
    await st.collect(st0r, source);
    client.file_ok = true;
    await st.collect(st0r, source);
    client.file_ok = false;
    await st.collect(st0r, source);
    const [rows] = await pool.query('SELECT incident_id, state, opened_at, customer_id FROM connect_incident WHERE connection_id = ? AND asset_id = ?', [conn.id, asset]);
    assert.equal(rows.length, 2);
    assert.equal(new Set(rows.map((r) => r.incident_id)).size, 2);
    assert.deepEqual(rows.map((r) => r.state).sort(), ['open', 'resolved']);
    assert.ok(rows.every((r) => Number(r.opened_at) === fixed && Number(r.customer_id) === 3));
    // Both customer grants remain active; removing a client mapping must still stop queued
    // events immediately, even before the next snapshot updates the asset's owner.
    await life.setGrants(st0r, conn, 1, [...grants, { remote_tenant: 'private', customer_id: 1, scopes: ['events:publish'] }]);
    const [oldQueued] = await pool.query("SELECT id FROM connect_outbox WHERE connection_id = ? AND state = 'pending'", [conn.id]);
    assert.ok(oldQueued.length > 0);
    await pool.query('DELETE FROM customer_clients WHERE server_id = ? AND client_name = ?', [1, client.name]);
    await pool.query('INSERT INTO customer_clients (customer_id, server_id, client_name, client_id) VALUES (?, ?, ?, ?)', [1, 1, client.name, '700']);
    const rejected = await st.deliver(st0r);
    assert.equal(rejected.sent, 0);
    assert.equal(rejected.dead, oldQueued.length, 'the stale assignment is rejected despite the old customer grant');
    const transferred = await st.collect(st0r, source);
    assert.equal(transferred.queued, 2, 'same health state gets a fresh snapshot and incident for the new tenant');
    const [fresh] = await pool.query("SELECT envelope FROM connect_outbox WHERE connection_id = ? AND state = 'pending'", [conn.id]);
    assert.equal(fresh.length, 2);
    const events = fresh.map((r) => JSON.parse(r.envelope));
    assert.ok(events.every((e) => e.tenant === 'st0r-customer-1'));
    const newIncident = events.find((e) => e.type === 'alert.raised').data.incident_id;
    assert.ok(!rows.some((r) => r.incident_id === newIncident), 'never reuse an incident from a different tenant');

  } finally {
    st0r.now = clock;
    // Isolate the fixture from the following full status/outbox test; no event was delivered.
    await pool.query('DELETE FROM connect_outbox WHERE connection_id = ?', [conn.id]);
    await pool.query('DELETE FROM connect_incident WHERE connection_id = ? AND asset_id = ?', [conn.id, asset]);
    await pool.query('DELETE FROM connect_asset WHERE connection_id = ? AND asset_id = ?', [conn.id, asset]);
    await pool.query('DELETE FROM customer_clients WHERE server_id = ? AND client_name = ?', [1, client.name]);
    await st.setRoutes(st0r, conn.id, 1, {});
    await life.setGrants(st0r, conn, 1, []);
  }
});

test('backup status (st0r-clientst0r/1): approved routes, health, alerts, ticket status, outbox, dead letters', { skip }, async () => {
  const st = await import('../dist/connect/status.js');
  const life = await import('../dist/connect/lifecycle.js');
  const count = async (sql, args = []) => Number((await pool.query(sql, args))[0][0].n);
  const conn = () => st0r.requireConnection(S.c.st0r);
  assert.equal((await conn()).negotiated['st0r-clientst0r'], 1);
  // Customer 3 is mapped to the hub's company (the hub granted st0r-customer-3); customer 1 is mapped to a company
  // the hub never granted us, so its events will be refused there.
  await life.setGrants(st0r, await conn(), 1, [
    { remote_tenant: 'clientst0r-1', customer_id: 3, scopes: ['events:publish'] },
    { remote_tenant: 'private', customer_id: 1, scopes: [] },
  ]);
  db.sql(`INSERT INTO customer_clients (customer_id, server_id, client_name, client_id) VALUES
    (3, 1, 'pc-birch', '7'), (3, 1, 'pc-birch-2', NULL), (3, 1, 'pc-renamed-elsewhere', '99'), (1, 1, 'pc-acme', '8'), (3, 2, 'pc-remote', '7')`);
  const day = 86400_000;
  let nowMs = st0r.now() * 1000;
  const clients = [
    { id: 7, name: 'pc-birch', file_ok: false, image_backups_disabled: true, lastbackup: nowMs - day },
    { id: 9, name: 'pc-birch-2', file_ok: true, image_backups_disabled: true, lastbackup: nowMs - day },
    { id: 11, name: 'pc-renamed-elsewhere', file_ok: false, image_backups_disabled: true, lastbackup: nowMs - day },
    { id: 8, name: 'pc-acme', file_ok: false, image_backups_disabled: true, lastbackup: nowMs - day },
    { id: 12, name: 'pc-paused', disabled: true },
  ];
  const rules = [{ type: 'backup_failure', enabled: true, threshold: null }, { type: 'backup_old', enabled: true, threshold: 7 }];
  const source = { clients: async () => clients, rules: async () => rules };

  // Nothing is sent before an administrator approves event types.
  let r = await st.collect(st0r, source);
  assert.equal(r.queued, 0);
  await assert.rejects(st.setRoutes(st0r, S.c.st0r, 1, { out: ['alert.deleted'] }), /not a negotiated/);
  assert.deepEqual(await st.setRoutes(st0r, S.c.st0r, 1, { out: ['alert.raised', 'alert.resolved', 'alert.updated', 'st0r.backup.health'], in: ['clientst0r.ticket.status'] }),
    { out: ['alert.raised', 'alert.resolved', 'alert.updated', 'st0r.backup.health'], in: ['clientst0r.ticket.status'] });

  r = await st.collect(st0r, source);
  // pc-birch (failed: health + alert), pc-birch-2 (current: health), pc-acme (failed: health + alert, customer 1).
  // pc-renamed-elsewhere is skipped: its recorded client id (99) is not the client now using that name.
  assert.deepEqual({ assets: r.assets, queued: r.queued }, { assets: 3, queued: 5 });
  const envs = (await pool.query("SELECT event_type, envelope FROM connect_outbox WHERE state = 'pending' ORDER BY id"))[0];
  assert.doesNotMatch(envs.map((e) => e.envelope).join('\n'), /pc-birch|pc-acme|Birch|Acme/, 'no names in payloads');
  const birch = JSON.parse(envs.find((e) => e.event_type === 'alert.raised' && e.envelope.includes('st0r:1:7')).envelope);
  assert.equal(birch.tenant, 'st0r-customer-3');
  assert.deepEqual(Object.keys(birch.data).sort(), ['asset_id', 'condition', 'incident_id', 'observed_at', 'revision', 'schema', 'severity']);
  assert.equal(birch.data.condition, 'backup_failed');
  const incidentId = birch.data.incident_id;

  let d = await st.deliver(st0r);
  assert.equal(d.sent, 3, JSON.stringify(d));
  assert.equal(d.dead, 2, 'the hub refuses customer 1, which it never granted');
  const received = (await hub1.ok('info')).connections[S.c.hub].received_events;
  for (const e of envs.filter((x) => x.envelope.includes('st0r-customer-3'))) assert.ok(received.includes(JSON.parse(e.envelope).id));

  // The same state again queues nothing and opens no second incident.
  r = await st.collect(st0r, source);
  assert.equal(r.queued, 0);
  assert.equal(await count("SELECT COUNT(*) n FROM connect_incident WHERE asset_id = 'st0r:1:7'"), 1);

  // Even a registered and advertised type must be explicitly implemented in the protocol dispatch.
  const unknownType = 'clientst0r.unimplemented';
  let unexpectedCalls = 0;
  st0r.eventHandlers.set(unknownType, async () => { unexpectedCalls++; return 'accepted'; });
  st0r.inboundEvents.push(unknownType);
  try {
    const unknownId = randomUUID();
    const r = await hub1.ok('send_event', { connection_id: S.c.hub, type: unknownType, tenant: 'clientst0r-1', event_id: unknownId });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, 'event_type_not_allowed');
    assert.equal(unexpectedCalls, 0);
    const [[seen]] = await pool.query('SELECT COUNT(*) n FROM connect_inbound_event WHERE connection_id = ? AND event_id = ?', [S.c.st0r, unknownId]);
    assert.equal(Number(seen.n), 0);
  } finally {
    st0r.eventHandlers.delete(unknownType);
    st0r.inboundEvents.splice(st0r.inboundEvents.indexOf(unknownType), 1);
  }

  // Deterministically remove the grant just before the receiving transaction locks the connection.
  // Even a registered handler must not be invoked and no receipt may be written.
  const snapshot = await conn();
  const originalRequire = st0r.requireConnection;
  const originalHandler = st0r.eventHandlers.get('clientst0r.ticket.status');
  let staleCalls = 0;
  const staleId = randomUUID();
  st0r.eventHandlers.set('clientst0r.ticket.status', async () => { staleCalls++; return 'accepted'; });
  st0r.requireConnection = async function (id, q, lock) {
    if (id === snapshot.id && lock) {
      st0r.requireConnection = originalRequire;
      await life.setGrants(st0r, snapshot, 1, []);
    }
    return originalRequire.call(this, id, q, lock);
  };
  try {
    const r = await hub1.ok('send_event', { connection_id: S.c.hub, type: 'clientst0r.ticket.status', tenant: 'clientst0r-1', event_id: staleId, data: {} });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, 'tenant_not_granted');
    assert.equal(staleCalls, 0);
    assert.equal(await count('SELECT COUNT(*) n FROM connect_inbound_event WHERE connection_id = ? AND event_id = ?', [snapshot.id, staleId]), 0);
  } finally {
    st0r.requireConnection = originalRequire;
    st0r.eventHandlers.set('clientst0r.ticket.status', originalHandler);
    await life.setGrants(st0r, await conn(), 1, [
      { remote_tenant: 'clientst0r-1', customer_id: 3, scopes: ['events:publish'] },
      { remote_tenant: 'private', customer_id: 1, scopes: [] },
    ]);
  }

  // The hub's ticket closes; the backup is still failing, and stays failing.
  const ticket = (rev, state, id = incidentId) => hub1.ok('send_event', { connection_id: S.c.hub, type: 'clientst0r.ticket.status', tenant: 'clientst0r-1',
    data: { schema: 'msp.ticket/1', revision: rev, observed_at: st0r.now(), incident_id: id, ticket_id: 'T-100', state } });
  assert.equal((await ticket(1, 'closed')).status, 200);
  let [[inc]] = await pool.query('SELECT state, ticket_id, ticket_state FROM connect_incident WHERE incident_id = ?', [incidentId]);
  assert.deepEqual(inc, { state: 'open', ticket_id: 'T-100', ticket_state: 'closed' });
  assert.equal(db.sql("SELECT health_state FROM connect_asset WHERE asset_id = 'st0r:1:7'").trim(), 'failed');
  assert.equal((await ticket(1, 'open')).status, 200, 'an older or equal revision is a no-op');
  [[inc]] = await pool.query('SELECT ticket_state FROM connect_incident WHERE incident_id = ?', [incidentId]);
  assert.equal(inc.ticket_state, 'closed');
  assert.equal((await ticket(2, 'open', 'st0r:1:999:backup_failed:1')).status, 400, 'an incident St0r never raised');
  assert.equal(await count("SELECT COUNT(*) n FROM connect_incident WHERE incident_id = 'st0r:1:999:backup_failed:1'"), 0);
  await st.setRoutes(st0r, S.c.st0r, 1, { out: ['alert.raised', 'alert.resolved', 'alert.updated', 'st0r.backup.health'] });
  assert.equal((await ticket(3, 'resolved')).status, 403, 'ticket status not approved any more');
  await st.setRoutes(st0r, S.c.st0r, 1, { out: ['alert.raised', 'alert.resolved', 'alert.updated', 'st0r.backup.health'], in: ['clientst0r.ticket.status'] });

  // The backup recovers: health goes current (revision 2) and the incident is resolved by St0r's own check.
  clients[0].file_ok = true;
  r = await st.collect(st0r, source);
  assert.equal(r.queued, 2);
  [[inc]] = await pool.query('SELECT state, revision FROM connect_incident WHERE incident_id = ?', [incidentId]);
  assert.deepEqual(inc, { state: 'resolved', revision: 2 });
  // Restart recovery: a new process delivers what the old one queued.
  st0r = await mk();
  d = await st.deliver(st0r);
  assert.equal(d.sent, 2);

  // Dead letters: Retry Failed requeues them (still refused here, so they come back dead).
  assert.deepEqual(await st.retryDead(st0r, S.c.st0r, 1), { requeued: 2 });
  d = await st.deliver(st0r);
  assert.equal(d.dead, 2);
  const summary = await st.statusSummary(st0r, S.c.st0r);
  assert.equal(summary.outbox.dead, 2);
  assert.equal(summary.outbox.sent, 5);
  assert.match(summary.failed[0].last_error, /refused by the peer: HTTP 403/);

  // The daily reconciliation re-sends current state with the same revisions (the hub sees them as unchanged).
  r = await st.collect(st0r, source, { reconcile: true });
  assert.ok(r.queued >= 2);
  const reconHealth = (await pool.query("SELECT envelope FROM connect_outbox WHERE state = 'pending' AND event_type = 'st0r.backup.health' AND subject = 'st0r:1:7'"))[0];
  assert.equal(JSON.parse(reconHealth[0].envelope).data.revision, 2);

  // Kill switch: nothing is sent. Then an unreachable hub: the event is retried later with backoff.
  await life.setKillSwitch(st0r, true, 1);
  assert.deepEqual(await st.deliver(st0r), { sent: 0, retried: 0, dead: 0, held: 0 });
  assert.equal((await st.collect(st0r, source)).queued, 0);
  await life.setKillSwitch(st0r, false, 1);
  await life.resume(st0r, await conn(), 1);
  await hub1.stop();
  d = await st.deliver(st0r);
  assert.equal(d.retried, 1, JSON.stringify(d));
  assert.ok(d.held >= 1, 'later events on that connection wait behind the failed one');
  const [[retry]] = await pool.query("SELECT attempts, next_attempt_at, last_error FROM connect_outbox WHERE state = 'pending' ORDER BY id LIMIT 1");
  assert.equal(retry.attempts, 1);
  assert.ok(Number(retry.next_attempt_at) >= st0r.now() + 14 && Number(retry.next_attempt_at) <= st0r.now() + 46);
  assert.equal(st.backoff(1, () => 0.5), 30);
  assert.equal(st.backoff(30, () => 0.5), 3600);
  // No access was granted and no customer, client mapping or policy changed.
  assert.equal(await count('SELECT COUNT(*) n FROM customer_users'), 0);
});

test('wrong codes: each one counts against every open invitation; five burn them', { skip }, async () => {
  const life = await import('../dist/connect/lifecycle.js');
  await life.createInvitation(st0r, 1, 'Never used');
  let last;
  for (let i = 0; i < 5; i++) {
    last = await hub2.ok('start_pairing', { base: st0r.base, code: 'AAAAA-AAAAA', scopes: ['connection:read'] }).catch((e) => e.message);
  }
  assert.match(String(last), /pairing_locked/);
  assert.equal(Number((await pool.query('SELECT COUNT(*) n FROM connect_invitation WHERE used = 0 AND burned = 0'))[0][0].n), 0);
});

test('replay store: two concurrent uses of one id, exactly one wins', { skip }, async () => {
  const { RecordingReplay } = await import('../dist/connect/stores.js');
  const { queryOn } = await import('../dist/connect/db.js');
  const attempt = async () => { const r = new RecordingReplay(); r.add('dpop', 'same-jti', Math.floor(Date.now() / 1000) + 60); await r.commit(queryOn(pool)); };
  const results = await Promise.allSettled([attempt(), attempt(), attempt()]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.ok(results.filter((r) => r.status === 'rejected').every((r) => /replayed/.test(r.reason.message)));
});
