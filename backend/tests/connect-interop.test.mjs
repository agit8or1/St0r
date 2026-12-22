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
  if (process.env.CONNECT_DEBUG) console.error('hub1 stderr:', hub1?.stderr(), '\nhub2 stderr:', hub2?.stderr());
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
  mk = () => new ConnectHost({
    pool, publicUrl: `https://${names.st0r}:${ports.st0r}`, secrets: connectSecrets('ab'.repeat(32)), appVersion: '3.2.162-test',
    allowedPeers: ['clientst0r'], transport: { resolver: net.resolver, _dialer: net.dialer },
  }).init();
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
  assert.equal(d.body.extensions, undefined); // nothing is advertised before it is implemented
  const nf = await handleInbound(st0r, { method: 'GET', path: '/connect/v1/nope', url: st0r.url('/connect/v1/nope'), headers: {}, body: Buffer.alloc(0), source: '127.0.0.1' });
  assert.equal(nf.status, 404);
});

test('hub initiates, St0r responds: SAS match, approvals on both sides, tokens and events both ways', { skip }, async () => {
  const life = await import('../dist/connect/lifecycle.js');
  const { code } = await life.createInvitation(st0r, 1, 'Hub one');
  const started = await hub1.ok('start_pairing', { base: `https://${S.names.st0r}:${net.dial[net.ipOf(S.names.st0r)]}`, code, scopes: ['connection:read', 'events:publish'] });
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
  // A scope the hub did not ask for is refused.
  await assert.rejects(life.approveRequest(st0r, conn, 1, { scopes: ['customers:discover'], grants: [], requestedScopes: [], destination: S.dest(S.names.hub1) }), /invalid_scope/);

  conn = await life.approveRequest(st0r, conn, 1, { scopes: ['connection:read', 'events:publish'], grants: [{ remote_tenant: 'clientst0r-1', customer_id: 1, scopes: ['events:publish'] }], requestedScopes: ['connection:read', 'events:publish'], destination: S.dest(S.names.hub1) });
  assert.equal(conn.state, 'active');
  assert.equal(await hub1.ok('poll', { connection_id: started.connection_id }).then((r) => r.status), 'approved');
  await hub1.ok('accept', { connection_id: started.connection_id, scopes: ['connection:read', 'events:publish'], tenant_grants: [{ remote_tenant: 'st0r-customer-1', local_tenant: 'clientst0r-1', scopes: ['events:publish'] }] });

  // The hub calls St0r with a DPoP-bound token.
  const t = await hub1.ok('call', { connection_id: started.connection_id, url: `${st0r.base}/connect/v1/test` });
  assert.equal(t.status, 200);
  assert.deepEqual(t.body.scopes, ['connection:read', 'events:publish']);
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

test('kill switch: every API call answers 503 and connections are suspended; release resumes nothing', { skip }, async () => {
  const life = await import('../dist/connect/lifecycle.js');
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
  assert.equal((await hub1.ok('call', { connection_id: S.a.hub, url: `${st0r.base}/connect/v1/test` })).status, 200);
});

test('disconnect: the hub is told and revokes its side; St0r keeps customers and audit', { skip }, async () => {
  const life = await import('../dist/connect/lifecycle.js');
  const out = await life.revoke(st0r, await st0r.requireConnection(S.a.st0r), 1, true);
  assert.equal(out.peerNotified, true);
  const info = await hub1.ok('info');
  assert.equal(info.connections[S.a.hub].state, 'revoked');
  assert.equal((await st0r.requireConnection(S.a.st0r)).state, 'revoked');
  assert.equal(Number((await pool.query("SELECT COUNT(*) n FROM connect_key WHERE connection_id = ? AND private_key_enc IS NOT NULL", [S.a.st0r]))[0][0].n), 0);
  assert.equal(Number((await pool.query('SELECT COUNT(*) n FROM customers'))[0][0].n), 3);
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
  await hub1.ok('approve', { request_id: conn.requestId, scopes: ['connection:read', 'events:publish'], requested_scopes: ['connection:read'], tenant_grants: [{ remote_tenant: 'st0r-customer-3', local_tenant: 'clientst0r-1', scopes: ['events:publish'] }] });
  assert.equal(await life.poll(st0r, await st0r.requireConnection(conn.id)), 'approved');
  await life.acceptPairing(st0r, await st0r.requireConnection(conn.id), 1, { scopes: ['connection:read'], grants: [] });
  const live = await st0r.requireConnection(conn.id);
  assert.deepEqual(live.outboundScopes, ['connection:read', 'events:publish']);
  const steps = await life.testConnection(st0r, live, 1);
  assert.ok(steps.every((s) => s.ok), JSON.stringify(steps));
  assert.equal((await hub1.ok('call', { connection_id: hubConnId, url: `${st0r.base}/connect/v1/test` })).status, 200);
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
