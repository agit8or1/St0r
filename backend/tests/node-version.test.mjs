// node --test tests/node-version.test.mjs
// install.sh installs (or requires) one Node.js major version. It must be at least the oldest
// major that every installed dependency declares in `engines` (the backend and frontend
// lockfiles, dev dependencies included: installs and updates build from source), so a fresh
// install never runs on a Node.js its packages do not support.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = new URL('../../', import.meta.url);
const installSh = readFileSync(new URL('install.sh', root), 'utf8');

// Lowest major a range accepts: the smallest major among its `||` alternatives.
const minMajor = (range) => Math.min(...range.split('||').map((alt) => {
  const m = alt.trim().match(/^(?:>=|\^|~|>)?\s*v?(\d+)/);
  return m ? Number(m[1]) + (alt.trim().startsWith('>') && !alt.trim().startsWith('>=') ? 1 : 0) : 0;
}));

test('minMajor reads the lowest major of an engines range', () => {
  assert.equal(minMajor('>=22.0.0'), 22);
  assert.equal(minMajor('^20.19.0 || >=22.12.0'), 20);
  assert.equal(minMajor('>=18'), 18);
  assert.equal(minMajor('*'), 0);
});

test('install.sh installs a Node.js every dependency supports', () => {
  const major = Number(installSh.match(/^\s*NODE_MAJOR=(\d+)$/m)?.[1]);
  assert.ok(major > 0, 'install.sh sets NODE_MAJOR');
  assert.match(installSh, /setup_\$\{NODE_MAJOR\}\.x/, 'the NodeSource setup script uses NODE_MAJOR');
  assert.match(installSh, /-lt "\$NODE_MAJOR"/, 'an older installed Node.js is upgraded');

  const tooNew = [];
  for (const dir of ['backend', 'frontend']) {
    const lock = JSON.parse(readFileSync(new URL(`${dir}/package-lock.json`, root), 'utf8'));
    for (const [path, pkg] of Object.entries(lock.packages)) {
      const range = pkg.engines?.node;
      if (path && range && !pkg.optional && minMajor(range) > major) tooNew.push(`${dir}/${path} (${range})`);
    }
  }
  assert.deepEqual(tooNew, [], `install.sh installs Node.js ${major}, older than these packages support`);
});

// ── setup/node-runtime.sh: the Node.js an update moves an existing install to ─────────────────────
const runtimeSh = readFileSync(new URL('setup/node-runtime.sh', root), 'utf8');
const runtimeVar = (name) => Number(runtimeSh.match(new RegExp(`^${name}=(\\d+)$`, 'm'))?.[1]);

test('the updater, the installer and the agent installers agree on the Node.js versions', () => {
  const major = Number(installSh.match(/^\s*NODE_MAJOR=(\d+)$/m)?.[1]);
  const min = runtimeVar('ST0R_NODE_MIN');
  assert.equal(runtimeVar('ST0R_NODE_MAJOR'), major, 'setup/node-runtime.sh ST0R_NODE_MAJOR = install.sh NODE_MAJOR');
  assert.ok(min > 0 && min <= major);
  // Every dependency must also run on the oldest Node.js an updated install may still be on.
  for (const dir of ['backend', 'frontend']) {
    const lock = JSON.parse(readFileSync(new URL(`${dir}/package-lock.json`, root), 'utf8'));
    for (const [path, pkg] of Object.entries(lock.packages)) {
      const range = pkg.engines?.node;
      if (path && range && !pkg.optional) assert.ok(minMajor(range) <= min, `${dir}/${path} (${range}) needs more than Node.js ${min}`);
    }
  }
  const updater = readFileSync(new URL('setup/auto-update.sh', root), 'utf8');
  assert.match(updater, /^\. "\$TEMP_DIR\/src\/setup\/node-runtime\.sh"$/m, 'the updater sources it from the verified release');
  assert.match(updater, /st0r_node_upgrade "\$NODE_BIN"[^\n]*\\\n\s*\|\| refuse/, 'and refuses only when it fails');
  for (const [file, src] of [['agent/install.sh', readFileSync(new URL('agent/install.sh', root), 'utf8')],
    ['backend/src/controllers/servers.ts', readFileSync(new URL('backend/src/controllers/servers.ts', root), 'utf8')]]) {
    assert.ok(src.includes(`setup_${major}.x`), `${file} installs Node.js ${major}`);
    assert.match(src, new RegExp(`-lt ${min} \\]\\]`), `${file} upgrades Node.js older than ${min}`);
    assert.doesNotMatch(src, /setup_(1\d|20)\.x/, `${file} installs no end-of-life Node.js`);
  }
});

