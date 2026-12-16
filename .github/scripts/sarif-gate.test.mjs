// node .github/scripts/sarif-gate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSarif, blocking, validateExceptions, applyExceptions, applyBaseline, toBaseline, GateError } from './sarif-gate.mjs';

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
