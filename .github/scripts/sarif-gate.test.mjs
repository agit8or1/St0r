// node .github/scripts/sarif-gate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSarif, blocking, validateExceptions, applyExceptions, applyBaseline, toBaseline, GateError, main } from './sarif-gate.mjs';

const codeql = (results, rules) => ({ runs: [{ tool: { driver: { name: 'CodeQL', rules } }, results }] });
const loc = (uri, line = 3) => [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: line } } }];
const RULES = [
  { id: 'js/sql-injection', properties: { 'security-severity': '8.8', precision: 'high' } },
  { id: 'js/unused-local', properties: { precision: 'very-high' }, defaultConfiguration: { level: 'note' } },
  { id: 'js/medium', properties: { 'security-severity': '5.0', precision: 'high' }, defaultConfiguration: { level: 'warning' } },
  { id: 'js/precise-error', properties: { precision: 'high' }, defaultConfiguration: { level: 'error' } },
  { id: 'js/imprecise-error', properties: { 'security-severity': '9.0', precision: 'medium' }, defaultConfiguration: { level: 'error' } },
];
const sarif = (doc) => [{ file: 'x.sarif', doc }];

test('only high severity with high precision counts; notes, medium severity and imprecise rules do not', () => {
  const found = blocking(sarif(codeql([
    { ruleId: 'js/sql-injection', ruleIndex: 0, locations: loc('backend/src/a.ts'), message: { text: 'SQL built from user input' } },
    { ruleId: 'js/unused-local', locations: loc('b.ts') },
    { ruleId: 'js/medium', locations: loc('c.ts') },
    { ruleId: 'js/precise-error', locations: loc('d.ts') },
    { ruleId: 'js/imprecise-error', locations: loc('e.ts') },
  ], RULES)));
  assert.deepEqual(found.map((f) => f.ruleId), ['js/sql-injection']);
  assert.equal(found[0].file, 'backend/src/a.ts');
  assert.equal(found[0].severity, 8.8);
});

test('suppressed results do not block; every Gitleaks result does', () => {
  assert.equal(blocking(sarif(codeql([{ ruleId: 'js/sql-injection', locations: loc('a.ts'), suppressions: [{ kind: 'inSource' }] }], RULES))).length, 0);
  const gl = { runs: [{ tool: { driver: { name: 'gitleaks', rules: [{ id: 'generic-api-key' }] } }, results: [{ ruleId: 'generic-api-key', locations: loc('x.env') }] }] };
  assert.equal(blocking(sarif(gl)).length, 1);
});

test('exceptions must name one finding (rule, file, fingerprint), with a reason, an owner and an unexpired date', () => {
  const ok = { ruleId: 'js/sql-injection', file: 'backend/src/a.ts', fingerprint: 'abc:1', reason: 'parameterised further down; false positive', owner: 'maintainers', expires: '2099-01-01' };
  assert.deepEqual(validateExceptions([ok]), []);
  assert.equal(validateExceptions([{ ...ok, file: 'backend/src/' }]).length, 1);
  assert.equal(validateExceptions([{ ...ok, file: 'backend/**/*.ts' }]).length, 1);
  assert.equal(validateExceptions([{ ...ok, ruleId: '' }]).length, 1);
  assert.equal(validateExceptions([{ ...ok, reason: 'fp' }]).length, 1);
  assert.match(validateExceptions([{ ...ok, owner: undefined }])[0], /needs an owner/, 'SEC-16');
  assert.match(validateExceptions([{ ...ok, owner: ' ' }])[0], /needs an owner/);
  assert.match(validateExceptions([{ ...ok, expires: '2020-01-01' }])[0], /expired/);
  assert.match(validateExceptions([{ ...ok, fingerprint: undefined }])[0], /fingerprint/, 'no whole-file exceptions');
  const found = [
    { ruleId: 'js/sql-injection', file: 'backend/src/a.ts', fingerprint: 'abc:1' },
    { ruleId: 'js/sql-injection', file: 'backend/src/a.ts', fingerprint: 'def:1' },
    { ruleId: 'js/sql-injection', file: 'backend/src/b.ts', fingerprint: 'abc:1' },
  ];
  assert.deepEqual(applyExceptions(found, [ok]).map((f) => `${f.file} ${f.fingerprint}`),
    ['backend/src/a.ts def:1', 'backend/src/b.ts abc:1'], 'a new finding in the same file still blocks');
});

