// npm run build && node --test tests/https-cors-defaults.test.mjs
// SEC-8: HTTPS and locked CORS by default.
//  - install.sh serves a new install over HTTPS with a self-signed certificate (HTTP only redirects),
//    unless --domain (Let's Encrypt, falling back to self-signed) or --no-https (behind a TLS proxy).
//  - The API's CORS lock is on unless CORS_LOCK=false.
// The generated nginx site is checked with `nginx -t` when nginx is installed (CI installs it).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { corsOriginAllowed } from '../dist/utils/cors.js';

const repo = join(import.meta.dirname, '..', '..');
const installSh = join(repo, 'install.sh');
const template = join(repo, 'setup/nginx-site.conf');
const work = mkdtempSync(join(tmpdir(), 'stor-https-'));
after(() => rmSync(work, { recursive: true, force: true }));

function lib(script, env = {}) {
  return spawnSync('bash', ['-c', `ST0R_INSTALLER_LIB=1; source "$INSTALL_SH"; ${script}`],
    { env: { ...process.env, INSTALL_SH: installSh, ...env }, encoding: 'utf-8' });
}

test('CORS is locked unless explicitly turned off', () => {
  const env = { URBACKUP_SERVER_FQDN: 'backup.example.com' };
  assert.equal(corsOriginAllowed('https://evil.example', env), false);
  assert.equal(corsOriginAllowed('https://backup.example.com', env), true);
  assert.equal(corsOriginAllowed('http://backup.example.com', env), false);
  assert.equal(corsOriginAllowed('http://localhost:5173', {}), true);
  assert.equal(corsOriginAllowed(undefined, {}), true); // curl, the agent, same-origin GETs
  assert.equal(corsOriginAllowed('https://evil.example', { CORS_LOCK: 'true' }), false);
  assert.equal(corsOriginAllowed('https://evil.example', { CORS_LOCK: 'false' }), true);
  const extra = { CORS_ALLOWED_ORIGINS: 'https://rem0te.example.com/, https://portal.example.org' };
  assert.equal(corsOriginAllowed('https://rem0te.example.com', extra), true);
  assert.equal(corsOriginAllowed('https://portal.example.org', extra), true);
  assert.equal(corsOriginAllowed('https://portal.example.org.evil', extra), false);
});

test('the server, Settings and the installer agree on the default', () => {
  const server = readFileSync(join(repo, 'backend/src/server.ts'), 'utf-8');
  assert.match(server, /corsOriginAllowed\(origin, process\.env\)/);
  const settings = readFileSync(join(repo, 'backend/src/controllers/settings.ts'), 'utf-8');
  assert.match(settings, /corsLock: env\.CORS_LOCK !== 'false'/);
  assert.doesNotMatch(readFileSync(installSh, 'utf-8'), /CORS_LOCK=false/);
});

test('installer options: --no-https needs a trusted proxy and excludes --domain', () => {
  // SEC-11: --no-https (now --behind-proxy) no longer means "plain HTTP for everyone".
  assert.equal(lib('parse_args --no-https --trusted-proxy 10.0.0.5 && echo "$ST0R_NO_HTTPS"').stdout.trim(), 'true');
  assert.equal(lib('parse_args && echo "$ST0R_NO_HTTPS"').stdout.trim(), 'false');
  assert.notEqual(lib('parse_args --no-https').status, 0);
  const both = lib('parse_args --no-https --trusted-proxy 10.0.0.5 --domain backup.example.com');
  assert.notEqual(both.status, 0);
  assert.match(both.stdout, /cannot be used together/);
});

test('a new install uses the HTTPS site unless another transport is chosen', () => {
  const src = readFileSync(installSh, 'utf-8');
  assert.match(src, /configure_transport "\$\(transport_choice\)" "\$SRC_DIR\/setup\/nginx-site\.conf" \/etc\/nginx\/sites-available\/urbackup-gui/);
  assert.equal(lib('parse_args && transport_choice').stdout.trim(), 'default');
  assert.match(src, /\*\)\n\s+make_self_signed_cert "\$SELF_SIGNED_DIR" \|\| return 1\n\s+https_site /);
  // A failed Certbot run falls back to the self-signed certificate instead of staying on HTTP.
  assert.match(src, /HTTPS_RESULT=self-signed/);
});

