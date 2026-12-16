// node .github/scripts/osv-gate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, scanned, ScannerError } from './osv-gate.mjs';

// Shapes taken from a real OSV-Scanner 2.7.1 run (scan source --format json --all-packages).
const lock = { lockfileVersion: 3, packages: { '': {},
  'node_modules/lodash': { version: '4.17.15' },
  'node_modules/minimist': { version: '1.2.0', dev: true },
  'node_modules/a/node_modules/ok': { version: '2.0.0' },
  'node_modules/linked': { link: true } } };
const pkg = (name, version, extra = {}) => ({ package: { name, version, ecosystem: 'npm' }, ...extra });
const report = (packages) => ({ results: [{ source: { path: '/repo/backend/package-lock.json', type: 'lockfile' }, packages }] });
const lodash = pkg('lodash', '4.17.15', {
  vulnerabilities: [{ id: 'GHSA-35jh-r3h4-6jhm', aliases: ['CVE-2021-23337'], summary: 'Command Injection in lodash' }],
  groups: [{ ids: ['GHSA-35jh-r3h4-6jhm'], aliases: ['CVE-2021-23337', 'GHSA-35jh-r3h4-6jhm'], max_severity: '7.2' }],
});
const minimist = pkg('minimist', '1.2.0', { dependency_groups: ['dev'],
  vulnerabilities: [{ id: 'GHSA-xvch-5gv4-984h', aliases: ['CVE-2021-44906'], summary: 'Prototype Pollution in minimist' }],
  groups: [{ ids: ['GHSA-xvch-5gv4-984h'], aliases: ['CVE-2021-44906', 'GHSA-xvch-5gv4-984h'], max_severity: '9.8' }],
});
const ok = pkg('ok', '2.0.0');
const rule = (extra) => ({ project: 'backend', package: 'minimist', advisory: 'GHSA-xvch-5gv4-984h', reason: 'test runner only',
  owner: 'maintainers', expires: '2027-01-01', devOnly: true, ...extra });

test('a clean scan of every locked package passes', () => {
  const { results, problems, count } = evaluate(report([pkg('lodash', '4.17.15'), pkg('minimist', '1.2.0'), ok]), lock, [], 'backend');
  assert.deepEqual([results, problems, count], [[], [], 3]);
});

test('scanner failures and partial scans are errors, never clean', () => {
  assert.throws(() => scanned(null, lock), ScannerError);
  assert.throws(() => scanned({ results: [] }, lock), /covers 0 lockfiles/);
  assert.throws(() => scanned({ results: [{ source: { path: 'x/package-lock.json' } }] }, lock), /--all-packages/);
  assert.throws(() => scanned(report([lodash]), lock), /did not scan 2 of 3 locked packages/);
});

test('vulnerabilities block, with production or dev exposure', () => {
  const { results } = evaluate(report([lodash, minimist, ok]), lock, [], 'backend');
  assert.deepEqual(results.map(r => [r.status, r.id, r.exposure, r.severity]), [
    ['blocking', 'GHSA-35jh-r3h4-6jhm', 'production', '7.2'],
    ['blocking', 'GHSA-xvch-5gv4-984h', 'dev/build only', '9.8'],
  ]);
  assert.equal(results[0].title, 'Command Injection in lodash');
});

test('an exception accepts one advisory by GHSA id or CVE alias, until it expires', () => {
  const byGhsa = evaluate(report([minimist, pkg('lodash', '4.17.15'), ok]), lock, [rule()], 'backend', '2026-12-16');
  assert.equal(byGhsa.results[0].status, 'accepted');
  assert.equal(evaluate(report([minimist, pkg('lodash', '4.17.15'), ok]), lock, [rule({ advisory: 'CVE-2021-44906' })], 'backend', '2026-12-16').results[0].status, 'accepted');
  const expired = evaluate(report([minimist, pkg('lodash', '4.17.15'), ok]), lock, [rule()], 'backend', '2027-02-01');
  assert.match(expired.results[0].note, /expired/);
  assert.equal(evaluate(report([minimist, pkg('lodash', '4.17.15'), ok]), lock, [rule({ project: 'agent' })], 'backend').results[0].status, 'blocking');
});

test('a devOnly exception does not cover a production package', () => {
  const r = evaluate(report([lodash, pkg('minimist', '1.2.0'), ok]), lock, [rule({ package: 'lodash', advisory: 'GHSA-35jh-r3h4-6jhm' })], 'backend', '2026-12-16');
  assert.equal(r.results[0].status, 'blocking');
  assert.match(r.results[0].note, /production tree/);
});

test('exceptions need an owner, a reason and an expiry (SEC-16)', () => {
  const { problems } = evaluate(report([minimist, pkg('lodash', '4.17.15'), ok]), lock, [rule({ owner: '', reason: undefined })], 'backend', '2026-12-16');
  assert.equal(problems.length, 2);
  assert.match(problems.join('\n'), /missing "reason"[\s\S]*missing "owner"/);
});