test('missing, unreadable or empty reports are errors, not a clean result', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sarif-gate-'));
  try {
    assert.throws(() => loadSarif([dir]), GateError);
    writeFileSync(join(dir, 'a.sarif'), 'not json');
    assert.throws(() => loadSarif([dir]), /not JSON/);
    writeFileSync(join(dir, 'a.sarif'), JSON.stringify({ runs: [] }));
    assert.throws(() => loadSarif([dir]), /no runs/);
    writeFileSync(join(dir, 'a.sarif'), JSON.stringify(codeql([], RULES)));
    assert.equal(loadSarif([dir]).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the baseline holds back existing findings by fingerprint; new ones, moved ones and secrets still block', () => {
  const f = (ruleId, file, fingerprint, tool = 'CodeQL') => ({ tool, ruleId, file, fingerprint, line: 1 });
  const old = f('js/path-injection', 'a.ts', 'abc:1');
  const baseline = toBaseline([old, f('generic-api-key', 'x.env', 'line:3', 'gitleaks'), f('js/xss', 'gone.tsx', 'zzz:1')]);
  assert.equal(baseline.length, 2, 'secrets are never baselined');
  const now = [old, f('js/path-injection', 'a.ts', 'def:1'), f('js/path-injection', 'b.ts', 'abc:1'), f('generic-api-key', 'x.env', 'line:3', 'gitleaks')];
  const { fresh, baselined, fixed } = applyBaseline(now, baseline);
  assert.deepEqual(baselined, [old]);
  assert.equal(fresh.length, 3, 'another line, another file and the secret are new');
  assert.deepEqual(fixed.map((b) => b.file), ['gone.tsx']);
});

test('results carry CodeQL line fingerprints', () => {
  const found = blocking(sarif(codeql([
    { ruleId: 'js/sql-injection', locations: loc('a.ts', 9), partialFingerprints: { primaryLocationLineHash: '5a9a:1' } },
    { ruleId: 'js/sql-injection', locations: loc('a.ts', 12) },
  ], RULES)));
  assert.deepEqual(found.map((x) => x.fingerprint), ['5a9a:1', 'line:12']);
});

test('the committed baseline is well formed and only lists single findings', async () => {
  const { readFileSync } = await import('node:fs');
  const b = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'code-scanning-baseline.json'), 'utf8'));
  for (const e of b.findings) {
    assert.ok(e.ruleId && e.file && e.fingerprint, JSON.stringify(e));
    assert.ok(!/[*?]/.test(e.file) && !e.file.endsWith('/'), e.file);
  }
  const keys = b.findings.map((e) => `${e.ruleId}|${e.file}|${e.fingerprint}`);
  assert.equal(new Set(keys).size, keys.length, 'no duplicates');
});

test('the committed exceptions are valid single findings', async () => {
  const { readFileSync } = await import('node:fs');
  const doc = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'code-scanning-exceptions.json'), 'utf8'));
  assert.deepEqual(validateExceptions(doc.exceptions), []);
  const keys = doc.exceptions.map((e) => `${e.ruleId}|${e.file}|${e.fingerprint}`);
  assert.equal(new Set(keys).size, keys.length, 'no duplicates');
});

