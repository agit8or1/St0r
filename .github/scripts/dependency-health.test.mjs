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

test('the command line: findings, registry failures and an unreadable schedule are reported, never PASS', async () => {
  const { main, registry } = await import('./dependency-health.mjs');
  const files = {
    'p/package.json': JSON.stringify({ dependencies: { old: '^1', gone: '^1' }, devDependencies: { ok: '^2' } }),
    'p/package-lock.json': JSON.stringify({ packages: { 'node_modules/old': { version: '1.0.0' }, 'node_modules/gone': { version: '1.0.0' }, 'node_modules/ok': { version: '2.1.0' } } }),
    'install.sh': '  NODE_MAJOR=22\n',
  };
  const read = (f) => files[f];
  const lookup = (name) => {
    if (name === 'gone') throw new Error('E404 not found\nmore');
    return name === 'old' ? { deprecated: 'use new', latest: '1.0.0' } : { latest: '2.2.0', latestTime: new Date().toISOString() };
  };
  const schedule = { ok: true, json: async () => ({ v22: { end: '2099-01-01' } }) };
  const out = [];
  let r = await main([], { projects: ['p'], read, lookup, fetchFn: async () => schedule, log: (l) => out.push(l) });
  assert.equal(r.result.checked, 2);
  assert.equal(r.result.status, 'UNAVAILABLE');
  assert.equal(r.code, 2);
  assert.match(out.join('\n'), /UNAVAILABLE \| p \| gone@1\.0\.0 \| runtime \| registry not readable: E404 not found \|/);
  r = await main([], { projects: ['p'], read, lookup: (n) => (n === 'gone' ? {} : lookup(n)), fetchFn: async () => schedule, log: () => {} });
  assert.equal(r.result.status, 'FAIL');
  assert.equal(r.code, 1);
  assert.match(r.result.node.what, /supported until 2099-01-01/);
  r = await main([], { projects: [], read, lookup, fetchFn: async () => ({ ok: false, status: 503 }), log: () => {} });
  assert.equal(r.result.status, 'UNAVAILABLE');
  assert.match(r.result.node.what, /HTTP 503/);
  r = await main([], { projects: [], read: () => '', lookup, fetchFn: async () => schedule, log: () => {} });
  assert.match(r.result.node.what, /NODE_MAJOR not found/);

  const exec = (cmd, args) => {
    assert.deepEqual([cmd, args[0], args[1]], ['npm', 'view', 'x@1.0.0']);
    return JSON.stringify({ deprecated: 'no', 'dist-tags.latest': '2.0.0', time: { '2.0.0': '2026-01-01T00:00:00Z' } });
  };
  assert.deepEqual(registry('x', '1.0.0', exec), { deprecated: 'no', latest: '2.0.0', latestTime: '2026-01-01T00:00:00Z' });
  assert.deepEqual(registry('x', '1.0.0', () => ''), { deprecated: undefined, latest: undefined, latestTime: undefined });
});

test('table cells escape backslashes and pipes', async () => {
  const { markdown } = await import('./dependency-health.mjs');
  const md = markdown({ status: 'FAIL', checked: 1, node: { what: 'ok' }, findings: [{ level: 'FAIL', project: 'p', package: 'x@1', scope: 'runtime', what: 'deprecated: a|b \\| c' }] });
  assert.match(md, /deprecated: a\\\|b \\\\\\\| c \|$/m);
});

test('a malformed end-of-life date in the schedule is UNAVAILABLE, not used', () => {
  assert.equal(assessNode(22, { v22: { end: '2027-04-30<script>' } }, now).level, 'UNAVAILABLE');
  assert.equal(assessNode(22, { v22: { end: 20270430 } }, now).level, 'UNAVAILABLE');
  assert.match(assessNode(22, { v22: { end: '2099-01-01' } }, now).what, /supported until 2099-01-01$/);
});
