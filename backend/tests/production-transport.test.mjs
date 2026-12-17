// npm run build && node --experimental-test-module-mocks tests/production-transport.test.mjs
// SEC-11: production transport security. HTTPS is required, plain HTTP never comes back by
// itself, forwarded headers are believed only from trusted proxies, the backend refuses direct
// connections, certificates are validated (installer) and monitored (backend), and agents reach
// St0r only over verified or key-pinned TLS. Uses openssl, curl and (when installed) nginx.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, statSync, existsSync, appendFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer as createHttpsServer } from 'node:https';
import { request as httpRequest } from 'node:http';
import { X509Certificate } from 'node:crypto';
import express from 'express';

process.env.JWT_SECRET = 'a'.repeat(64);
mock.module('../dist/utils/logger.js', { namedExports: { logger: { info() {}, warn() {}, error() {}, debug() {} } } });
const dbRows = [];
mock.module('../dist/config/database.js', { namedExports: { query: async () => dbRows, pool: {} } });
mock.module('../dist/utils/localAddress.js', { namedExports: { storAddressFor: async () => null } });

const transport = await import('../dist/utils/transport.js');
const { transportConfig, trustProxyValue, transportGuard, migrateLegacyTransportEnv, probeTls } = transport;
const monitor = await import('../dist/services/certificateMonitor.js');
const { inspectCertificate, assessCertificate, buildTransportReport, publicKeyPin } = monitor;
const { cookieSecure } = await import('../dist/utils/auth.js');
const servers = await import('../dist/controllers/servers.js');

const repo = join(import.meta.dirname, '..', '..');
const installSh = join(repo, 'install.sh');
const template = join(repo, 'setup/nginx-site.conf');
const work = mkdtempSync(join(tmpdir(), 'stor-transport-'));
after(() => rmSync(work, { recursive: true, force: true }));

