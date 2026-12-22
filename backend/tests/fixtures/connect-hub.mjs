// Stand-in ClientSt0r hubs for the Agit8or Connect tests: upstream's own HTTPS harness worker
// (python/agit8or_connect/harness/peer.py, a ReferencePeer with role "clientst0r") from a checkout of
// agit8or1/agit8or-connect at the commit St0r pins. It is an independent implementation (Python SDK) of the
// protocol, so passing against it shows interoperability; it is not ClientSt0r itself.
//
// Everything listens on 127.0.0.1 only. Names under example.test resolve, for both sides, to documentation
// addresses (203.0.113.x) that the dialers map to local ports; certificates come from a throwaway test CA
// (makePki). Synthetic data only.
//
// AGIT8OR_CONNECT_UPSTREAM points at the checkout (AGIT8OR_CONNECT_PYTHON at its Python). Without it (or without
// python3 + cryptography + PyJWT) the tests skip; with ST0R_REQUIRE_CONNECT_HUB=1 (CI) importing this throws instead.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const upstream = process.env.AGIT8OR_CONNECT_UPSTREAM || '';
// The Python with upstream's requirements/ci.txt installed (CI uses a virtual environment).
const python = process.env.AGIT8OR_CONNECT_PYTHON || 'python3';
function missingReason() {
  if (!upstream || !existsSync(join(upstream, 'python/agit8or_connect/harness/peer.py'))) return 'AGIT8OR_CONNECT_UPSTREAM is not an agit8or-connect checkout';
  try { execFileSync(python, ['-c', 'import cryptography, jwt'], { stdio: 'ignore' }); } catch { return 'python3 with cryptography and PyJWT is not installed'; }
  return false;
}
export const hubMissing = missingReason();
if (hubMissing && process.env.ST0R_REQUIRE_CONNECT_HUB === '1') throw new Error(`ST0R_REQUIRE_CONNECT_HUB=1 but ${hubMissing}`);

// -I (isolated) ignores PYTHONPATH and the working directory, so the SDK path is put on sys.path explicitly.
const pyPrefix = () => `import sys; sys.path.insert(0, ${JSON.stringify(join(upstream, 'python'))})\n`;
const py = (code, args = []) => execFileSync(python, ['-I', '-c', pyPrefix() + code, ...args], { encoding: 'utf8' });

/**
 * A throwaway test CA and one leaf certificate per name, made with the same Python cryptography package the hub
 * uses, in a profile that passes strict RFC 5280 verification (openssl verify -x509_strict).
 */
export function makePki(dir, names) {
  mkdirSync(dir, { recursive: true });
  // Test certificates that pass strict X.509 verification (Python 3.13 turns VERIFY_X509_STRICT on by default).
  // Upstream's TestPKI issues a CA without a Subject Key Identifier and leaves without an Authority Key
  // Identifier, which strict verification refuses, so the CA and the leaves are made here, carrying both.
  const caPem = py(`import json, sys, datetime
from cryptography import x509
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
out, names = sys.argv[1], json.loads(sys.argv[2])
now = datetime.datetime.now(datetime.timezone.utc)
name = lambda cn: x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cn)])
ca_key = ec.generate_private_key(ec.SECP256R1())
ca = (x509.CertificateBuilder().subject_name(name('St0r Connect TEST-ONLY CA')).issuer_name(name('St0r Connect TEST-ONLY CA'))
      .public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
      .not_valid_before(now - datetime.timedelta(days=1)).not_valid_after(now + datetime.timedelta(days=3))
      .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
      .add_extension(x509.KeyUsage(digital_signature=True, key_cert_sign=True, crl_sign=True, content_commitment=False,
                                   key_encipherment=False, data_encipherment=False, key_agreement=False,
                                   encipher_only=False, decipher_only=False), critical=True)
      .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
      .sign(ca_key, hashes.SHA256()))
ca_pem = ca.public_bytes(serialization.Encoding.PEM).decode()
open(out + '/ca.pem', 'w').write(ca_pem)
def leaf(n):
    key = ec.generate_private_key(ec.SECP256R1())
    cert = (x509.CertificateBuilder().subject_name(name(n)).issuer_name(ca.subject)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1)).not_valid_after(now + datetime.timedelta(days=2))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(n)]), critical=False)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
            .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
            .sign(ca_key, hashes.SHA256()))
    return cert, key
for n in names:
    cert, key = leaf(n)
    open(out + '/' + n + '.pem', 'wb').write(cert.public_bytes(serialization.Encoding.PEM))
    open(out + '/' + n + '.key', 'wb').write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
print(ca_pem, end='')`,
  [dir, JSON.stringify(names)]);
  const leaves = Object.fromEntries(names.map((n) => [n, { cert: join(dir, `${n}.pem`), key: join(dir, `${n}.key`) }]));
  // The CA comes from the generator's output, not read back from the file it also wrote.
  return { caPem, leaves };
}

/**
 * The shared "network": every participant gets a name, a documentation address and a local port.
 * Returns { resolver, dialer } for St0r's GuardedTransport and writes the resolver file for the harness.
 */
