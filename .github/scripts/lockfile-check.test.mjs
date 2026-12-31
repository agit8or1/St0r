// node .github/scripts/lockfile-check.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkEntries, checkManifest } from './lockfile-check.mjs';

const integrity = 'sha512-' + 'A'.repeat(86) + '==';
const lock = (packages, root = {}) => ({ lockfileVersion: 3, packages: { '': root, ...packages } });

test('registry tarballs with sha512 hashes pass; bundled packages are covered by their parent', () => {
  assert.deepEqual(checkEntries(lock({
    'node_modules/a': { version: '1.0.0', resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz', integrity },
    'node_modules/a/node_modules/b': { version: '2.0.0', inBundle: true },
  })), []);
});

test('other sources, missing hashes and old lockfile versions fail', () => {
  const problems = checkEntries({ lockfileVersion: 2, packages: {
    'node_modules/git': { version: '1.0.0', resolved: 'git+ssh://git@github.com/x/y.git#abc', integrity },
    'node_modules/http': { version: '1.0.0', resolved: 'http://registry.npmjs.org/http/-/http-1.0.0.tgz', integrity },
    'node_modules/sha1': { version: '1.0.0', resolved: 'https://registry.npmjs.org/sha1/-/sha1-1.0.0.tgz', integrity: 'sha1-abc=' },
    'node_modules/none': { version: '1.0.0' },
  } });
  assert.equal(problems.length, 5);
  assert.match(problems.join('\n'), /lockfileVersion is 2/);
  assert.match(problems.join('\n'), /git: resolved from git\+ssh:/);
  assert.match(problems.join('\n'), /http: resolved from http:/);
  assert.match(problems.join('\n'), /sha1: no sha512/);
  assert.match(problems.join('\n'), /none: no resolved tarball/);
});

test('the lock must list exactly the dependencies and ranges package.json asks for', () => {
  const pkg = { dependencies: { a: '^1.0.0' }, devDependencies: { t: '^5.0.0' } };
  const installed = { 'node_modules/a': {}, 'node_modules/t': {} };
  assert.deepEqual(checkManifest(pkg, lock(installed, { dependencies: { a: '^1.0.0' }, devDependencies: { t: '^5.0.0' } })), []);
  assert.match(checkManifest(pkg, lock(installed, { dependencies: { a: '^0.9.0' }, devDependencies: { t: '^5.0.0' } }))[0], /a: package.json has \^1.0.0, lock has \^0.9.0/);
  assert.match(checkManifest(pkg, lock(installed, { dependencies: { a: '^1.0.0', b: '1' }, devDependencies: { t: '^5.0.0' } }))[0], /b: in the lock but not in package.json/);
  assert.match(checkManifest(pkg, lock({ 'node_modules/t': {} }, { dependencies: { a: '^1.0.0' }, devDependencies: { t: '^5.0.0' } }))[0], /a is not installed/);
});

test('the committed lockfiles pass the entry and manifest checks', () => {
  const root = join(import.meta.dirname, '..', '..');
  for (const p of ['backend', 'frontend', 'agent', 'scripts/demo']) {
    const pkg = JSON.parse(readFileSync(join(root, p, 'package.json'), 'utf8'));
    const l = JSON.parse(readFileSync(join(root, p, 'package-lock.json'), 'utf8'));
    assert.deepEqual([...checkManifest(pkg, l), ...checkEntries(l)], [], p);
  }
});

test('CI builds require the committed lockfile and never fall back to npm install', () => {
  const workflow = readFileSync(join(import.meta.dirname, '..', 'workflows', 'ci.yml'), 'utf8');
  const steps = workflow.split(/^ {6}- /m);
  for (const project of ['agent', 'backend', 'frontend']) {
    const step = steps.find(s => s.includes('working-directory: ' + project + '\n') && s.includes('npm run build'));
    assert.ok(step, 'missing build step for ' + project);
    assert.match(step, /^\s*npm ci\b/m, project);
    assert.doesNotMatch(step, /\bnpm (?:i|install)\b/, project);
  }
});

test('the offline scanner image builds each project from its committed lockfile', () => {
  const dockerfile = readFileSync(join(import.meta.dirname, '..', '..', '.oss-scanner', 'Dockerfile'), 'utf8');
  const builds = dockerfile.split('\n').filter(line => line.startsWith('RUN cd '));
  for (const project of ['agent', 'backend', 'frontend']) {
    const step = builds.find(line => line.startsWith('RUN cd ' + project + ' && '));
    assert.ok(step, 'missing scanner build for ' + project);
    assert.match(step, /&& npm ci(?: --[\w-]+)* && npm run build$/, project);
  }
  assert.doesNotMatch(dockerfile, /\bnpm (?:i|install)\b/);
});

test('the scanner uses a digest-pinned Node image', () => {
  const dockerfile = readFileSync(join(import.meta.dirname, '..', '..', '.oss-scanner', 'Dockerfile'), 'utf8');
  const bases = dockerfile.split('\n').filter(line => /^\s*FROM\s/i.test(line));
  assert.equal(bases.length, 1);
  assert.match(bases[0], /^FROM node:\d+-bookworm@sha256:[a-f0-9]{64}$/);
});

for (const project of ['backend', 'frontend']) {
  test(project + ' does not restore vulnerable tar or minimatch versions', () => {
    const path = join(import.meta.dirname, '..', '..', project, 'package-lock.json');
    const { packages } = JSON.parse(readFileSync(path, 'utf8'));
    for (const [key, entry] of Object.entries(packages)) {
      const name = key.split('/').at(-1);
      if (name !== 'tar' && name !== 'minimatch') continue;
      assert.match(entry.version, /^\d+\.\d+\.\d+$/, key);
      const [major, minor, patch] = entry.version.split('.').map(Number);
      if (name === 'tar') {
        // GHSA-4fq2-59rh-c7cw and GHSA-q375-c72j-q2hj
        assert.ok(major > 8 || (major === 8 && (minor > 2 || (minor === 2 && patch >= 1))), key);
      } else if (major === 11) {
        assert.ok(minor > 0 || patch >= 25, key + ' GHSA-p9q2-3w37-w9wr');
      }
    }
  });
}

// Guard against reintroducing the vulnerable WebSocket dependency through happy-dom.
test('frontend lockfile excludes unpatched ws 8.x versions (GHSA-25qv-j4h4-x525 and GHSA-8862-65x6-997w)', () => {
  const { packages } = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'frontend', 'package-lock.json'), 'utf8'));
  for (const [key, entry] of Object.entries(packages)) {
    if (key !== 'node_modules/ws' && !key.endsWith('/node_modules/ws')) continue;
    assert.match(entry.version, /^\d+\.\d+\.\d+$/, key);
    const [major, minor, patch] = entry.version.split('.').map(Number);
    assert.ok(major > 8 || (major === 8 && (minor > 23 || (minor === 23 && patch >= 4))), key);
  }
});