function lib(script, env = {}) {
  return spawnSync('bash', ['-c', `ST0R_INSTALLER_LIB=1; source "$INSTALL_SH"; ${script}`],
    { env: { ...process.env, INSTALL_SH: installSh, ...env }, encoding: 'utf-8' });
}
const ossl = (...args) => execFileSync('openssl', args, { cwd: work, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

// ── Certificates: an internal CA and leaf certificates with chosen validity ────────────────────
const pki = join(work, 'pki');
mkdirSync(join(pki, 'newcerts'), { recursive: true });
writeFileSync(join(pki, 'index.txt'), '');
writeFileSync(join(pki, 'index.txt.attr'), 'unique_subject = no\n');
writeFileSync(join(pki, 'serial'), '1000\n');
writeFileSync(join(pki, 'ca.cnf'), `[ ca ]
default_ca = CA_default
[ CA_default ]
dir = ${pki}
database = ${pki}/index.txt
new_certs_dir = ${pki}/newcerts
serial = ${pki}/serial
default_md = sha256
policy = policy_any
copy_extensions = copy
unique_subject = no
[ policy_any ]
commonName = supplied
`);
ossl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-subj', '/CN=St0r Test Internal CA',
  '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
  '-keyout', join(pki, 'ca.key'), '-out', join(pki, 'ca.crt'));

const stamp = (d) => d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z';
const DAY = 86_400_000;
/** Issue a leaf for `names` (DNS names / IPs), valid start..end, signed by the CA or by itself. */
function issue(label, { names = ['backup.internal.test'], start = new Date(Date.now() - DAY), end = new Date(Date.now() + 365 * DAY), self = false } = {}) {
  const key = join(pki, `${label}.key`), csr = join(pki, `${label}.csr`), crt = join(pki, `${label}.crt`);
  const san = names.map((n) => (/^[\d.]+$/.test(n) ? `IP:${n}` : `DNS:${n}`)).join(',');
  ossl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${names[0]}`, '-addext', `subjectAltName=${san}`,
    '-keyout', key, '-out', csr);
  const signer = self ? ['-selfsign', '-keyfile', key] : ['-cert', join(pki, 'ca.crt'), '-keyfile', join(pki, 'ca.key')];
  ossl('ca', '-batch', '-notext', '-config', join(pki, 'ca.cnf'), ...signer, '-in', csr, '-out', crt,
    '-startdate', stamp(start), '-enddate', stamp(end));
  return { key, crt };
}
const good = issue('good');
const expired = issue('expired', { start: new Date(Date.now() - 400 * DAY), end: new Date(Date.now() - 30 * DAY) });
const future = issue('future', { start: new Date(Date.now() + 10 * DAY), end: new Date(Date.now() + 400 * DAY) });
const soon = issue('soon', { end: new Date(Date.now() + 5 * DAY + 3_600_000) });
const selfSigned = issue('self', { self: true, names: ['localhost', '127.0.0.1'] });
const other = issue('other', { names: ['other.internal.test'] });

async function tlsServer(t, { crt, key }) {
  const server = createHttpsServer({ cert: readFileSync(crt), key: readFileSync(key) }, (req, res) => res.end('ok'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((r) => { server.close(r); server.closeAllConnections(); }));
  return server.address().port;
}

// ── Configuration ──────────────────────────────────────────────────────────────────────────────
const prod = (extra = {}) => ({ NODE_ENV: 'production', ...extra });

test('production installation without a domain: HTTPS required, loopback bind, no plain HTTP', () => {
  const cfg = transportConfig(prod({ ST0R_TRANSPORT: 'https' }));
  assert.deepEqual(cfg.errors, []);
  assert.equal(cfg.mode, 'https');
  assert.equal(cfg.insecureHttpAllowed, false);
  assert.equal(cfg.bindHost, '127.0.0.1');
  assert.equal(cfg.publicUrl, null);
  // No settings at all (not even NODE_ENV) is still the secure default, not plain HTTP.
  assert.equal(transportConfig({}).insecureHttpAllowed, false);
  // The installer's default for a host without a domain is the self-signed HTTPS site.
  const r = lib('parse_args && transport_choice && transport_env_lines default ""');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^default\nST0R_TRANSPORT=https\nBIND_HOST=127\.0\.0\.1\n$/);
  assert.doesNotMatch(r.stdout, /INSECURE|DEV_HTTP/);
  const out = join(work, 'default-site.conf');
  const w = lib(`SELF_SIGNED_DIR="${join(work, 'ssl-default')}"; write_transport_site default "${template}" "${out}"`);
  assert.equal(w.status, 0, w.stdout + w.stderr);
  const site = readFileSync(out, 'utf-8');
  assert.match(site, /listen 443 ssl default_server;/);
  assert.match(site, /listen 80 default_server;\n\s+listen \[::\]:80 default_server;\n\s+server_name _;\n\s+return 301 https/);
});

test('invalid or unsafe configurations refuse to start, each with a remediation', () => {
  const codes = (env) => transportConfig(env).errors.map((e) => e.code);
  assert.deepEqual(codes(prod({ ST0R_TRANSPORT: 'proxy' })), ['PROXY_WITHOUT_TRUSTED_PROXIES']);
  assert.deepEqual(codes(prod({ ST0R_TRANSPORT: 'proxy', ST0R_TRUSTED_PROXIES: '10.0.0.0/33' })), ['INVALID_TRUSTED_PROXY']);
  assert.deepEqual(codes(prod({ ST0R_TRANSPORT: 'proxy', ST0R_TRUSTED_PROXIES: 'proxy.example.com' })), ['INVALID_TRUSTED_PROXY']);
  assert.deepEqual(codes(prod({ ST0R_TRANSPORT: 'plain' })), ['UNKNOWN_TRANSPORT']);
  assert.deepEqual(codes(prod({ BIND_HOST: '0.0.0.0' })), ['BACKEND_EXPOSED']);
  assert.deepEqual(codes(prod({ ST0R_PUBLIC_URL: 'http://backup.example.com' })), ['PUBLIC_URL_NOT_HTTPS']);
  assert.deepEqual(codes(prod({ NODE_TLS_REJECT_UNAUTHORIZED: '0' })), ['TLS_VERIFICATION_DISABLED']);
  for (const e of transportConfig(prod({ ST0R_TRANSPORT: 'proxy' })).errors) assert.ok(e.remediation, e.code);
  // The server refuses to start on these instead of carrying on.
  const server = readFileSync(join(repo, 'backend/src/server.ts'), 'utf-8');
  assert.match(server, /if \(transport\.errors\.length\) \{[\s\S]*?process\.exit\(1\);/);
  assert.match(server, /app\.listen\(Number\(PORT\), transport\.bindHost/);
});

test('explicit local development mode: plain HTTP only on loopback, never in production', () => {
  const dev = transportConfig({ NODE_ENV: 'development', ST0R_DEV_HTTP: 'true' });
  assert.equal(dev.mode, 'development');
  assert.equal(dev.insecureHttpAllowed, true);
  assert.equal(dev.bindHost, '127.0.0.1');
  assert.deepEqual(transportConfig({ ST0R_DEV_HTTP: 'true', BIND_HOST: '0.0.0.0' }).errors.map((e) => e.code), ['DEV_HTTP_EXPOSED']);
  assert.deepEqual(transportConfig(prod({ ST0R_DEV_HTTP: 'true' })).errors.map((e) => e.code), ['DEV_HTTP_IN_PRODUCTION']);
  // Development is never implied: NODE_ENV=development alone still requires HTTPS.
  assert.equal(transportConfig({ NODE_ENV: 'development' }).insecureHttpAllowed, false);
  assert.match(readFileSync(join(repo, 'backend/package.json'), 'utf-8'), /"dev": "ST0R_DEV_HTTP=true tsx watch/);
  // The installer's development site listens on loopback only and passes nginx -t (below).
  const site = lib(`dev_site "${template}"`).stdout;
  assert.match(site, /listen 127\.0\.0\.1:80 default_server;/);
  assert.match(site, /listen \[::1\]:80 default_server;/);
  assert.doesNotMatch(site, /listen (\[::\]:)?80 /);
  writeFileSync(join(work, 'dev-site.conf'), site);
});

test('session cookies are always Secure in production; COOKIE_SECURE=false is ignored there', () => {
  const saved = { ...process.env };
  try {
    process.env.NODE_ENV = 'production';
    for (const k of ['ST0R_DEV_HTTP', 'ST0R_ALLOW_INSECURE_HTTP']) delete process.env[k];
    process.env.COOKIE_SECURE = 'false';
    assert.equal(cookieSecure({ secure: false }), true);
    assert.ok(transportConfig(process.env).warnings.some((w) => w.code === 'COOKIE_SECURE_IGNORED'));
    process.env.COOKIE_SECURE = 'auto';
    assert.equal(cookieSecure({ secure: false }), true);
    // Development keeps auto/true/false.
    process.env.NODE_ENV = 'development'; process.env.ST0R_DEV_HTTP = 'true';
    assert.equal(cookieSecure({ secure: false }), false);
    assert.equal(cookieSecure({ secure: true }), true);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

// ── Proxies and direct access ──────────────────────────────────────────────────────────────────
async function app(t, cfg) {
  const a = express();
  a.set('trust proxy', trustProxyValue(cfg));
  a.use(transportGuard(cfg));
  a.get('/health', (req, res) => res.json({ ok: true }));
  a.get('/api/whoami', (req, res) => res.json({ ip: req.ip, secure: req.secure, protocol: req.protocol }));
  const server = a.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((r) => { server.close(r); server.closeAllConnections(); }));
  const get = (path, headers = {}) => new Promise((resolve, reject) => {
    httpRequest({ host: '127.0.0.1', port: server.address().port, path, headers }, (res) => {
      let body = ''; res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: res.headers['content-type']?.includes('json') ? JSON.parse(body) : body }));
    }).on('error', reject).end();
  });
  return { a, get };
}

test('trusted reverse proxy: its X-Forwarded-Proto and client address are believed', async (t) => {
  const cfg = transportConfig(prod({ ST0R_TRANSPORT: 'proxy', ST0R_TRUSTED_PROXIES: '10.0.0.5, 192.0.2.0/28' }));
  assert.deepEqual(cfg.errors, []);
  const { a, get } = await app(t, cfg);
  const trust = a.get('trust proxy fn');
  assert.equal(trust('127.0.0.1', 0), true);
  assert.equal(trust('10.0.0.5', 1), true);
  assert.equal(trust('192.0.2.14', 1), true);
  assert.equal(trust('192.0.2.17', 1), false);
  // nginx (loopback) → trusted proxy 10.0.0.5 → client 198.51.100.7, over HTTPS at the proxy.
  const r = await get('/api/whoami', { 'X-Forwarded-For': '198.51.100.7, 10.0.0.5', 'X-Forwarded-Proto': 'https' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ip: '198.51.100.7', secure: true, protocol: 'https' });
});

test('incorrect proxy configuration: spoofed headers from untrusted hops are not believed', async (t) => {
  const cfg = transportConfig(prod({ ST0R_TRANSPORT: 'proxy', ST0R_TRUSTED_PROXIES: '10.0.0.5' }));
  const { get } = await app(t, cfg);
  // A client claims an address; the hop in front of nginx is not a trusted proxy, so it is the client.
  const r = await get('/api/whoami', { 'X-Forwarded-For': '1.2.3.4, 203.0.113.9', 'X-Forwarded-Proto': 'https' });
  assert.equal(r.body.ip, '203.0.113.9');
  // Plain HTTP at the proxy is refused with a remediation, never served.
  const plain = await get('/api/whoami', { 'X-Forwarded-For': '198.51.100.7, 10.0.0.5', 'X-Forwarded-Proto': 'http' });
  assert.equal(plain.status, 403);
  assert.equal(plain.body.code, 'HTTPS_REQUIRED');
  assert.match(plain.body.remediation, /ST0R_TRUSTED_PROXIES/);
  // Health checks over loopback keep working.
  assert.equal((await get('/health')).status, 200);
});

test('direct connections to the backend from anywhere but nginx and trusted proxies are refused', () => {
  const cfg = transportConfig(prod({ ST0R_TRANSPORT: 'proxy', ST0R_TRUSTED_PROXIES: '10.0.0.5', BIND_HOST: '0.0.0.0' }));
  assert.deepEqual(cfg.errors, []); // a public bind is allowed only because proxies limit who may connect
  const guard = transportGuard(cfg);
  const run = (remoteAddress, extra = {}) => {
    const out = { status: 200, next: false };
    const res = { status(c) { out.status = c; return this; }, type() { return this; }, send(b) { out.body = b; }, json(b) { out.body = b; } };
    guard({ socket: { remoteAddress }, path: '/api/x', secure: true, ...extra }, res, () => { out.next = true; });
    return out;
  };
  assert.equal(run('203.0.113.9').status, 403);
  assert.match(run('203.0.113.9').body, /Direct access/);
  assert.equal(run('::ffff:10.0.0.5').next, true);
  assert.equal(run('127.0.0.1').next, true);
  assert.equal(run('203.0.113.9', { path: '/health' }).status, 403);
});

// ── Legacy installations (controlled upgrade) ──────────────────────────────────────────────────
test('upgrade: an existing plain-HTTP install is recorded as legacy, keeps working and warns', async () => {
  const envFile = join(work, 'legacy.env');
  writeFileSync(envFile, 'NODE_ENV=production\nPORT=3000\nCOOKIE_SECURE=auto');
  chmodSync(envFile, 0o640);
  const env = { NODE_ENV: 'production', PORT: '3000' };
  const fs = { readFileSync, appendFileSync };
  assert.equal(await migrateLegacyTransportEnv(env, envFile, async () => false, fs), 'legacy');
  assert.match(readFileSync(envFile, 'utf-8'), /COOKIE_SECURE=auto\n\n# Added by St0r[^\n]*\n(#[^\n]*\n)*ST0R_TRANSPORT=https\nST0R_ALLOW_INSECURE_HTTP=legacy\n$/);
  assert.equal(statSync(envFile).mode & 0o777, 0o640);
  const cfg = transportConfig(env);
  assert.equal(cfg.insecureHttpAllowed, true);
  assert.equal(cfg.bindHost, '::'); // the old listen-everywhere behaviour, until migrated
  assert.equal(cfg.warnings[0].code, 'LEGACY_PLAIN_HTTP');
  assert.match(cfg.warnings[0].remediation, /install\.sh --self-signed/);
  // Recorded once: the next start finds the setting and does nothing.
  assert.equal(await migrateLegacyTransportEnv(env, envFile, async () => false, fs), 'none');
  // An install whose nginx already serves HTTPS is recorded as such and gets no allowance.
  const env2 = { NODE_ENV: 'production' };
  const f2 = join(work, 'https.env'); writeFileSync(f2, 'NODE_ENV=production\n');
  assert.equal(await migrateLegacyTransportEnv(env2, f2, async () => true, fs), 'https');
  assert.equal(transportConfig(env2).insecureHttpAllowed, false);
  // Development and new installs (which write ST0R_TRANSPORT) are never touched.
  assert.equal(await migrateLegacyTransportEnv({ NODE_ENV: 'development' }, f2, async () => false, fs), 'none');
  assert.equal(await migrateLegacyTransportEnv({ NODE_ENV: 'production', ST0R_TRANSPORT: 'https' }, f2, async () => false, fs), 'none');
});

test('migrating a legacy install with the installer removes the allowance and keeps everything else', () => {
  const envFile = join(work, 'migrate.env');
  writeFileSync(envFile, 'NODE_ENV=production\nDB_PASSWORD=x=y\nCOOKIE_SECURE=false\nST0R_TRANSPORT=https\nST0R_ALLOW_INSECURE_HTTP=legacy\n');
  chmodSync(envFile, 0o640);
  let r = lib(`SELF_SIGNED_DIR=/etc/ssl/st0r; parse_args --self-signed && apply_transport_env "${envFile}" "$(transport_choice)"`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(envFile, 'utf-8'), 'NODE_ENV=production\nDB_PASSWORD=x=y\nCOOKIE_SECURE=auto\nST0R_TRANSPORT=https\nBIND_HOST=127.0.0.1\n');
  assert.equal(statSync(envFile).mode & 0o777, 0o640);
  r = lib(`parse_args --behind-proxy --trusted-proxy 10.0.0.5 --public-url https://backup.example.com && apply_transport_env "${envFile}" proxy`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readFileSync(envFile, 'utf-8'), /ST0R_TRANSPORT=proxy\n[\s\S]*ST0R_TRUSTED_PROXIES=10\.0\.0\.5\n[\s\S]*ST0R_PUBLIC_URL=https:\/\/backup\.example\.com\n/);
});

