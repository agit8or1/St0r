// Tests for audit-report.mjs: node .github/scripts/audit-report.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReport, fromJobs, markdown, notApplicable, stateOf, toolVersions, worst } from './audit-report.mjs';

const ok = (name, steps = []) => ({ name, conclusion: 'success', steps: steps.map((s) => ({ name: s, conclusion: 'success' })) });
const auditSteps = ['Audit', 'OSV-Scanner', 'Licences', 'Verify lockfile', 'Software bill of materials'];
const allJobs = () => [
  ok('build-and-test / Build and test', ['Lint', 'Bundle size', 'Code quality', 'Test', 'Coverage report']),
  ok('build-and-test / Build and test (Node.js 22)', ['Lint', 'Bundle size', 'Code quality', 'Test']),
  ok('security / CodeQL (javascript-typescript)'), ok('security / CodeQL (actions)'), ok('security / CodeQL (python)'), ok('security / Gitleaks (redacted)'),
  ok('security / ShellCheck'), ok('security / actionlint'), { name: 'security / Dependency review', conclusion: 'skipped', steps: [] },
  ...['backend', 'agent', 'frontend', 'scripts/demo'].map((p) => ok(`dependencies / npm audit (${p})`, auditSteps)),
  ok('Dependency health'),
];

function artifacts({ tests = true, sboms = 4, health = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-report-'));
  const put = (p, v) => { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), JSON.stringify(v)); };
  if (tests) put('test-results/summary.json', { total: { tests: 10, pass: 9, fail: 0, cancelled: 0, skipped: 1, todo: 0 }, files: 3, noResult: [], failed: [] });
  put('test-results/quality.json', { limits: { complexity: 20, fileLines: 800 }, sourceFiles: 5, files: { 'a.ts': { lines: 900, complexFunctions: 1 } }, duplication: { percent: 1.7 }, polling: {} });
  put('test-results/performance.json', { dashboard_ms: 800, js_initial_gzip_kb: 120, api_requests_load_and_settle: 9, backend_startup_ms: 1500 });
  put('coverage/backend/summary.json', { project: 'backend', lines: 56, functions: 64, branches: 66 });
  if (health) put('dependency-health/dependency-health.json', { status: 'WARNING', checked: 64, findings: [{ level: 'WARNING', project: 'backend', package: 'x@1.0.0', scope: 'runtime', what: 'no release since 2016-01-27' }], node: { what: 'Node.js 22 reaches end of life' } });
  for (let i = 0; i < sboms; i++) put(`sbom-${i}/sbom-${i}.cdx.json`, { bomFormat: 'CycloneDX' });
  return dir;
}

const ctx = (over = {}) => ({ jobs: allJobs(), event: 'schedule', repository: 'o/r', sha: 'abc', version: '1.0.0', date: '2026-12-19', tools: { gitleaks: '8.30.1' }, tracked: ['backend/src/a.ts', '.oss-scanner/Dockerfile'], ...over });

test('conclusions map to states; only success is PASS', () => {
  assert.equal(stateOf('success'), 'PASS');
  assert.equal(stateOf('failure'), 'FAIL');
  for (const c of ['skipped', 'cancelled', null, 'neutral']) assert.equal(stateOf(c), 'NOT RUN');
  assert.equal(worst(['PASS', 'WARNING', 'NOT RUN']), 'NOT RUN');
  assert.equal(worst(['PASS', 'UNAVAILABLE', 'FAIL']), 'FAIL');
  assert.equal(worst([]), 'UNAVAILABLE');
});

test('a step that never ran in a job that passed is UNAVAILABLE, and a missing job is too', () => {
  const jobs = [ok('x / npm audit (backend)', ['Audit'])];
  assert.equal(fromJobs(jobs, /npm audit/, 'OSV-Scanner').state, 'UNAVAILABLE');
  assert.equal(fromJobs(jobs, /CodeQL/).state, 'UNAVAILABLE');
  jobs.push({ name: 'x / npm audit (agent)', conclusion: 'failure', steps: [{ name: 'OSV-Scanner', conclusion: 'failure' }] });
  assert.equal(fromJobs(jobs, /npm audit/, 'OSV-Scanner').state, 'FAIL');
});