// The command line, run in-process against a throwaway repository root (its exceptions file) and reports.
function cli(args, { exceptions = null, reports = {}, baseline = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sarif-cli-'));
  try {
    mkdirSync(join(dir, '.github'));
    mkdirSync(join(dir, 'reports'));
    if (exceptions) writeFileSync(join(dir, '.github/code-scanning-exceptions.json'), JSON.stringify({ exceptions }));
    for (const [name, doc] of Object.entries(reports)) writeFileSync(join(dir, 'reports', name), typeof doc === 'string' ? doc : JSON.stringify(doc));
    if (baseline) writeFileSync(join(dir, 'baseline.json'), JSON.stringify(baseline));
    const lines = [];
    const summaryFile = join(dir, 'summary.md');
    const resolved = args.map((a) => a.replace('$DIR', dir));
    const code = main(resolved, { root: dir, log: (l) => lines.push(l), summaryFile });
    const read = (p) => { try { return readFileSync(join(dir, p), 'utf8'); } catch { return null; } };
    return { code, out: lines.join('\n'), summary: read('summary.md'), baseline: read('baseline.json') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const sqli = (fp = 'abc:1') => ({ ruleId: 'js/sql-injection', locations: loc('backend/src/a.ts', 7), message: { text: 'SQL built from input' }, partialFingerprints: { primaryLocationLineHash: fp } });
const exception = { ruleId: 'js/sql-injection', file: 'backend/src/a.ts', fingerprint: 'abc:1', reason: 'parameterised further down; false positive', owner: 'maintainers', expires: '2099-01-01' };

test('cli: a clean report passes and says so in the job summary', () => {
  const r = cli(['$DIR/reports'], { reports: { 'a.sarif': codeql([], RULES) } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.summary, /## CodeQL gate/);
  assert.match(r.summary, /No new high-confidence findings/);
});

test('cli: a new finding fails, with an annotation and a table row', () => {
  const r = cli(['$DIR/reports/a.sarif'], { reports: { 'a.sarif': codeql([sqli()], RULES) } });
  assert.equal(r.code, 1);
  assert.match(r.out, /::error file=backend\/src\/a\.ts,line=7,title=CodeQL js\/sql-injection::SQL built from input/);
  assert.match(r.summary, /\| CodeQL \| js\/sql-injection \| backend\/src\/a\.ts:7 \| 8\.8 \|/);
});

test('cli: an accepted exception passes; an invalid exception fails even with no findings', () => {
  const ok = cli(['$DIR/reports'], { exceptions: [exception], reports: { 'a.sarif': codeql([sqli()], RULES) } });
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.summary, /1 finding\(s\) accepted/);
  const bad = cli(['$DIR/reports'], { exceptions: [{ ...exception, owner: '' }], reports: { 'a.sarif': codeql([], RULES) } });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /::error title=Code scanning exceptions::exception 1: needs an owner/);
});

test('cli: baselined findings pass and fixed entries are reported; --write-baseline rewrites the file', () => {
  const baseline = { _comment: 'kept', findings: [{ ruleId: 'js/sql-injection', file: 'backend/src/a.ts', fingerprint: 'abc:1' }, { ruleId: 'js/x', file: 'gone.ts', fingerprint: 'z:1' }] };
  const r = cli(['--baseline', '$DIR/baseline.json', '$DIR/reports'], { baseline, reports: { 'a.sarif': codeql([sqli()], RULES) } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.summary, /1 existing finding\(s\) from the baseline are still open/);
  assert.match(r.summary, /1 baseline entry is no longer found/);
  const w = cli(['--baseline', '$DIR/baseline.json', '--write-baseline', '$DIR/reports'], { baseline, reports: { 'a.sarif': codeql([sqli('new:2')], RULES) } });
  assert.equal(w.code, 0, w.out);
  const written = JSON.parse(w.baseline);
  assert.equal(written._comment, 'kept');
  assert.deepEqual(written.findings, [{ ruleId: 'js/sql-injection', file: 'backend/src/a.ts', fingerprint: 'new:2' }]);
});

test('cli: a gate that cannot run never passes', () => {
  assert.equal(cli(['--write-baseline', '$DIR/reports'], { reports: { 'a.sarif': codeql([], RULES) } }).code, 2);
  const notJson = cli(['$DIR/reports'], { reports: { 'a.sarif': '{oops' } });
  assert.equal(notJson.code, 2);
  assert.match(notJson.out, /::error title=Code scanning gate::.*not JSON/);
  assert.equal(cli(['$DIR/reports'], { reports: { 'a.sarif': { runs: [] } } }).code, 2);
  assert.equal(cli(['$DIR/reports']).code, 2, 'no SARIF files');
});