const ssl = join(work, 'ssl');
test('the self-signed certificate names this host and keeps its key private', () => {
  const r = lib(`make_self_signed_cert "${ssl}"`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(statSync(join(ssl, 'st0r.key')).mode & 0o777, 0o600);
  const text = execFileSync('openssl', ['x509', '-in', join(ssl, 'st0r.crt'), '-noout', '-text'], { encoding: 'utf-8' });
  assert.match(text, /DNS:localhost/);
  assert.match(text, /IP Address:127\.0\.0\.1/);
  assert.match(text, /Not After : .*20(3[5-9]|4)/); // ten years
  // Re-running keeps the existing certificate (its fingerprint may already be trusted).
  const before = readFileSync(join(ssl, 'st0r.crt'), 'utf-8');
  lib(`make_self_signed_cert "${ssl}"`);
  assert.equal(readFileSync(join(ssl, 'st0r.crt'), 'utf-8'), before);
});

test('the HTTPS site: port 80 only redirects, port 443 serves everything the template does', () => {
  const r = lib(`https_site "${template}" "${ssl}/st0r.crt" "${ssl}/st0r.key"`);
  assert.equal(r.status, 0, r.stderr);
  const site = r.stdout;
  writeFileSync(join(work, 'site.conf'), site);
  const blocks = site.split(/\n(?=server \{)/).filter((b) => b.startsWith('server {'));
  assert.equal(blocks.length, 2);
  const [http, https] = blocks;
  assert.match(http, /listen 80 default_server;/);
  assert.match(http, /return 301 https:\/\/\$host\$request_uri;/);
  assert.doesNotMatch(http, /location|proxy_pass|root /);
  assert.doesNotMatch(https, /listen (\[::\]:)?80\b/);
  assert.match(https, /listen 443 ssl default_server;/);
  assert.match(https, /listen \[::\]:443 ssl default_server;/);
  assert.match(https, new RegExp(`ssl_certificate ${ssl}/st0r\\.crt;`));
  assert.match(https, /ssl_protocols TLSv1\.2 TLSv1\.3;/);
  assert.doesNotMatch(site, /Strict-Transport-Security/); // would make a self-signed certificate impassable
  const locations = (t) => [...t.matchAll(/^\s*location [^{]+\{/gm)].map((m) => m[0].trim());
  assert.deepEqual(locations(https), locations(readFileSync(template, 'utf-8')));
});

test('a host name longer than a certificate CN allows (64) still gets a certificate', () => {
  // Cloud hosts (GitHub's runners among them) can have FQDNs over 64 characters; openssl refuses
  // such a CN, which made the installer abort there.
  const bin = join(work, 'bin');
  mkdirSync(bin, { recursive: true });
  const fqdn = `${'node-'.repeat(12)}build.internal.cloudapp.example.net`;
  writeFileSync(join(bin, 'hostname'), `#!/bin/sh
case "$1" in -s) echo ${'node-'.repeat(12)}build ;; -f) echo ${fqdn} ;; -I) echo 192.0.2.7 ;; *) echo ${fqdn} ;; esac
`, { mode: 0o755 });
  const dir = join(work, 'ssl-long');
  const r = lib(`make_self_signed_cert "${dir}"`, { PATH: `${bin}:${process.env.PATH}` });
  assert.equal(r.status, 0, r.stderr);
  const text = execFileSync('openssl', ['x509', '-in', join(dir, 'st0r.crt'), '-noout', '-text'], { encoding: 'utf-8' });
  assert.ok(text.includes(`DNS:${fqdn}`), 'the full name is in the subjectAltName');
  assert.match(text, /IP Address:192\.0\.2\.7/);
});

const nginx = [process.env.NGINX_BIN, '/usr/sbin/nginx', '/usr/bin/nginx'].filter(Boolean).find(existsSync);
if (!nginx && process.env.ST0R_REQUIRE_NGINX === '1') throw new Error('ST0R_REQUIRE_NGINX=1 but nginx is not installed');
test('nginx accepts the generated HTTPS site', { skip: nginx ? false : 'nginx not installed' }, () => {
  const p = join(work, 'nginx');
  mkdirSync(join(p, 'logs'), { recursive: true });
  // nginx -t also binds the listen ports; move them above 1024 so the check runs unprivileged.
  const [http, https] = [20000 + Math.floor(Math.random() * 20000), 40000 + Math.floor(Math.random() * 20000)];
  writeFileSync(join(p, 'site.conf'), readFileSync(join(work, 'site.conf'), 'utf-8')
    .replace(/listen (\[::\]:)?80 /g, `listen $1${http} `).replace(/listen (\[::\]:)?443 /g, `listen $1${https} `));
  writeFileSync(join(p, 'nginx.conf'), `pid ${p}/nginx.pid;
error_log ${p}/logs/error.log;
events {}
http {
  access_log off;
  client_body_temp_path ${p}/body; proxy_temp_path ${p}/proxy; fastcgi_temp_path ${p}/fastcgi;
  uwsgi_temp_path ${p}/uwsgi; scgi_temp_path ${p}/scgi;
  include ${join(p, 'site.conf')};
}
`);
  const r = spawnSync(nginx, ['-t', '-p', p, '-c', join(p, 'nginx.conf'), '-e', join(p, 'logs/error.log')], { encoding: 'utf-8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /syntax is ok/);
});
