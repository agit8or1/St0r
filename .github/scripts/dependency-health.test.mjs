// Tests for dependency-health.mjs: node .github/scripts/dependency-health.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess, assessNode, directDependencies, status } from './dependency-health.mjs';

const now = Date.parse('2026-12-17T00:00:00Z');

test('direct dependencies come with their locked versions and scope', () => {
  const pkg = { dependencies: { a: '^1.0.0' }, devDependencies: { b: '~2.0.0', missing: '1' } };
  const lock = { packages: { 'node_modules/a': { version: '1.4.0' }, 'node_modules/b': { version: '2.0.3' } } };
  assert.deepEqual(directDependencies(pkg, lock), [
    { name: 'a', version: '1.4.0', scope: 'runtime' }, { name: 'b', version: '2.0.3', scope: 'development' }]);
});

test('deprecated fails; a major behind or no release in two years warns; current passes', () => {
  const dep = { name: 'a', version: '1.4.0' };
  assert.deepEqual(assess(dep, { latest: '1.5.0', latestTime: '2026-11-01T00:00:00Z' }, now), []);
  const f = assess(dep, { deprecated: 'use c instead', latest: '3.0.0', latestTime: '2023-01-01T00:00:00Z' }, now);
  assert.deepEqual(f.map((x) => x.level), ['FAIL', 'WARNING', 'WARNING']);
  assert.match(f[1].what, /1\.4\.0 → 3\.0\.0/);
});

test('Node.js: past end of life fails, close to it warns, unknown warns', () => {
  const schedule = { v20: { end: '2026-04-30' }, v22: { end: '2027-04-30' }, v24: { end: '2028-04-30' } };
  assert.equal(assessNode(20, schedule, now).level, 'FAIL');
  assert.equal(assessNode(22, schedule, now).level, 'WARNING');
  assert.equal(assessNode(24, schedule, now).level, 'PASS');
  assert.equal(assessNode(99, schedule, now).level, 'WARNING');
});

test('a check that could not run is UNAVAILABLE, never PASS', () => {
  assert.equal(status([{ level: 'WARNING' }, { level: 'UNAVAILABLE' }, { level: 'FAIL' }]), 'UNAVAILABLE');
  assert.equal(status([{ level: 'WARNING' }, { level: 'FAIL' }]), 'FAIL');
  assert.equal(status([{ level: 'PASS' }]), 'PASS');
});