// ── Installer options ──────────────────────────────────────────────────────────────────────────
test('installer: a reverse proxy must be named; plain HTTP is never the result of missing options', () => {
  const fail = (args, pattern) => {
    const r = lib(`parse_args ${args}`);
    assert.notEqual(r.status, 0, args);
    assert.match(r.stdout, pattern, args);
  };
  fail('--behind-proxy', /needs --trusted-proxy/);
  fail('--no-https', /needs --trusted-proxy/);
  fail('--behind-proxy --trusted-proxy 10.0.0.300', /not an IP address or CIDR/);
  fail('--behind-proxy --trusted-proxy 10.0.0.0/40', /not an IP address or CIDR/);
  fail('--trusted-proxy 10.0.0.5', /used with --behind-proxy/);
  fail('--no-https --domain backup.example.com', /cannot be used together/);
  fail('--dev-http --self-signed', /cannot be used together/);
  fail('--cert a.pem', /--cert and --key must be given together/);
  fail('--ca ca.pem', /--ca is used with --cert/);
  fail('--behind-proxy --trusted-proxy 10.0.0.5 --public-url http://backup.example.com', /must be https/);
  const ok = lib('parse_args --behind-proxy --trusted-proxy 10.0.0.5 --trusted-proxy 2001:db8::/64,192.0.2.0/28 && transport_choice && echo "$ST0R_TRUSTED_PROXIES"');
  assert.equal(ok.status, 0, ok.stdout);
  assert.equal(ok.stdout, 'proxy\n10.0.0.5,2001:db8::/64,192.0.2.0/28\n');
  // The installer validates the proxy list the same way the backend does.
  assert.deepEqual(transportConfig(prod({ ST0R_TRANSPORT: 'proxy', ST0R_TRUSTED_PROXIES: '10.0.0.5,2001:db8::/64,192.0.2.0/28' })).errors, []);
  // The certificate is checked before anything is installed.
  assert.match(readFileSync(installSh, 'utf-8'), /parse_args "\$@" \|\| exit 1\nif \[ "\$\(transport_choice\)" = custom \]; then[\s\S]{0,120}validate_tls_cert [^\n]+\|\| exit 1/);
});

