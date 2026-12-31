// node --test scripts/trust.test.mjs
// The public security evidence: the contract, the overlay of live results, ageing, and the drift checks. Offline.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { ageCheck, overlayRun, problemsOf } from './trust/contract.mjs';
import { brokenLinks, digest, outsideAddresses, unreviewed, wrongDefaults } from './trust/drift.mjs';
import { buildDocument, check, generate, live } from './trust.mjs';

const FIXTURE = JSON.parse(readFileSync(new URL('../security/fixtures/trust-synthetic.json', import.meta.url), 'utf8'));
const REPO = FIXTURE.repo;
const NOW = Date.parse('2026-01-10T00:00:00Z');
const copy = () => structuredClone(FIXTURE);
const problems = (doc, now = NOW) => problemsOf(doc, { repo: REPO, now });
const work = mkdtempSync(join(tmpdir(), 'st0r-trust-'));
after(() => rmSync(work, { recursive: true, force: true }));

test('the synthetic fixture follows the contract and is plainly not real', () => {
  assert.deepEqual(problems(copy()), []);
  assert.equal(REPO, 'example-org/example-product');
});

test('the contract refuses wrong types, values, dates, hosts, ids and keys', () => {
  const cases = [
    [(d) => { d.schemaVersion = '1'; }, /schemaVersion/], [(d) => { d.repo = 'someone/else'; }, /repo must be/],
    [(d) => { delete d.connections; }, /connections must be an array/], [(d) => { d.extra = 1; }, /extra is not part/],
    [(d) => { d.policyUrl = 'http://github.com/x'; }, /policyUrl must be a plain https/],
    [(d) => { d.claims[0].status = 'Verified'; }, /status must be one of/], [(d) => { d.claims[0].defaultState = true; }, /defaultState/],
    [(d) => { d.claims[0].reviewedAt = '2026-01-01'; }, /reviewedAt must be a UTC/], [(d) => { d.claims[0].reviewedAt = '2026-01-11T00:00:00Z'; }, /in the future/],
    [(d) => { d.claims[0].commit = 'abc1234'; }, /full commit/], [(d) => { d.claims[0].limitations = ''; }, /limitations/],
    [(d) => { d.claims[0].evidence = ['https://evil.example/x']; }, /not a known evidence host/],
    [(d) => { d.claims[0].evidence = [`https://github.com/other/repo/blob/${d.claims[0].commit}/x`]; }, /another repository/],
    [(d) => { d.claims[0].evidence = [`https://github.com/${REPO}/blob/main/x`]; }, /full commit, not a branch/],
    [(d) => { d.claims[0].evidence = [`https://github.com/${REPO}/blob/${'b'.repeat(40)}/x`]; }, /another commit/],
    [(d) => { d.claims.push({ ...d.claims[0] }); }, /same id/], [(d) => { d.connections[0].enabledByDefault = 'yes'; }, /enabledByDefault/],
    [(d) => { d.checks[0].result = 'green'; }, /result must be one of/], [(d) => { d.artifacts[0].sha256 = 'abc'; }, /SHA-256/],
    [(d) => { d.claims[0].note = 'x'; }, /note is not part/], [(d) => { d.checks[0].runUrl = 'https://user:secret@github.com/x'; }, /plain https/],
  ];
  for (const [change, expected] of cases) {
    const doc = copy();
    change(doc);
    assert.match(problems(doc).join('\n'), expected);
  }
  assert.deepEqual(problemsOf(null), ['the document must be an object']);
});

test('nothing is verified without evidence, an exact commit, a date and a passed result', () => {
  for (const [key, value, expected] of [['evidence', [], /without evidence/], ['commit', null, /without a commit/], ['reviewedAt', null, /without a review date/]]) {
    const doc = copy();
    doc.claims[0][key] = value;
    assert.match(problems(doc).join('\n'), expected);
  }
  for (const result of ['fail', 'skipped', 'cancelled', 'unavailable', 'pending']) {
    const doc = copy();
    doc.checks[0].result = result;
    assert.match(problems(doc).join('\n'), /verified but its result/, result);
  }
  const doc = copy();
  doc.artifacts[0].sha256 = null;
  assert.match(problems(doc).join('\n'), /without a digest/);
});