test('a complete weekly run: dependency warnings make it WARNING; ExploitHound is NOT RUN without deciding the result', () => {
  const dir = artifacts();
  try {
    const r = buildReport({ ...ctx(), artifacts: dir });
    const by = Object.fromEntries(r.checks.map((c) => [c.check, c]));
    assert.equal(by['Regression, security and end-to-end tests'].state, 'PASS');
    assert.match(by['Regression, security and end-to-end tests'].detail, /9 passed, 0 failed, 1 skipped/);
    assert.equal(by['Dependency review (pull requests only)'].state, 'NOT APPLICABLE');
    assert.equal(by['Software bill of materials (CycloneDX)'].state, 'PASS');
    assert.equal(by['Container images (Trivy image scan, Hadolint)'].state, 'NOT APPLICABLE');
    assert.equal(by['ExploitHound repository scan'].state, 'NOT RUN');
    assert.equal(by['Build and tests on the oldest supported Node.js'].state, 'PASS');
    // The primary job alone feeds the build, coverage and quality rows; the Node.js 22 one has its own.
    assert.match(by['Build, type checks (tsc) and lint'].detail, /^build-and-test \/ Build and test: PASS$/);
    assert.equal(r.overall, 'WARNING');
    assert.match(markdown(r), /\| Dependencies \| Deprecated, outdated and unsupported components \| \*\*WARNING\*\* \|/);
    assert.equal(r.counts.PASS + r.counts.WARNING + r.counts['NOT RUN'] + r.counts['NOT APPLICABLE'] + r.counts.UNAVAILABLE + r.counts.FAIL, r.checks.length);
  } finally { rmSync(dir, { recursive: true }); }
});

test('missing results are never PASS: no test totals, too few SBOMs, a cancelled scan', () => {
  const dir = artifacts({ tests: false, sboms: 2 });
  try {
    const jobs = allJobs();
    jobs.find((j) => /Gitleaks/.test(j.name)).conclusion = 'cancelled';
    jobs.find((j) => /Node\.js 22/.test(j.name)).conclusion = 'cancelled';
    const r = buildReport({ ...ctx({ jobs }), artifacts: dir });
    const by = Object.fromEntries(r.checks.map((c) => [c.check, c.state]));
    assert.equal(by['Regression, security and end-to-end tests'], 'UNAVAILABLE');
    assert.equal(by['Software bill of materials (CycloneDX)'], 'UNAVAILABLE');
    assert.equal(by['Secret scanning (Gitleaks, full history)'], 'NOT RUN');
    assert.equal(by['Build and tests on the oldest supported Node.js'], 'NOT RUN');
    assert.equal(r.overall, 'UNAVAILABLE');
    assert.ok(r.notRun.some((n) => n.startsWith('Secret scanning')));
  } finally { rmSync(dir, { recursive: true }); }
});

test('a language with files but no scanner is NOT RUN, not NOT APPLICABLE', () => {
  const n = notApplicable(['tools/x.py', 'Dockerfile']);
  assert.equal(n.find((x) => x.check.startsWith('Python')).state, 'UNAVAILABLE');
  assert.equal(n.find((x) => x.check.startsWith('Container')).state, 'NOT RUN');
  assert.equal(n.find((x) => x.check.startsWith('Go')).state, 'NOT APPLICABLE');
});

test('Python evidence is required only when Python files exist and is never assumed successful', () => {
  const state = (tracked, jobs) => notApplicable(tracked, jobs).find((x) => x.check === 'Python (CodeQL)').state;
  assert.equal(state([], []), 'NOT APPLICABLE');
  assert.equal(state(['.github/connect-sdk-candidate.py'], []), 'UNAVAILABLE');
  assert.equal(state(['.github/connect-sdk-candidate.py'], [ok('security / CodeQL (python)')]), 'PASS');
  assert.equal(state(['.github/connect-sdk-candidate.py'], [{ name: 'CodeQL (python)', conclusion: 'failure' }]), 'FAIL');
  assert.equal(state(['.github/connect-sdk-candidate.py'], [{ name: 'CodeQL (python)', conclusion: 'cancelled' }]), 'NOT RUN');
});