const validate = (cert, key, ca = '', name = '') => lib(`validate_tls_cert "${cert}" "${key}" "${ca}" "${name}"`);

test('installer: missing certificates are refused', () => {
  let r = validate(join(work, 'nope.crt'), good.key);
  assert.equal(r.status, 1); assert.match(r.stdout, /does not exist/);
  r = validate(good.crt, join(work, 'nope.key'));
  assert.equal(r.status, 1); assert.match(r.stdout, /key file .* does not exist/);
});

test('installer: invalid certificates are refused (not PEM, wrong key, name mismatch, not yet valid)', () => {
  const junk = join(work, 'junk.pem'); writeFileSync(junk, 'not a certificate\n');
  let r = validate(junk, good.key);
  assert.equal(r.status, 1); assert.match(r.stdout, /not a PEM certificate/);
  r = validate(good.crt, junk);
  assert.equal(r.status, 1); assert.match(r.stdout, /not a PEM private key/);
  r = validate(good.crt, other.key, join(pki, 'ca.crt'));
  assert.equal(r.status, 1); assert.match(r.stdout, /does not belong to the certificate/);
  r = validate(good.crt, good.key, join(pki, 'ca.crt'), 'wrong.internal.test');
  assert.equal(r.status, 1); assert.match(r.stdout, /does not cover 'wrong\.internal\.test'/);
  r = validate(future.crt, future.key, join(pki, 'ca.crt'));
  assert.equal(r.status, 1); assert.match(r.stdout, /not valid yet/);
});