const RUN = { repository: REPO, path: '.github/workflows/ci.yml', event: 'push', head_sha: 'a'.repeat(40), scope: FIXTURE.checks[0].scope, status: 'completed', conclusion: 'success', html_url: `https://github.com/${REPO}/actions/runs/2`, updated_at: '2026-01-09T00:00:00Z' };
const EXPECTED = { repository: REPO, workflow: '.github/workflows/ci.yml', event: 'push' };

test('a live result counts only for the same repository, workflow, event, scope and commit', () => {
  const before = copy().checks[0];
  assert.equal(overlayRun(before, EXPECTED, RUN).runUrl, RUN.html_url);
  for (const other of [{ repository: 'fork/x' }, { path: '.github/workflows/other.yml' }, { event: 'pull_request' }, { head_sha: 'c'.repeat(40) }, { scope: 'something else' }, { status: 'in_progress' }]) {
    assert.deepEqual(overlayRun(before, EXPECTED, { ...RUN, ...other }), before, JSON.stringify(other));
  }
  for (const [conclusion, result, status] of [['failure', 'fail', 'failed'], ['cancelled', 'cancelled', 'unknown'], ['skipped', 'skipped', 'unknown'], ['neutral', 'unavailable', 'unknown'], ['timed_out', 'fail', 'failed']]) {
    const now = overlayRun(before, EXPECTED, { ...RUN, conclusion });
    assert.deepEqual([now.result, now.status], [result, status], conclusion);
  }
});

test('an old result keeps its date and result but is no longer verified', () => {
  const at = Date.parse(FIXTURE.checks[0].reviewedAt);
  assert.equal(ageCheck(copy().checks[0], 48, at + 48 * 3_600_000).status, 'verified');
  const old = ageCheck(copy().checks[0], 48, at + 49 * 3_600_000);
  assert.deepEqual([old.status, old.result, old.reviewedAt], ['stale', 'pass', FIXTURE.checks[0].reviewedAt]);
  assert.match(old.limitations, /Last known result/);
  assert.deepEqual(problems({ ...copy(), checks: [old] }), []);
});

// ── A small repository of its own ──
const root = join(work, 'repo');
const put = (file, body) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), body); };
const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }).trim();
const GUARD = 'export const LIMIT = 10;\nexport function guard() {}\n';
put('backend/src/guard.ts', GUARD);
put('backend/src/send.ts', "const r = await fetch('https://api.vendor.com/x');\n");
put('backend/tests/guard.test.mjs', '');
put('.github/workflows/ci.yml', '');
git('init', '-q'); git('add', '.'); git('commit', '-qm', 'x');
const commit = git('rev-parse', 'HEAD');
const inputs = {
  repo: REPO, policyUrl: null, reportUrl: null, updated: '2026-01-01T00:00:00Z', release: { version: '1.0.0', commit, published: '2026-01-01' },
  claims: [{ id: 'guard', title: 'Guarded', summary: 'S', defaultState: 'on', setup: 'None', method: 'Tests', status: 'verified', limitations: 'L', released: true, reviewedAt: '2026-01-01T00:00:00Z',
    sources: [{ file: 'backend/src/guard.ts', text: 'function guard' }], tests: ['guard'], run: '1', watch: ['backend/src/guard.ts'], defaults: [{ file: 'backend/src/guard.ts', text: 'LIMIT = 10' }], ownerRole: 'O', retest: 'R' }],
  checks: [{ id: 'ci', name: 'CI', scope: 'All', workflow: 'ci.yml', event: 'push', run: '1', commit, version: '1.0.0', reviewedAt: '2026-01-01T00:00:00Z', result: 'pass', limitations: 'L', enforced: 'E', cadenceHours: 48 }],
  connections: [{ id: 'vendor', component: 'Backend', destination: 'api.vendor.com', port: '443', purpose: 'P', trigger: 'T', data: 'D', enabledByDefault: false, disable: 'X', offlineImpact: 'O', need: 'optional', status: 'partial', limitations: 'L',
    sources: [{ file: 'backend/src/send.ts' }], thirdParty: 'V', group: 'St0r server' }],
  artifacts: [], advisories: [{ id: 'GHSA-x', severity: 'low', published: '2026-01-01', fixedIn: '1.0.0' }],
  hosts: { 'api.vendor.com': 'vendor' }, callers: { 'backend/src/send.ts': ['vendor'] }, reviewed: [{ file: 'backend/src/guard.ts', sha256: digest(GUARD) }],
};
const DOCS = ['docs/security/claims.md'];
const at = { documents: DOCS, now: NOW };

