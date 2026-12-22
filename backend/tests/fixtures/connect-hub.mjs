// Stand-in ClientSt0r hubs for the Agit8or Connect tests: upstream's own HTTPS harness worker
// (python/agit8or_connect/harness/peer.py, a ReferencePeer with role "clientst0r") from a checkout of
// agit8or1/agit8or-connect at the commit St0r pins. It is an independent implementation (Python SDK) of the
// protocol, so passing against it shows interoperability; it is not ClientSt0r itself.
//
// Everything listens on 127.0.0.1 only. Names under example.test resolve, for both sides, to documentation
// addresses (203.0.113.x) that the dialers map to local ports; certificates come from a throwaway test CA made
// with openssl. Synthetic data only.
//
// AGIT8OR_CONNECT_UPSTREAM points at the checkout (AGIT8OR_CONNECT_PYTHON at its Python). Without it (or without python3 + cryptography + PyJWT, or
// openssl) the tests skip; with ST0R_REQUIRE_CONNECT_HUB=1 (CI) importing this throws instead.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const upstream = process.env.AGIT8OR_CONNECT_UPSTREAM || '';
// The Python with upstream's requirements/ci.txt installed (CI uses a virtual environment).
const python = process.env.AGIT8OR_CONNECT_PYTHON || 'python3';
function missingReason() {
  if (!upstream || !existsSync(join(upstream, 'python/agit8or_connect/harness/peer.py'))) return 'AGIT8OR_CONNECT_UPSTREAM is not an agit8or-connect checkout';
  try { execFileSync(python, ['-c', 'import cryptography, jwt'], { stdio: 'ignore' }); } catch { return 'python3 with cryptography and PyJWT is not installed'; }
  try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { return 'openssl is not installed'; }
  return false;
}
export const hubMissing = missingReason();
if (hubMissing && process.env.ST0R_REQUIRE_CONNECT_HUB === '1') throw new Error(`ST0R_REQUIRE_CONNECT_HUB=1 but ${hubMissing}`);

const openssl = (dir, args) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });

/** A test CA and one leaf certificate per name (EC P-256, 2 days). */
export function makePki(dir, names) {
  mkdirSync(dir, { recursive: true });
  openssl(dir, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=St0r Connect test CA']);
  const leaves = {};
  for (const name of names) {
    writeFileSync(join(dir, `${name}.ext`), `subjectAltName=DNS:${name}\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\n`);
    openssl(dir, ['req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${name}`]);
    openssl(dir, ['x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', `${name}.pem`, '-days', '2', '-extfile', `${name}.ext`]);
    leaves[name] = { cert: join(dir, `${name}.pem`), key: join(dir, `${name}.key`) };
  }
  return { caPem: readFileSync(join(dir, 'ca.pem'), 'utf8'), leaves };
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

// -I (isolated) ignores PYTHONPATH and the working directory, so the SDK path is put on sys.path explicitly.
const pyPrefix = () => `import sys; sys.path.insert(0, ${JSON.stringify(join(upstream, 'python'))})\n`;
const py = (code, args = []) => execFileSync(python, ['-I', '-c', pyPrefix() + code, ...args], { encoding: 'utf8' });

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
      if (proc.exitCode !== null) return;
      const gone = new Promise((r) => proc.once('exit', r));
      proc.kill('SIGTERM');
      await gone;
    },
  };
}