test('installer: expired certificates are refused; ones expiring soon are accepted with a warning', () => {
  let r = validate(expired.crt, expired.key, join(pki, 'ca.crt'));
  assert.equal(r.status, 1); assert.match(r.stdout, /expired on/);
  r = validate(soon.crt, soon.key, join(pki, 'ca.crt'));
  assert.equal(r.status, 0, r.stdout); assert.match(r.stdout, /expires within 30 days/);
});

test('installer: private CA certificates need the CA; explicitly named self-signed ones are accepted', () => {
  let r = validate(good.crt, good.key);
  assert.equal(r.status, 1); assert.match(r.stdout, /which this server does not trust[\s\S]*--ca/);
  r = validate(good.crt, good.key, join(pki, 'ca.crt'), 'backup.internal.test');
  assert.equal(r.status, 0, r.stdout);
  r = validate(good.crt, good.key, other.crt);
  assert.equal(r.status, 1); assert.match(r.stdout, /does not chain to the CA/);
  r = validate(selfSigned.crt, selfSigned.key, '', '127.0.0.1');
  assert.equal(r.status, 0, r.stdout); assert.match(r.stdout, /self-signed/);
  // With --ca the CA is installed for St0r's own outbound connections too.
  const env = lib('parse_args --cert c --key k --ca ca && SELF_SIGNED_DIR=/etc/ssl/st0r transport_env_lines custom ""').stdout;
  assert.match(env, /NODE_EXTRA_CA_CERTS=\/etc\/ssl\/st0r\/ca\.pem/);
  const out = join(work, 'custom-site.conf');
  const w = lib(`SELF_SIGNED_DIR=/etc/ssl/st0r; ST0R_DOMAIN=backup.internal.test; write_transport_site custom "${template}" "${out}"`);
  assert.equal(w.status, 0, w.stdout + w.stderr);
  const site = readFileSync(out, 'utf-8');
  assert.match(site, /ssl_certificate \/etc\/ssl\/st0r\/custom\.crt;/);
  assert.match(site, /server_name backup\.internal\.test;\n[\s\S]*listen 443 ssl/);
});