test('generated files are complete and current, and evidence names the exact line and commit', () => {
  assert.equal(check(root, inputs, at).length, 5, 'four missing files, and the link check that needs one of them');
  for (const [f, body] of Object.entries(generate(root, inputs).files)) put(f, body);
  put('docs/security/release-verification.md', '');
  assert.deepEqual(check(root, inputs, at), []);
  assert.equal(buildDocument(root, inputs).claims[0].evidence[0], `https://github.com/${REPO}/blob/${commit}/backend/src/guard.ts#L2`);
  assert.match(check(root, { ...inputs, claims: [{ ...inputs.claims[0], summary: 'Edited' }] }, at).join('\n'), /trust-v1\.json is out of date/);
  assert.match(check(root, { ...inputs, claims: [{ ...inputs.claims[0], sources: [{ file: 'backend/src/guard.ts', text: 'gone' }] }] }, at)[0], /"gone" is not in backend\/src\/guard\.ts/);
  assert.match(check(root, { ...inputs, claims: [{ ...inputs.claims[0], tests: ['none'] }] }, at)[0], /none\.test\.mjs does not exist/);
});

test('changed enforcement code and changed defaults need a new review', () => {
  put('backend/src/guard.ts', GUARD.replace('10', '99'));
  assert.match(unreviewed(root, inputs).join(), /guard\.ts changed since these claims were reviewed: guard/);
  assert.match(wrongDefaults(root, inputs).join(), /no longer contains "LIMIT = 10"/);
  put('backend/src/guard.ts', GUARD);
  assert.deepEqual([...unreviewed(root, inputs), ...wrongDefaults(root, inputs)], []);
});

test('a new outside address or a new place that connects is refused until it is listed', () => {
  const files = ['backend/src/send.ts', 'backend/src/new.ts', 'frontend/src/a.tsx', 'backend/tests/guard.test.mjs'];
  put('backend/src/new.ts', "spawn('ssh', []);\n// https://docs.example.com is reserved for examples\n");
  put('frontend/src/a.tsx', "fetch('/api/x'); const cdn = 'https://cdn.tracker.io/a.js';\n");
  const found = outsideAddresses(root, files, inputs);
  assert.equal(found.length, 2, found.join('\n'));
  assert.match(found.join('\n'), /new\.ts opens connections/);
  assert.match(found.join('\n'), /a\.tsx names cdn\.tracker\.io/);
  assert.match(outsideAddresses(root, ['backend/src/send.ts'], { ...inputs, hosts: { ...inputs.hosts, 'old.vendor.com': 'nope' } }).join('\n'), /no longer names[\s\S]*unknown connection nope/);
  rmSync(join(root, 'backend/src/new.ts'));
  rmSync(join(root, 'frontend'), { recursive: true });
});