export function makeNetwork(dir, participants) {
  const names = {};
  const dial = {};
  participants.forEach((p, i) => {
    const ip = `203.0.113.${10 + i}`;
    names[p.name] = [ip];
    dial[ip] = p.port;
  });
  const resolverFile = join(dir, 'resolver.json');
  writeFileSync(resolverFile, JSON.stringify(names));
  return {
    names, dial, resolverFile,
    ipOf: (name) => names[name][0],
    resolver: async (host) => names[host] ?? [],
    dialer: (ip) => ({ host: '127.0.0.1', port: dial[ip], expectRemote: '127.0.0.1' }),
  };
}


/** Starts one hub worker. Returns { base, op(name, args), ok(name, args), raw(method, path, headers, body), stop() }. */
export async function startHub(dir, { name, port, cert, key, net, caPem, peers }) {
  mkdirSync(dir, { recursive: true });
  const masterKeyFile = join(dir, 'master-keys.json');
  writeFileSync(masterKeyFile, JSON.stringify({ current: 'mk1', keys: { mk1: randomBytes(32).toString('base64url') } }), { mode: 0o600 });
  const cfg = {
    name: `Test hub ${name}`, base_url: `https://${name}:${port}`, listen_port: port, cert_file: cert, key_file: key,
    database: join(dir, 'connect.db'), state_dir: dir, master_key_file: masterKeyFile, nonce_secret_hex: randomBytes(32).toString('hex'),
    control_token: randomBytes(16).toString('hex'), resolver_file: net.resolverFile, dial_ports: net.dial, extensions: true,
    role: 'clientst0r', catalog: join(upstream, 'catalog'),
  };
  const cfgFile = join(dir, 'config.json');
  writeFileSync(cfgFile, JSON.stringify(cfg));
  // The hub's approved destinations (its administrator's approval of each St0r it may call).
  for (const p of peers) {
    py(`import sys, json
from agit8or_connect.storage import SqliteBackend, SqlDestinationStore
from agit8or_connect.destinations import new_destination
db = SqliteBackend(sys.argv[1]); db.migrate()
SqlDestinationStore(db).put(new_destination(sys.argv[2], sys.argv[3], int(sys.argv[4]), [sys.argv[5] + '/32'], ca_pem=sys.argv[6], approved_by=['test-admin-1', 'test-admin-2']))`,
    [cfg.database, `https://${p.name}:${p.port}`, p.name, String(p.port), net.ipOf(p.name), caPem]);
  }
  const proc = spawn(python, ['-I', '-c', `${pyPrefix()}import traceback, agit8or_connect.harness.peer as P
# The harness drops a request whose handler raised; print the traceback so a failing test shows why.
P.ReusePortServer.handle_error = lambda self, request, address: traceback.print_exc()
# The SDK reports a failed certificate check without OpenSSL's reason; print it (diagnostics only).
import agit8or_connect.transport as T
_tls_error = T._tls_error
def _logged_tls_error(e, host):
    print('TLS error for', host, repr(e), getattr(e, 'verify_code', None), getattr(e, 'verify_message', None), file=sys.stderr, flush=True)
    return _tls_error(e, host)
T._tls_error = _logged_tls_error
# Strict X.509 verification on every Python, as 3.13 does by default, so a local run catches what CI would.
import ssl
_tls_context = T._tls_context
def _strict_context(ca_pem):
    ctx = _tls_context(ca_pem)
    ctx.verify_flags |= ssl.VERIFY_X509_STRICT
    return ctx
T._tls_context = _strict_context
P.main(sys.argv[1:])`, cfgFile], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  await new Promise((resolve, reject) => {
    let out = '';
    proc.stdout.on('data', (d) => { out += d; if (out.includes('ready')) resolve(); });
    proc.once('exit', () => reject(new Error(`hub ${name} did not start: ${stderr}`)));
  });
  const raw = (method, path, headers = {}, body) => new Promise((resolve, reject) => {
    const req = httpsRequest({ host: '127.0.0.1', port, servername: name, method, path, ca: caPem, headers: { Host: `${name}:${port}`, ...headers, ...(body ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
  const op = async (opName, args = {}) => {
    const r = await raw('POST', '/_harness/op', { Authorization: `Bearer ${cfg.control_token}`, 'Content-Type': 'application/json' }, JSON.stringify({ op: opName, args }));
    if (r.status !== 200) throw new Error(`harness op ${opName}: HTTP ${r.status}`);
    return JSON.parse(r.body);
  };
  const ok = async (opName, args = {}) => {
    const out = await op(opName, args);
    if (!out.ok) throw new Error(`harness op ${opName} failed: ${out.error} ${out.message ?? ''}`);
    return out.result;
  };
  return {
    name, port, base: cfg.base_url, op, ok, raw, stderr: () => stderr,
    stop: async () => {
      if (proc.exitCode !== null || proc.signalCode !== null) return;
      const gone = new Promise((r) => proc.once('exit', r));
      proc.kill('SIGTERM');
      await gone;
    },
  };
}
