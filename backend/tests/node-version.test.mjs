// node --test tests/node-version.test.mjs
// install.sh installs (or requires) one Node.js major version. It must be at least the oldest
// major that every installed dependency declares in `engines` (the backend and frontend
// lockfiles, dev dependencies included: installs and updates build from source), so a fresh
// install never runs on a Node.js its packages do not support.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