// Runs st0r_node_upgrade against stand-ins: a fake node (its version in a file), a fake apt-get that
// records its calls and "installs" the major the apt source names, and a temporary apt sources directory.

function upgrade({ version, system = true, source = null, aptFails = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'node-runtime-'));
  try {
    const bin = join(dir, 'bin');
    const apt = join(dir, 'sources.list.d');
    mkdirSync(bin); mkdirSync(apt);
    writeFileSync(join(dir, 'version'), version);
    const fakeNode = join(dir, system ? 'usr-bin-node' : 'nvm-node');
    writeFileSync(fakeNode, `#!/bin/bash\ncat ${join(dir, 'version')}\n`);
    writeFileSync(join(dir, 'other-node'), '#!/bin/bash\necho v1.0.0\n');
    chmodSync(fakeNode, 0o755); chmodSync(join(dir, 'other-node'), 0o755);
    writeFileSync(join(bin, 'apt-get'), `#!/bin/bash
echo "$*" >> ${join(dir, 'apt.log')}
if [[ "$*" == *install* ]]; then
  ${aptFails ? 'exit 100' : ''}
  m=$(grep -ho 'node_[0-9]*' ${apt}/* | head -1 | tr -dc 0-9)
  echo "v$m.1.0" > ${join(dir, 'version')}
fi
exit 0
`);
    chmodSync(join(bin, 'apt-get'), 0o755);
    const file = source && join(apt, source.name);
    if (source) writeFileSync(file, source.text);
    const r = spawnSync('bash', ['-c', `. "$1"; st0r_node_upgrade "$2"`, '_', new URL('setup/node-runtime.sh', root).pathname, fakeNode], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin`, ST0R_APT_SOURCES_DIR: apt, ST0R_SYSTEM_NODE: system ? fakeNode : join(dir, 'other-node') },
    });
    return {
      code: r.status, out: r.stdout + r.stderr,
      apt: existsSync(join(dir, 'apt.log')) ? readFileSync(join(dir, 'apt.log'), 'utf8') : '',
      source: file ? readFileSync(file, 'utf8') : null,
      version: readFileSync(join(dir, 'version'), 'utf8').trim(),
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const deb822 = (m) => ({ name: 'nodesource.sources', text: `Types: deb\nURIs: https://deb.nodesource.com/node_${m}.x\nSuites: nodistro\nComponents: main\nArchitectures: amd64\nSigned-By: /usr/share/keyrings/nodesource.gpg\n` });
const legacy = (m) => ({ name: 'nodesource.list', text: `deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${m}.x nodistro main\n` });
const target = runtimeVar('ST0R_NODE_MAJOR');
const min = runtimeVar('ST0R_NODE_MIN');

test('updater: a NodeSource install below the target is moved up through apt, both apt source formats', () => {
  for (const source of [deb822(min), legacy(min)]) {
    const r = upgrade({ version: `v${min}.22.0`, source });
    assert.equal(r.code, 0, r.out);
    assert.equal(r.version, `v${target}.1.0`);
    assert.match(r.out, new RegExp(`Node.js upgraded to v${target}`));
    assert.ok(r.source.includes(`https://deb.nodesource.com/node_${target}.x`), r.source);
    assert.ok(!r.source.includes(`node_${min}.x`));
    assert.match(r.apt, /^update -qq\ninstall -y -qq nodejs\n$/);
  }
});

test('updater: a failed apt upgrade puts the apt source back and keeps the supported Node.js', () => {
  const r = upgrade({ version: `v${min}.22.0`, source: deb822(min), aptFails: true });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.version, `v${min}.22.0`);
  assert.equal(r.source, deb822(min).text);
  assert.match(r.out, /WARN: could not upgrade Node.js/);
});

test('updater: any other Node.js is left alone; only one too old to run St0r is refused', () => {
  const nvm = upgrade({ version: `v${min}.22.0`, system: false, source: deb822(min) });
  assert.equal(nvm.code, 0, nvm.out);
  assert.equal(nvm.apt, '');
  assert.equal(nvm.source, deb822(min).text);
  assert.match(nvm.out, /is not the NodeSource package St0r installs/);

  const distro = upgrade({ version: `v${min}.22.0` }); // /usr/bin/node without a NodeSource apt source
  assert.equal(distro.code, 0, distro.out);
  assert.equal(distro.apt, '');

  const old = upgrade({ version: `v${min - 2}.19.0`, system: false });
  assert.equal(old.code, 1, old.out);

  const current = upgrade({ version: `v${target}.3.0`, source: deb822(target) });
  assert.equal(current.code, 0);
  assert.equal(current.apt, '');
  assert.match(current.out, new RegExp(`^Node.js ${target} at `));

  const broken = upgrade({ version: 'garbage' });
  assert.equal(broken.code, 1);
});

// The two agent installers must work without a checkout. Exercise the same isolated
// bootstrap in each copy, with no network access and no real setup script execution.
test('all NodeSource installers verify a pinned download before running it', () => {
  const sampleHash = createHash('sha256').update('sample\n').digest('hex');
  const revision = 'c6e581b0d24e5d043476ddb947d70e6fe10e83c9';
  const digest = '6e3d580f5bd7ccf2aa1e8df8d35c60d78e873c3ff8beb282c9bebd914904ad72';
  for (const name of ['install.sh', 'agent/install.sh', 'backend/src/controllers/servers.ts']) {
    const source = readFileSync(new URL(name, root), 'utf8');
    assert.doesNotMatch(source, /curl[^\n]*setup_[^\n]*\|\s*(?:sudo\s+)?bash/, name);
    const block = source.match(/^ *(\(\n +setup_dir=\$\(mktemp -d \/tmp\/stor-nodesource\.[^]*?\n +\) \|\| exit 1)$/m)?.[1];
    assert.ok(block, name);
    const script = block.replace('${NODE_MAJOR}', '24');
    assert.ok(script.includes('https://raw.githubusercontent.com/nodesource/distributions/' + revision + '/scripts/deb/setup_24.x'), name);
    assert.ok(script.includes(digest), name);
    const dir = mkdtempSync(join(tmpdir(), 'stor-bootstrap-'));
    try {
      const probe = [
        'curl() { while [ "$1" != --output ]; do [ "$#" -gt 0 ] || exit 2; shift; done; echo sample > "$2"; return "$DOWNLOAD"; }',
        'bash() { test "$(cat "$1")" = sample || exit 2; touch ran; return "$RESULT"; }',
        script.replace('/tmp/stor-nodesource.', './stor-nodesource.'),
        'exit 0',
      ].join('\n');
      for (const [valid, download, result] of [[false, 0, 0], [true, 1, 0], [true, 0, 1], [true, 0, 0]]) {
        const r = spawnSync('bash', ['-c', valid ? probe.replace(digest, sampleHash) : probe], {
          cwd: dir, env: { ...process.env, DOWNLOAD: String(download), RESULT: String(result) },
        });
        assert.equal(r.status, valid && !download && !result ? 0 : 1, name);
        assert.deepEqual(readdirSync(dir), valid && !download ? ['ran'] : [], name);
        rmSync(join(dir, 'ran'), { force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