test('tool versions come from the workflows', () => {
  const t = toolVersions(['    env:\n      GITLEAKS_VERSION: 8.30.1\n      - uses: github/codeql-action/init@819595899d1cfe1cc8699600736abce75d59edb3 # v4.39.6\n']);
  assert.deepEqual(t, { gitleaks: '8.30.1', 'github/codeql-action': 'v4.39.6' });
});

test('performance figures alone are not a pass, and a passing job without its results is UNAVAILABLE', () => {
  const dir = artifacts({ health: false });
  try {
    const summary = join(dir, 'test-results/summary.json');
    writeFileSync(summary, JSON.stringify({ total: { tests: 3, pass: 2, fail: 1, cancelled: 0, skipped: 0, todo: 0 }, files: 2, noResult: [], failed: ['frontend/performance.test.mjs'] }));
    const by = Object.fromEntries(buildReport({ ...ctx(), artifacts: dir }).checks.map((c) => [c.check, c.state]));
    assert.equal(by['Dashboard load, API requests and backend startup (browser test)'], 'FAIL');
    assert.equal(by['Regression, security and end-to-end tests'], 'FAIL');
    assert.equal(by['Deprecated, outdated and unsupported components'], 'UNAVAILABLE', 'the job passed but left no results');
  } finally { rmSync(dir, { recursive: true }); }
});

test('the command line writes the JSON and Markdown report and exits 1 unless every applicable check completed', async () => {
  const { main } = await import('./audit-report.mjs');
  const { readFileSync } = await import('node:fs');
  const dir = artifacts();
  try {
    const jobsFile = join(dir, 'jobs.json');
    writeFileSync(jobsFile, JSON.stringify({ jobs: allJobs() }));
    const out = join(dir, 'out');
    const env = { GITHUB_EVENT_NAME: 'schedule', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'abc', GITHUB_STEP_SUMMARY: join(dir, 'step.md') };
    const r = main(['--jobs', jobsFile, '--artifacts', dir, '--out', out], { env, log: () => {}, tracked: ['backend/src/a.ts', '.github/connect-sdk-candidate.py'] });
    assert.equal(r.report.overall, 'WARNING');
    assert.equal(r.code, 0);
    const json = JSON.parse(readFileSync(join(out, 'audit-report.json'), 'utf8'));
    assert.equal(json.commit, 'abc');
    assert.match(json.version, /^\d+\.\d+\.\d+$/);
    assert.ok(json.tools.gitleaks && json.tools.node && json.tools.npm, 'tool versions recorded');
    assert.match(readFileSync(join(out, 'audit-report.md'), 'utf8'), /# Weekly audit report: o\/r/);
    assert.match(readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'), /overall: \*\*WARNING\*\*/);
    writeFileSync(jobsFile, JSON.stringify({ jobs: allJobs().filter((j) => !/actionlint/.test(j.name)) }));
    assert.equal(main(['--jobs', jobsFile, '--artifacts', dir, '--out', out], { env: {}, log: () => {}, tracked: ['backend/src/a.ts', '.github/connect-sdk-candidate.py'] }).code, 1, 'a missing job is UNAVAILABLE');
  } finally { rmSync(dir, { recursive: true }); }
});

test('report cells escape backslashes and pipes', () => {
  const r = { repository: 'o/r', version: '1', commit: 'c', date: 'd', event: 'e', overall: 'PASS', counts: Object.fromEntries(['PASS', 'FAIL', 'WARNING', 'NOT RUN', 'NOT APPLICABLE', 'UNAVAILABLE'].map((s) => [s, 0])),
    checks: [{ area: 'A', check: 'c', state: 'PASS', detail: 'x|y \\| z' }], tools: {}, notRun: [], limitations: [] };
  assert.match(markdown(r), /\| x\\\|y \\\\\\\| z \|/);
});