test('installer: the reverse proxy site admits only the trusted proxies and believes only their headers', () => {
  const site = lib(`proxy_site "${template}" 10.0.0.5 2001:db8::/64`).stdout;
  writeFileSync(join(work, 'proxy-site.conf'), site);
  assert.match(site, /map \$http_x_forwarded_proto \$st0r_forwarded_proto \{\n\s+default http;\n\s+https\s+https;\n\}/);
  assert.match(site, /server_name _;\n\n\s+# Only the trusted[^\n]*\n\s+allow 10\.0\.0\.5;\n\s+allow 2001:db8::\/64;\n\s+allow 127\.0\.0\.1;\n\s+allow ::1;\n\s+deny all;/);
  assert.match(site, /proxy_set_header X-Forwarded-Proto \$st0r_forwarded_proto;/);
  assert.doesNotMatch(site, /X-Forwarded-Proto \$scheme/);
  assert.doesNotMatch(site, /real_ip_header/); // the backend resolves the client address from the same trusted list
});

test('installer: --behind-proxy writes one allow line per comma-separated proxy, without glob expansion', () => {
  const out = join(work, 'proxy-transport.conf');
  // A '*' in the list must reach nginx as typed (and fail there), never expand to file names in the cwd.
  const w = lib(`cd "${work}" && ST0R_TRUSTED_PROXIES='10.0.0.5,2001:db8::/64,*' write_transport_site proxy "${template}" "${out}"`);
  assert.equal(w.status, 0, w.stdout + w.stderr);
  assert.match(readFileSync(out, 'utf-8'), /\n\s+allow 10\.0\.0\.5;\n\s+allow 2001:db8::\/64;\n\s+allow \*;\n\s+allow 127\.0\.0\.1;/);
});

const nginx = [process.env.NGINX_BIN, '/usr/sbin/nginx', '/usr/bin/nginx'].filter(Boolean).find(existsSync);
if (!nginx && process.env.ST0R_REQUIRE_NGINX === '1') throw new Error('ST0R_REQUIRE_NGINX=1 but nginx is not installed');
test('nginx accepts the generated proxy and development sites', { skip: nginx ? false : 'nginx not installed' }, () => {
  for (const name of ['proxy-site.conf', 'dev-site.conf']) {
    const p = join(work, `nginx-${name}`);
    mkdirSync(join(p, 'logs'), { recursive: true });
    const port = 20000 + Math.floor(Math.random() * 30000);
    writeFileSync(join(p, 'site.conf'), readFileSync(join(work, name), 'utf-8').replace(/:80 default_server/g, `:${port} default_server`).replace(/listen 80 /g, `listen ${port} `));
    writeFileSync(join(p, 'nginx.conf'), `pid ${p}/nginx.pid;\nerror_log ${p}/logs/error.log;\nevents {}\nhttp {\n  access_log off;\n  client_body_temp_path ${p}/body; proxy_temp_path ${p}/proxy; fastcgi_temp_path ${p}/fastcgi;\n  uwsgi_temp_path ${p}/uwsgi; scgi_temp_path ${p}/scgi;\n  include ${join(p, 'site.conf')};\n}\n`);
    const r = spawnSync(nginx, ['-t', '-p', p, '-c', join(p, 'nginx.conf'), '-e', join(p, 'logs/error.log')], { encoding: 'utf-8' });
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
  }
});

// ── Certificate monitoring ─────────────────────────────────────────────────────────────────────
const caPem = readFileSync(join(pki, 'ca.crt'));
const codes = (issues) => issues.map((i) => `${i.level}:${i.code}`);

test('monitor: a private CA certificate is trusted once St0r is given the CA', async (t) => {
  const port = await tlsServer(t, good);
  const trusted = await inspectCertificate({ host: '127.0.0.1', port, servername: 'backup.internal.test', ca: caPem });
  assert.equal(trusted.trusted, true);
  assert.equal(trusted.hostnameMatches, true);
  assert.ok(trusted.daysLeft >= 360);
  assert.deepEqual(assessCertificate(trusted), []);
  const unknownCa = await inspectCertificate({ host: '127.0.0.1', port, servername: 'backup.internal.test' });
  assert.equal(unknownCa.trusted, false);
  assert.deepEqual(codes(assessCertificate(unknownCa)), ['warning:CERT_UNTRUSTED']);
  assert.match(assessCertificate(unknownCa)[0].remediation, /--ca/);
});

test('monitor: expired, expiring, mismatched and self-signed certificates are reported', async (t) => {
  const exp = await inspectCertificate({ host: '127.0.0.1', port: await tlsServer(t, expired), servername: 'backup.internal.test', ca: caPem });
  assert.deepEqual(codes(assessCertificate(exp)), ['critical:CERT_EXPIRED']);
  const s = await inspectCertificate({ host: '127.0.0.1', port: await tlsServer(t, soon), servername: 'backup.internal.test', ca: caPem });
  assert.deepEqual(codes(assessCertificate(s)), ['critical:CERT_EXPIRING']);
  assert.deepEqual(codes(assessCertificate({ ...s, daysLeft: 20 })), ['warning:CERT_EXPIRING']);
  const mism = await inspectCertificate({ host: '127.0.0.1', port: await tlsServer(t, other), servername: 'backup.internal.test', ca: caPem });
  assert.deepEqual(codes(assessCertificate(mism)), ['warning:CERT_NAME_MISMATCH', 'warning:CERT_UNTRUSTED']);
  const self = await inspectCertificate({ host: '127.0.0.1', port: await tlsServer(t, selfSigned), servername: 'localhost' });
  assert.equal(self.selfSigned, true);
  assert.deepEqual(codes(assessCertificate(self)), ['info:CERT_SELF_SIGNED']);
});

test('monitor: the report checks the certificate nginx serves, and a missing HTTPS site is critical', async (t) => {
  const port = await tlsServer(t, selfSigned);
  const ok = await buildTransportReport(prod({ ST0R_TRANSPORT: 'https', ST0R_TLS_CHECK_PORT: String(port), ST0R_PUBLIC_URL: 'https://localhost' }));
  assert.equal(ok.httpsRequired, true);
  assert.equal(ok.certificate.selfSigned, true);
  assert.deepEqual(codes(ok.issues), ['info:CERT_SELF_SIGNED']);
  assert.equal(await probeTls('127.0.0.1', port), true);
  // Nothing on the HTTPS port (certificate or site missing): critical, with the fix.
  const closed = await buildTransportReport(prod({ ST0R_TRANSPORT: 'https', ST0R_TLS_CHECK_PORT: '1' }));
  assert.deepEqual(codes(closed.issues), ['critical:CERT_UNREACHABLE']);
  assert.match(closed.issues[0].remediation, /install\.sh --self-signed/);
  assert.equal(await probeTls('127.0.0.1', 1), false);
  // Legacy plain-HTTP installs are flagged critical every time.
  const legacy = await buildTransportReport(prod({ ST0R_TRANSPORT: 'https', ST0R_ALLOW_INSECURE_HTTP: 'legacy' }));
  assert.deepEqual(codes(legacy.issues), ['critical:LEGACY_PLAIN_HTTP']);
  assert.equal(legacy.httpsRequired, false);
});

// ── Agents ─────────────────────────────────────────────────────────────────────────────────────
const curl = spawnSync('curl', ['--version']).status === 0;
/** curl without blocking the event loop (the TLS servers it talks to run in this process). */
function curlRun(args) {
  return new Promise((resolve) => {
    const p = spawn('curl', args);
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; }); p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('agent install: no plain-HTTP fallback; the command needs an HTTPS address', () => {
  assert.equal(servers.getStorBaseUrl({}), null);
  assert.equal(servers.getStorBaseUrl({ NODE_ENV: 'production', ST0R_PUBLIC_URL: 'http://backup.example.com' }), null);
  assert.equal(servers.getStorBaseUrl({ URBACKUP_SERVER_FQDN: 'backup.example.com' }), 'https://backup.example.com');
  assert.equal(servers.getStorBaseUrl({ ST0R_PUBLIC_URL: 'https://backup.internal.test:8443/' }), 'https://backup.internal.test:8443');
  assert.doesNotMatch(readFileSync(join(repo, 'backend/src/controllers/servers.ts'), 'utf-8'), /http:\/\/localhost/);
  assert.equal(servers.agentCurlTlsOptions({ trusted: true, publicKeyPin: 'sha256//x', daysLeft: 90 }), '');
  assert.equal(servers.agentCurlTlsOptions(null), '');
});

test('agent connectivity: a self-signed or private-CA St0r is reached with its key pinned', { skip: curl ? false : 'curl not installed' }, async (t) => {
  const port = await tlsServer(t, good);
  const info = await inspectCertificate({ host: '127.0.0.1', port, servername: 'backup.internal.test' });
  assert.equal(info.publicKeyPin, publicKeyPin(new X509Certificate(readFileSync(good.crt)).raw));
  const opts = servers.agentCurlTlsOptions(info);
  assert.equal(opts, `--insecure --pinnedpubkey '${info.publicKeyPin}'`);
  const url = `https://127.0.0.1:${port}/`;
  const pinned = await curlRun(['-fsS', '--insecure', '--pinnedpubkey', info.publicKeyPin, url]);
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.equal(pinned.stdout, 'ok');
  // Any other certificate — a man in the middle — is refused before anything is sent.
  const otherPin = (await inspectCertificate({ host: '127.0.0.1', port: await tlsServer(t, other) })).publicKeyPin;
  const wrong = await curlRun(['-fsS', '--insecure', '--pinnedpubkey', otherPin, url]);
  assert.equal(wrong.status, 90); // CURLE_SSL_PINNEDPUBKEYNOTMATCH
  // Without a pin, curl's normal verification refuses the private CA certificate.
  assert.notEqual((await curlRun(['-fsS', url])).status, 0);
  // With the CA, it is verified normally (an agent host that trusts the internal CA).
  assert.equal((await curlRun(['-fsS', '--cacert', join(pki, 'ca.crt'), '--resolve', `backup.internal.test:${port}:127.0.0.1`, `https://backup.internal.test:${port}/`])).status, 0);
});

test('agent upgrades: the served install script pins St0r on every call back to it', async (t) => {
  const port = await tlsServer(t, selfSigned);
  const saved = { ...process.env };
  t.after(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); });
  Object.assign(process.env, { NODE_ENV: 'production', ST0R_TRANSPORT: 'https', ST0R_PUBLIC_URL: 'https://localhost', ST0R_TLS_CHECK_PORT: String(port) });
  dbRows.splice(0, dbRows.length, { id: 7, host: '192.0.2.10', agent_port: 7420 });
  const out = {};
  const res = { status(c) { out.status = c; return this; }, type() { return this; }, setHeader() {}, set() { return this; }, send(b) { out.body = b; }, json(b) { out.body = b; } };
  await servers.serveInstallScript({ params: { token: 'a'.repeat(64) } }, res);
  assert.equal(out.status ?? 200, 200);
  const script = String(out.body);
  const pin = (await inspectCertificate({ host: '127.0.0.1', port })).publicKeyPin;
  assert.match(script, /STOR_SERVER="https:\/\/localhost"/);
  assert.ok(script.includes(`STOR_CURL_TLS="--insecure --pinnedpubkey ${pin}"`), 'pin baked into the script');
  const storCalls = script.split('\n').filter((l) => l.includes('$STOR_SERVER/'));
  assert.equal(storCalls.length, 2);
  for (const l of storCalls) assert.match(l, /curl -fsSL \$STOR_CURL_TLS /);
  assert.doesNotMatch(script, /http:\/\//);
  // No HTTPS address configured: refused with the fix, never an http:// script.
  delete process.env.ST0R_PUBLIC_URL; delete process.env.URBACKUP_SERVER_FQDN;
  await servers.serveInstallScript({ params: { token: 'a'.repeat(64) } }, res);
  assert.equal(out.status, 503);
  assert.match(out.body, /ST0R_PUBLIC_URL/);
});
