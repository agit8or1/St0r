// node .github/scripts/license-gate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSpdx, acceptable, evaluate, checkPolicy, PolicyError } from './license-gate.mjs';

const ok = new Set(['MIT', 'Apache-2.0', 'BSD-3-Clause']);
const policy = (extra = {}) => ({ allowed: ['MIT', 'ISC', 'Apache-2.0'], allowedDevOnly: ['CC-BY-4.0'], exceptions: [], ...extra });
const lock = (packages) => ({ lockfileVersion: 3, packages: { '': { name: 'x' }, ...packages } });
const rule = (extra) => ({ project: 'backend', package: 'ssh2', version: '1.17.0', license: 'MIT', reason: 'legacy licenses array, checked by hand',
  owner: 'maintainers', expires: '2027-12-16', ...extra });

test('SPDX expressions: OR needs one acceptable licence, AND needs all', () => {
  assert.equal(acceptable(parseSpdx('MIT'), ok), true);
  assert.equal(acceptable(parseSpdx('(MIT OR WTFPL)'), ok), true);
  assert.equal(acceptable(parseSpdx('GPL-3.0 OR (Apache-2.0 AND BSD-3-Clause)'), ok), true);
  assert.equal(acceptable(parseSpdx('MIT AND GPL-3.0-only'), ok), false);
  assert.equal(acceptable(parseSpdx('GPL-2.0-only WITH Classpath-exception-2.0'), ok), false);
  assert.equal(acceptable(parseSpdx('Apache-2.0+'), ok), true);
  for (const bad of ['', '(MIT', 'MIT OR', 'OR MIT', 'MIT )', 'MIT WITH']) assert.throws(() => parseSpdx(bad), PolicyError, bad);
});

test('licences outside the policy, missing licences and dev-only licences in production fail', () => {
  const { results } = evaluate(lock({
    'node_modules/a': { version: '1.0.0', license: 'MIT' },
    'node_modules/b': { version: '1.0.0', license: 'GPL-3.0-only' },
    'node_modules/c': { version: '1.0.0' },
    'node_modules/d': { version: '1.0.0', license: 'CC-BY-4.0', dev: true },
    'node_modules/e': { version: '1.0.0', license: 'CC-BY-4.0' },
    'node_modules/f': { version: '1.0.0', license: { type: 'ISC' } },
    'node_modules/g': { version: '1.0.0', license: '(MIT' },
    'node_modules/l': { link: true },
  }), policy(), 'backend');
  assert.deepEqual(results.filter(r => r.status === 'blocking').map(r => [r.name, r.note.replace(/ in ".*/, '')]), [
    ['b', 'licence not in the policy'],
    ['c', 'no licence in the lockfile'],
    ['e', 'allowed only for packages outside the production tree'],
    ['g', 'unbalanced parentheses'],
  ]);
  assert.equal(results.length, 7);
});

test('an exception supplies the licence for one package version only', () => {
  const p = policy({ exceptions: [rule()] });
  assert.deepEqual(evaluate(lock({ 'node_modules/ssh2': { version: '1.17.0' } }), p, 'backend', '2026-12-16').results.map(r => [r.status, r.license]), [['ok', 'MIT']]);
  const newer = evaluate(lock({ 'node_modules/ssh2': { version: '1.18.0' } }), p, 'backend', '2026-12-16');
  assert.equal(newer.results[0].status, 'blocking');
  assert.match(newer.problems[0], /matches no package/);
  const fixed = evaluate(lock({ 'node_modules/ssh2': { version: '1.17.0', license: 'MIT' } }), p, 'backend', '2026-12-16');
  assert.match(fixed.problems.join('\n'), /not needed/);
});

test('exceptions need every field, including an owner, and expire (SEC-16)', () => {
  assert.deepEqual(checkPolicy(policy({ exceptions: [rule()] }), '2026-12-16'), []);
  assert.match(checkPolicy(policy({ exceptions: [rule({ owner: '' })] }), '2026-12-16')[0], /missing "owner"/);
  assert.match(checkPolicy(policy({ exceptions: [rule()] }), '2028-01-01')[0], /expired/);
  assert.match(checkPolicy({ allowed: [] })[0], /must list licences/);
});

test('the committed lockfiles pass the committed policy', () => {
  const root = join(import.meta.dirname, '..', '..');
  const committed = JSON.parse(readFileSync(join(root, '.github/license-policy.json'), 'utf8'));
  for (const p of ['backend', 'frontend', 'agent', 'scripts/demo']) {
    const { results, problems } = evaluate(JSON.parse(readFileSync(join(root, p, 'package-lock.json'), 'utf8')), committed, p);
    assert.deepEqual([problems, results.filter(r => r.status !== 'ok')], [[], []], p);
  }
});
