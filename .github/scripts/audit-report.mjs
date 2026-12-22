// Weekly audit report: node .github/scripts/audit-report.mjs --jobs <jobs.json> --artifacts <dir> --out <dir>
//
// Collects one run of weekly.yml into audit-report.json (machine-readable) and audit-report.md (also written to
// the job summary): repository, version, commit, date, every check with its state, the tools and their versions,
// test totals, coverage, code quality, dependency findings, performance figures, checks that did not run and the
// known limitations.
//
// <jobs.json> is the run's jobs from the GitHub API (GET /repos/{repo}/actions/runs/{id}/jobs), which gives the
// conclusion of every job and step, including those of the reusable workflows it called. <dir> holds the run's
// downloaded artifacts. Each check gets exactly one state:
//   PASS · FAIL · WARNING · NOT RUN (skipped, cancelled, or never reached) · NOT APPLICABLE · UNAVAILABLE (its
//   result is missing). A check is PASS only when it ran and succeeded; nothing else is ever reported as passed.
// Contents are counts, versions and package names only: no source, no secrets, no hosts.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STATES = ['PASS', 'FAIL', 'WARNING', 'NOT RUN', 'NOT APPLICABLE', 'UNAVAILABLE'];
const repo = resolve(import.meta.dirname, '..', '..');

/** The state of a GitHub job or step conclusion. */
export function stateOf(conclusion) {
  if (conclusion === 'success') return 'PASS';
  if (conclusion === 'failure' || conclusion === 'timed_out') return 'FAIL';
  return 'NOT RUN'; // skipped, cancelled, neutral, action_required, or null (never finished)
}

const findJobs = (jobs, pattern) => jobs.filter((j) => pattern.test(j.name));

/** One check from jobs whose name matches, optionally one step in each. Missing everywhere: UNAVAILABLE. */
export function fromJobs(jobs, pattern, step) {
  const matched = findJobs(jobs, pattern);
  if (!matched.length) return { state: 'UNAVAILABLE', detail: 'job not found in this run' };
  const parts = matched.map((j) => {
    if (!step) return { name: j.name, state: stateOf(j.conclusion) };
    const s = (j.steps || []).find((x) => x.name === step);
    return { name: j.name, state: s ? stateOf(s.conclusion) : stateOf(j.conclusion) === 'PASS' ? 'UNAVAILABLE' : 'NOT RUN' };
  });
  return { state: worst(parts.map((p) => p.state)), detail: parts.map((p) => `${p.name}: ${p.state}`).join('; ') };
}

/** Worst of several states: FAIL > UNAVAILABLE > NOT RUN > WARNING > PASS. NOT APPLICABLE only if all are. */
export function worst(states) {
  for (const s of ['FAIL', 'UNAVAILABLE', 'NOT RUN', 'WARNING', 'PASS']) if (states.includes(s)) return s;
  return states.length ? 'NOT APPLICABLE' : 'UNAVAILABLE';
}

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);

/** Find a file by name anywhere under dir (download-artifact puts each artifact in its own folder). */
function findFiles(dir, test) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).map(String).filter((f) => test(f)).map((f) => join(dir, f));
}

