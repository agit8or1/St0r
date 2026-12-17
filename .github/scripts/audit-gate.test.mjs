// node .github/scripts/audit-gate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluate, main, ScannerError } from './audit-gate.mjs';

const lock = { packages: { '': {}, 'node_modules/express': {}, 'node_modules/body-parser': {},
                           'node_modules/minimatch': { dev: true } } };
const advisory = (name, id, severity = 'high') => ({ name, severity, range: '<9', title: `${name} issue`,
                                                    url: `https://github.com/advisories/${id}` });
function report(vulns = {}) {
  return { auditReportVersion: 2, vulnerabilities: vulns,
           metadata: { vulnerabilities: {}, dependencies: { total: 3 } } };
}
const bodyParser = { 'body-parser': { via: [advisory('body-parser', 'GHSA-27r3-jxmh-p828')], nodes: ['node_modules/body-parser'] },
                     express: { via: ['body-parser'], nodes: ['node_modules/express'] } };
const minimatch = { minimatch: { via: [advisory('minimatch', 'GHSA-g3hv-75wg-m249', 'moderate')], nodes: ['node_modules/minimatch'] } };
const rule = (extra) => ({ project: 'backend', package: 'minimatch', advisory: 'GHSA-g3hv-75wg-m249',
                           reason: 'lint only', owner: 'maintainers', expires: '2027-01-01', devOnly: true, ...extra });

test('scanner failures are errors, never clean', () => {
  assert.throws(() => evaluate({ error: { code: 'ENOTFOUND', summary: 'registry unreachable' } }, lock, [], 'backend'), ScannerError);
  assert.throws(() => evaluate({ message: 'unexpected' }, lock, [], 'backend'), ScannerError);
  assert.throws(() => evaluate(null, lock, [], 'backend'), ScannerError);
  const empty = report();
  empty.metadata.dependencies.total = 0;
  assert.throws(() => evaluate(empty, lock, [], 'backend'), /scanned 0 dependencies/);
});

test('a clean report passes', () => {
  assert.deepEqual(evaluate(report(), lock, [], 'backend').results, []);
});

test('unlisted advisories block; propagated parents are not double counted', () => {
  const { results } = evaluate(report(bodyParser), lock, [], 'backend');
  assert.equal(results.length, 1);
  assert.deepEqual([results[0].name, results[0].id, results[0].status, results[0].exposure],
                   ['body-parser', 'GHSA-27r3-jxmh-p828', 'blocking', 'production']);
});

test('a matching, current, dev-only exception is accepted', () => {
  const { results, problems } = evaluate(report(minimatch), lock, [rule()], 'backend', '2026-11-06');
  assert.deepEqual(problems, []);
  assert.equal(results[0].status, 'accepted');
});

test('exceptions do not apply once expired, to other projects, or when the package reaches production', () => {
  assert.equal(evaluate(report(minimatch), lock, [rule()], 'backend', '2027-01-02').results[0].status, 'blocking');
  assert.equal(evaluate(report(minimatch), lock, [rule()], 'frontend', '2026-11-06').results[0].status, 'blocking');
  const prodLock = { packages: { ...lock.packages, 'node_modules/minimatch': {} } };
  const { results } = evaluate(report(minimatch), prodLock, [rule()], 'backend', '2026-11-06');
  assert.equal(results[0].status, 'blocking');
  assert.match(results[0].note, /reaches production/);
});

test('incomplete and stale exceptions are reported', () => {
  const { problems, stale } = evaluate(report(), lock, [rule({ reason: '' })], 'backend', '2026-11-06');
  assert.equal(problems.length, 1);
  assert.equal(stale.length, 1);
});

test('every exception names an owner (SEC-16)', () => {
  const { problems } = evaluate(report(minimatch), lock, [rule({ owner: undefined })], 'backend', '2026-11-06');
  assert.deepEqual(problems.map(p => p.replace(/\{.*\}/, '{}')), ['exception {} is missing "owner"']);
  assert.match(evaluate(report(), lock, [rule({ owner: '  ' })], 'backend', '2026-11-06').problems[0], /missing "owner"/);
});

// The command line, in-process: a throwaway root with the project's lockfile and the exceptions file,
// and a stand-in for npm audit that returns the given output (or throws like a failed npm).
function cli(audit, { exceptions = [], lockfile = lock } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'audit-cli-'));
  try {
    mkdirSync(join(root, '.github'));
    mkdirSync(join(root, 'backend'));
    writeFileSync(join(root, '.github/audit-exceptions.json'), JSON.stringify({ exceptions }));
    if (lockfile) writeFileSync(join(root, 'backend/package-lock.json'), JSON.stringify(lockfile));
    const lines = [];
    const summaryFile = join(root, 'summary.md');
    const code = main('backend', { root, audit: () => audit(), log: (l) => lines.push(l), summaryFile });
    let summary = null;
    try { summary = readFileSync(summaryFile, 'utf8'); } catch { /* not written */ }
    return { code, out: lines.join('\n'), summary };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('cli: a clean audit passes and writes the job summary', () => {
  const r = cli(() => JSON.stringify(report()));
  assert.equal(r.code, 0, r.out);
  assert.match(r.summary, /### npm audit: `backend` \(3 dependencies scanned\)/);
  assert.match(r.summary, /No known advisories\./);
});

test('cli: a blocking advisory fails; an accepted one passes; a stale exception warns', () => {
  const bad = cli(() => JSON.stringify(report(bodyParser)));
  assert.equal(bad.code, 1);
  assert.match(bad.out, /::error::backend: high body-parser GHSA-27r3-jxmh-p828 \(production\): body-parser issue/);
  assert.match(bad.summary, /\| blocking \| high \| body-parser <9 \| GHSA-27r3-jxmh-p828 \| production \|/);
  const ok = cli(() => JSON.stringify(report(minimatch)), { exceptions: [rule({ expires: '2099-01-01', reason: 'lint | only' })] });
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.summary, /\| accepted \| moderate \| minimatch <9 \| GHSA-g3hv-75wg-m249 \| dev\/build only \| lint \\\| only \|/);
  const stale = cli(() => JSON.stringify(report()), { exceptions: [rule({ expires: '2099-01-01' })] });
  assert.equal(stale.code, 0);
  assert.match(stale.out, /::warning::backend: stale audit exception minimatch GHSA-g3hv-75wg-m249/);
  const invalid = cli(() => JSON.stringify(report()), { exceptions: [rule({ owner: '' })] });
  assert.equal(invalid.code, 1);
  assert.match(invalid.out, /::error::backend: exception .* is missing "owner"/);
});

test('cli: an audit that cannot run is exit code 2, never clean', () => {
  const notJson = cli(() => 'npm ERR! something');
  assert.equal(notJson.code, 2);
  assert.match(notJson.out, /::error::backend: npm audit output is not JSON: npm ERR!/);
  assert.equal(cli(() => { throw new ScannerError('npm audit did not run: ENOENT'); }).code, 2);
  assert.match(cli(() => '{}', { lockfile: null }).out, /no package-lock\.json to audit/);
  assert.equal(cli(() => JSON.stringify({ error: { summary: 'registry unreachable' } })).code, 2);
});