test('broken links and missing headings are found', () => {
  put('docs/a.md', '# A\n[ok](b.md#two-words) [web](https://example.com) [gone](c.md) [head](b.md#three) [self](#a)\n');
  put('docs/b.md', '# B\n## Two *words*\n');
  assert.deepEqual(brokenLinks(root, ['docs/a.md']), ['docs/a.md links to c.md, which does not exist', 'docs/a.md links to b.md#three, but there is no such heading']);
});

test('the daily refresh: new runs, a newer release, and an outage', async () => {
  const run = { ...RUN, head_sha: commit, repository: { full_name: REPO }, html_url: `https://github.com/${REPO}/actions/runs/9` };
  const get = (tag, r = run) => async (path) => (path === 'releases/latest' ? { tag_name: tag } : { workflow_runs: [r] });
  const doc = buildDocument(root, inputs);
  const good = await live(doc, inputs, { get: get('v1.0.0'), now: NOW });
  assert.deepEqual(good.problems, []);
  assert.deepEqual([good.doc.checks[0].status, good.doc.checks[0].runUrl], ['verified', run.html_url]);
  assert.deepEqual(problems(good.doc), []);

  const failed = await live(doc, inputs, { get: get('v1.0.0', { ...run, conclusion: 'failure' }), now: NOW });
  assert.equal(failed.doc.checks[0].status, 'failed');

  const newer = await live(doc, inputs, { get: get('v1.1.0'), now: NOW });
  assert.equal(newer.doc.claims[0].status, 'stale');
  assert.match(newer.problems.join(), /v1\.1\.0 is released, but the evidence is of v1\.0\.0/);

  const down = await live(doc, inputs, { get: async () => { throw new Error('GitHub answered HTTP 503'); }, now: NOW });
  assert.deepEqual([down.doc.checks[0].status, down.doc.checks[0].reviewedAt, down.doc.claims[0].status], ['stale', '2026-01-01T00:00:00Z', 'verified']);
  assert.equal(down.problems.length, 2);

  const foreign = await live(doc, inputs, { get: get('v1.0.0', { ...run, repository: { full_name: 'fork/x' } }), now: NOW });
  assert.equal(foreign.doc.checks[0].runUrl, doc.checks[0].runUrl, 'a run of another repository is not used');
});

test('the daily refresh asks only for the workflows named in the script', async () => {
  const asked = [];
  const get = async (path) => { asked.push(path); return path === 'releases/latest' ? { tag_name: 'v1.0.0' } : { workflow_runs: [] }; };
  const odd = { ...inputs, checks: [{ ...inputs.checks[0], workflow: '../../../user/repos?x=.yml' }] };
  const { problems: found } = await live(buildDocument(root, inputs), odd, { get, now: NOW });
  assert.match(found.join(), /is not a known workflow/);
  assert.deepEqual(asked, ['releases/latest']);
  const real = JSON.parse(readFileSync(new URL('../security/trust-inputs.json', import.meta.url), 'utf8'));
  const { problems: own } = await live({ checks: real.checks.map((c) => ({ ...c, status: 'unknown' })), claims: [] }, real, { get, now: NOW });
  assert.doesNotMatch(own.join(), /not a known workflow/);
});

test('text cannot break out of a table cell', () => {
  const odd = { ...inputs, claims: [{ ...inputs.claims[0], limitations: 'a|b\\\\|c\nd' }] };
  assert.ok(generate(root, odd).files['docs/security/claims.md'].includes('| a\\|b\\\\\\\\\\|c d |'));
});

test('the repository\'s own evidence holds no address, account or token', () => {
  const body = readFileSync(new URL('../security/trust-v1.json', import.meta.url), 'utf8') + readFileSync(new URL('../security/trust-inputs.json', import.meta.url), 'utf8');
  assert.doesNotMatch(body, /\b(?!127\.)\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
  assert.doesNotMatch(body, /[\w.]+@[\w-]+\.\w+|gh[pousr]_\w{20}|BEGIN [A-Z ]*PRIVATE KEY/);
});