/** Tool versions pinned in the workflows (env *_VERSION and action tags) and the toolchain. */
export function toolVersions(workflowTexts) {
  const tools = {};
  for (const text of workflowTexts) {
    for (const m of text.matchAll(/^\s+([A-Z_]+)_VERSION:\s*([\w.-]+)/gm)) tools[m[1].toLowerCase().replace(/_/g, '-')] = m[2];
    for (const m of text.matchAll(/uses:\s*([\w.-]+\/[\w.-]+)(?:\/[\w./-]+)?@[0-9a-f]{40}\s*#\s*(v[\w.-]+)/g)) tools[m[1]] = m[2];
  }
  return Object.fromEntries(Object.entries(tools).sort(([a], [b]) => a.localeCompare(b)));
}

/** Languages and formats the repository has no scanner for: any tracked file of the kind makes it NOT RUN. */
export function notApplicable(tracked, jobs = []) {
  const kinds = [
    ['PHP (PHPStan, Composer audit)', /\.php$/],
    ['Go (go vet, govulncheck)', /\.go$/], ['Rust (Clippy, cargo-audit)', /\.rs$/],
    ['PowerShell (PSScriptAnalyzer)', /\.ps[md]?1$/],
    // .oss-scanner/Dockerfile builds an external scanner's sandbox; St0r ships no container image.
    ['Container images (Trivy image scan, Hadolint)', /(^|\/)(Dockerfile|Containerfile)[^/]*$|docker-compose/, /^\.oss-scanner\//],
  ];
  const pythonFiles = tracked.filter((f) => /\.py$/.test(f));
  const python = pythonFiles.length
    ? { check: 'Python (CodeQL)', ...fromJobs(jobs, /CodeQL \(python\)$/) }
    : { check: 'Python (CodeQL)', state: 'NOT APPLICABLE', detail: 'no Python files in the repository' };
  return [python, ...kinds.map(([name, re, ignore]) => {
    const files = tracked.filter((f) => re.test(f) && !(ignore && ignore.test(f)));
    return files.length
      ? { check: name, state: 'NOT RUN', detail: `no scanner configured, but ${files.length} file(s) exist: ${files.slice(0, 3).join(', ')}` }
      : { check: name, state: 'NOT APPLICABLE', detail: 'no such files in the repository' };
  })];
}

/** The run's downloaded artifacts (each in its own folder, as download-artifact leaves them). */
export function loadArtifacts(dir) {
  const one = (test) => readJson(findFiles(dir, test)[0] || '');
  return {
    tests: one((f) => f === 'test-results/summary.json'),
    quality: one((f) => f.endsWith('quality.json')),
    perf: one((f) => f.endsWith('performance.json')),
    health: one((f) => f.endsWith('dependency-health.json')),
    coverage: findFiles(dir, (f) => /^coverage\/[^/]+\/summary\.json$/.test(f)).map(readJson).filter(Boolean),
    sboms: findFiles(dir, (f) => f.endsWith('.cdx.json')),
  };
}

// A result file is missing: UNAVAILABLE if the job that writes it succeeded, otherwise that job's own state.
const missing = (jobState, detail) => ({ state: jobState === 'PASS' ? 'UNAVAILABLE' : jobState, detail });

function testsCheck(tests, jobs, build) {
  if (!tests) return missing(build.state, 'test totals missing');
  const t = tests.total;
  const broken = t.fail || t.cancelled || tests.noResult.length;
  return {
    state: broken ? 'FAIL' : fromJobs(jobs, /Build and test$/, 'Test').state,
    detail: `${t.pass} passed, ${t.fail} failed, ${t.skipped} skipped, ${t.cancelled} cancelled in ${tests.files} files`
      + (tests.noResult.length ? `; no result: ${tests.noResult.join(', ')}` : ''),
  };
}

function coverageCheck(coverage, jobs, build) {
  if (!coverage.length) return missing(build.state, 'coverage summaries missing');
  return { ...fromJobs(jobs, /Build and test$/, 'Coverage report'),
    detail: coverage.map((c) => `${c.project}: lines ${c.lines}%, functions ${c.functions}%, branches ${c.branches}%`).join('; ') };
}

function qualityCheck(q, jobs, build) {
  if (!q) return missing(build.state, 'quality measurements missing');
  const files = Object.values(q.files);
  return { ...fromJobs(jobs, /Build and test$/, 'Code quality'),
    detail: `duplicated code ${q.duplication.percent}%; ${files.reduce((n, f) => n + f.complexFunctions, 0)} functions above complexity ${q.limits.complexity}; `
      + `${files.filter((f) => f.lines > q.limits.fileLines).length} modules over ${q.limits.fileLines} lines` };
}

function sbomCheck(sboms, jobs) {
  const job = fromJobs(jobs, /npm audit \(/, 'Software bill of materials');
  return { state: sboms.length >= 4 ? job.state : worst([job.state, 'UNAVAILABLE']),
    detail: `${sboms.length} SBOM file(s): ${sboms.map((f) => f.split('/').pop()).join(', ')}` };
}

function healthCheck(health, jobs) {
  if (!health) return missing(fromJobs(jobs, /Dependency health$/).state, 'dependency health results missing');
  return { state: health.status, detail: `${health.checked} direct dependencies; ${health.findings.length} finding(s); ${health.node?.what || 'Node.js not checked'}` };
}

// The performance test writes its figures before it asserts the budgets, so the figures alone are not a pass.
function perfCheck(perf, tests, build) {
  if (!perf) return missing(build.state, 'performance measurements missing');
  const failed = !tests ? null : (tests.failed || []).includes('frontend/performance.test.mjs') || tests.noResult.includes('frontend/performance.test.mjs');
  return { state: failed === null ? 'UNAVAILABLE' : failed ? 'FAIL' : 'PASS',
    detail: `dashboard ${perf.dashboard_ms} ms, initial JS ${perf.js_initial_gzip_kb} KB gzip, ${perf.api_requests_load_and_settle} API requests while loading, `
      + `backend startup ${perf.backend_startup_ms ?? '–'} ms` };
}

/** Build the report. ctx: { jobs, artifacts (dir), event, repository, sha, version, date, tools, tracked }. */
export function buildReport(ctx) {
  const { jobs } = ctx;
  const a = loadArtifacts(ctx.artifacts);
  const checks = [];
  const add = (area, check, r) => checks.push({ area, check, ...r });
  const build = fromJobs(jobs, /Build and test$/);
  add('Build', 'Build, type checks (tsc) and lint', fromJobs(jobs, /Build and test$/, 'Lint'));
  add('Build', 'Frontend bundle budget', fromJobs(jobs, /Build and test$/, 'Bundle size'));
  add('Build', 'Build and tests on the oldest supported Node.js', fromJobs(jobs, /Build and test \(Node\.js \d+\)$/));
  add('Tests', 'Regression, security and end-to-end tests', testsCheck(a.tests, jobs, build));
  add('Tests', 'Code coverage (against the recorded floor)', coverageCheck(a.coverage, jobs, build));
  add('Code quality', 'Complexity, module size, duplication and polling (against the recorded baseline)', qualityCheck(a.quality, jobs, build));
  add('Security', 'CodeQL (JavaScript/TypeScript, security-extended)', fromJobs(jobs, /CodeQL \(javascript-typescript\)$/));
  add('Security', 'CodeQL (GitHub Actions workflows)', fromJobs(jobs, /CodeQL \(actions\)$/));
  add('Security', 'Secret scanning (Gitleaks, full history)', fromJobs(jobs, /Gitleaks/));
  add('Security', 'ShellCheck (shell scripts)', fromJobs(jobs, /ShellCheck$/));
  add('Security', 'Workflow validation (actionlint)', fromJobs(jobs, /actionlint$/));
  add('Dependencies', 'Dependency review (pull requests only)', ctx.event === 'pull_request' ? fromJobs(jobs, /Dependency review$/)
    : { state: 'NOT APPLICABLE', detail: 'compares a pull request with its base; this run has none' });
  add('Dependencies', 'npm audit (runtime, development and build dependencies)', fromJobs(jobs, /npm audit \(/, 'Audit'));
  add('Dependencies', 'OSV-Scanner (second advisory source)', fromJobs(jobs, /npm audit \(/, 'OSV-Scanner'));
  add('Dependencies', 'Licence policy', fromJobs(jobs, /npm audit \(/, 'Licences'));
  add('Dependencies', 'Lockfile integrity', fromJobs(jobs, /npm audit \(/, 'Verify lockfile'));
  add('Dependencies', 'Software bill of materials (CycloneDX)', sbomCheck(a.sboms, jobs));
  add('Dependencies', 'Deprecated, outdated and unsupported components', healthCheck(a.health, jobs));
  add('Performance', 'Dashboard load, API requests and backend startup (browser test)', perfCheck(a.perf, a.tests, build));
  for (const n of notApplicable(ctx.tracked, jobs)) add(n.check === 'Python (CodeQL)' ? 'Security' : 'Not covered by this stack', n.check, n);
  add('External', 'ExploitHound repository scan', { state: 'NOT RUN', detail: 'not configured for this repository; results are reported only with evidence' });

  const counts = Object.fromEntries(STATES.map((s) => [s, checks.filter((c) => c.state === s).length]));
  return {
    repository: ctx.repository, version: ctx.version, commit: ctx.sha, date: ctx.date, event: ctx.event,
    // ExploitHound runs outside this repository, so its row never decides the outcome; NOT APPLICABLE rows neither.
    overall: worst(checks.filter((c) => c.area !== 'External' && c.state !== 'NOT APPLICABLE').map((c) => c.state)),
    counts, checks, tools: ctx.tools, tests: a.tests, coverage: a.coverage,
    quality: a.quality && { duplication: a.quality.duplication.percent, files: a.quality.sourceFiles, polling: a.quality.polling },
    dependencyFindings: a.health?.findings || null, performance: a.perf,
    notRun: checks.filter((c) => ['NOT RUN', 'UNAVAILABLE'].includes(c.state)).map((c) => `${c.check}: ${c.detail}`),
    limitations: [
      'Frontend and agent code coverage is not measured (their tests run through Vite, a browser or a separate process).',
      'Deprecation is checked for direct dependencies only; transitive ones are covered by npm audit and OSV-Scanner advisories.',
      'Python is scanned with CodeQL when present; Ruff, Bandit and pip-audit are not configured. The Connect verifier uses only the Python standard library.',
      'Performance figures come from one run on a shared CI runner against a mock UrBackup and an empty database; compare trends, not single values.',
      'ExploitHound and the external daily and weekly reviews run outside this repository and are not part of this report.',
    ],
  };
}

export function markdown(r) {
  // A Markdown table cell: backslashes first, then pipes, so neither can end the cell early.
  const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  return [`# Weekly audit report: ${r.repository} ${r.version}`, '',
    `Commit \`${r.commit}\` · ${r.date} · trigger: ${r.event} · overall: **${r.overall}**`, '',
    STATES.map((s) => `${s}: ${r.counts[s]}`).join(' · '), '',
    '| Area | Check | State | Detail |', '|---|---|---|---|',
    ...r.checks.map((c) => `| ${c.area} | ${esc(c.check)} | **${c.state}** | ${esc(c.detail)} |`), '',
    '## Tools', '', Object.entries(r.tools).map(([k, v]) => `${k} ${v}`).join(' · '), '',
    ...(r.dependencyFindings?.length ? ['## Dependency findings', '', ...r.dependencyFindings.map((f) => `- ${f.level}: ${f.project} ${f.package} (${f.scope}): ${esc(f.what)}`), ''] : []),
    '## Did not run or no result', '', ...(r.notRun.length ? r.notRun.map((n) => `- ${esc(n)}`) : ['- none']), '',
    '## Limitations', '', ...r.limitations.map((l) => `- ${l}`), ''].join('\n');
}

/**
 * The command line: --jobs <jobs.json> --artifacts <dir> --out <dir>. Returns { report, code }: code 1 when the
 * review found a failure or could not complete a check (FAIL, UNAVAILABLE or NOT RUN overall), otherwise 0.
 */
export function main(argv, { env = process.env, log = console.log, tracked } = {}) {
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const jobs = JSON.parse(readFileSync(arg('--jobs'), 'utf8')).jobs;
  const out = arg('--out');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' });
  const wf = readdirSync(join(repo, '.github/workflows')).map((f) => readFileSync(join(repo, '.github/workflows', f), 'utf8'));
  const tools = { node: process.version.slice(1), npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(), ...toolVersions(wf) };
  const report = buildReport({
    jobs, artifacts: arg('--artifacts'), event: env.GITHUB_EVENT_NAME || 'manual',
    repository: env.GITHUB_REPOSITORY || 'local', sha: env.GITHUB_SHA || git('rev-parse', 'HEAD').trim(),
    version: readFileSync(join(repo, 'VERSION'), 'utf8').trim(), date: new Date().toISOString(), tools,
    tracked: tracked ?? git('ls-files').split('\n').filter(Boolean),
  });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'audit-report.json'), JSON.stringify(report, null, 2) + '\n');
  const text = markdown(report);
  writeFileSync(join(out, 'audit-report.md'), text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  log(text);
  return { report, code: ['FAIL', 'UNAVAILABLE', 'NOT RUN'].includes(report.overall) ? 1 : 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)).code);
