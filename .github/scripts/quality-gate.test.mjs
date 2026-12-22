// Tests for quality-gate.mjs: node .github/scripts/quality-gate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, duplication, parseEslint, projectFiles, measure, LIMITS } from './quality-gate.mjs';

const block = (tag) => Array.from({ length: 12 }, (_, i) => `const value${i} = compute('${tag}', ${i});`).join('\n');

test('duplication counts lines in a repeated block, not brackets, comments or imports', () => {
  const unique = Array.from({ length: 20 }, (_, i) => `let other${i} = ${i};`).join('\n');
  const files = new Map([
    ['a.ts', `import x from 'y';\n${block('same')}\n});\n// note\n${unique}`],
    ['b.ts', `${block('same')}\n}`],
  ]);
  const d = duplication(files);
  assert.equal(d.lines, 12 + 20 + 12);
  assert.equal(d.duplicated, 24);
  assert.equal(d.blocks[0].files, 'a.ts · b.ts');
  assert.equal(duplication(new Map([['a.ts', block('one')], ['b.ts', block('two')]])).duplicated, 0);
});

test('ESLint output becomes per-file counts; a parse failure is an error, not a clean file', () => {
  const counts = parseEslint([{ filePath: '/r/src/a.ts', messages: [
    { ruleId: 'complexity' }, { ruleId: 'complexity' }, { ruleId: 'max-lines-per-function' }, { ruleId: 'no-unused-vars' }] },
  { filePath: '/r/src/b.ts', messages: [] }], '/r');
  assert.deepEqual(counts, { 'src/a.ts': { complexFunctions: 2, longFunctions: 1 } });
  assert.throws(() => parseEslint([{ filePath: '/r/c.ts', messages: [{ fatal: true, message: 'Unexpected token' }] }], '/r'), /could not parse/);
});

test('source files exclude tests, build output, type declarations and vendored code', () => {
  const list = () => ['backend/src/a.ts', 'backend/src/tests/x.ts', 'backend/src/b.d.ts', 'backend/src/c.json',
    'backend/src/vendor/agit8or-connect/typescript/src/index.ts', ''].join('\n');
  assert.deepEqual(projectFiles({ name: 'backend', cwd: 'backend', src: ['src'] }, list), ['backend/src/a.ts']);
  const scripts = () => ['scripts/dev-status.mjs', 'scripts/dev-status.test.mjs', 'scripts/demo/x.mjs', '.github/scripts/g.mjs'].join('\n');
  assert.deepEqual(projectFiles({ name: 'scripts', cwd: '.', src: ['scripts', '.github/scripts'] }, scripts), ['scripts/dev-status.mjs', '.github/scripts/g.mjs']);
});

const base = {
  files: { 'old.ts': { lines: 900, complexFunctions: 2, longFunctions: 1 } },
  duplication: { percent: 2 }, polling: { backend: 3 },
};
const now = (files, extra = {}) => ({ files, duplication: { percent: 2 }, polling: { backend: 3 }, ...extra });

test('recorded debt passes; less debt passes', () => {
  assert.deepEqual(compare(base, now({ 'old.ts': { lines: 900, complexFunctions: 2, longFunctions: 1 } })), []);
  assert.deepEqual(compare(base, now({ 'old.ts': { lines: 850, complexFunctions: 1, longFunctions: 0 } })), []);
  assert.deepEqual(compare(base, now({ 'old.ts': { lines: 990, complexFunctions: 2, longFunctions: 1 } })), [], '10% growth allowed');
});

test('new debt fails: complex or long functions, new or growing oversized modules, duplication, polling', () => {
  const p = compare(base, now({
    'old.ts': { lines: 991, complexFunctions: 3, longFunctions: 1 },
    'new.ts': { lines: LIMITS.fileLines + 1, complexFunctions: 0, longFunctions: 1 },
  }, { duplication: { percent: 2.3 }, polling: { backend: 4, frontend: 1 } }));
  assert.equal(p.length, 7, p.join('\n'));
  assert.match(p.join('\n'), /old\.ts: 3 function\(s\) with a complexity/);
  assert.match(p.join('\n'), /old\.ts: grew from 900 to 991/);
  assert.match(p.join('\n'), /new\.ts: 1 function\(s\) longer/);
  assert.match(p.join('\n'), /new\.ts: 801 lines/);
  assert.match(p.join('\n'), /duplicated code 2\.3%/);
  assert.match(p.join('\n'), /backend: 4 setInterval/);
  assert.match(p.join('\n'), /frontend: 1 setInterval/);
});

test('a project with no source files is an error, never an empty pass', () => {
  assert.throws(() => measure({ list: () => '', eslint: () => [] }), /no source files/);
});

test('polling counts setInterval calls in code, not in comments', () => {
  const src = '// setInterval(x) in a comment\n * setInterval( in a block comment\nconst t = setInterval(tick, 1000);\n';
  const all = ['backend/src/a.ts', 'frontend/src/a.ts', 'agent/src/a.ts', 'scripts/a.mjs'];
  const list = (roots) => all.filter((f) => roots.some((r) => f.startsWith(`${r}/`))).join('\n');
  const m = measure({ list, eslint: () => [], read: () => src });
  assert.equal(m.polling.backend, 1);
  assert.equal(m.sourceFiles, 4);
});

test('the command line: baseline written, regressions fail, an unmeasured run or a missing baseline is exit 2', async () => {
  const { main, summary } = await import('./quality-gate.mjs');
  const { mkdtempSync, readFileSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'quality-'));
  try {
    const baselinePath = join(dir, 'baseline.json');
    const out = []; const log = (l) => out.push(l);
    const cur = (complex) => ({ limits: LIMITS, sourceFiles: 2, files: { 'a.ts': { lines: 10, complexFunctions: complex, longFunctions: 0 } }, duplication: { percent: 1 }, polling: { backend: 0 } });
    assert.equal(main([], { measureFn: () => cur(1), baselinePath, log }), 2, 'no baseline');
    writeFileSync(baselinePath, JSON.stringify({ coverage: { backend: { lines: 50 } } }));
    assert.equal(main(['--write-baseline', '--json', join(dir, 'q.json')], { measureFn: () => cur(1), baselinePath, log }), 0);
    const written = JSON.parse(readFileSync(baselinePath, 'utf8'));
    assert.equal(written.files['a.ts'].complexFunctions, 1);
    assert.deepEqual(written.coverage, { backend: { lines: 50 } }, 'the coverage floor is kept');
    assert.equal(written.limits, undefined);
    assert.equal(main([], { measureFn: () => cur(1), baselinePath, log, summaryFile: join(dir, 'step.md') }), 0);
    assert.match(readFileSync(join(dir, 'step.md'), 'utf8'), /Status: \*\*PASS\*\*/);
    assert.equal(main([], { measureFn: () => cur(2), baselinePath, log }), 1);
    assert.match(out.join('\n'), /::error::a\.ts: 2 function\(s\) with a complexity/);
    assert.equal(main([], { measureFn: () => { throw new Error('eslint crashed'); }, baselinePath, log }), 2);
    assert.match(out.join('\n'), /Code quality was not measured: eslint crashed/);
    assert.match(summary(cur(0), written, []), /1 recorded file\(s\) improved/);
  } finally { rmSync(dir, { recursive: true }); }
});

test('ESLint really runs and reports complexity per file', async () => {
  const { runEslint, parseEslint } = await import('./quality-gate.mjs');
  const project = { name: 'scripts', cwd: '.', eslint: 'backend/node_modules/.bin/eslint', args: ['--config', 'backend/eslint.config.js'], src: ['.github/scripts'] };
  const results = runEslint(project, ['.github/scripts/test-summary.mjs']);
  assert.equal(results.length, 1);
  assert.deepEqual(parseEslint(results), {}, 'test-summary.mjs has no complex or long functions');
  assert.throws(() => runEslint({ ...project, eslint: 'no/such/eslint' }, ['x.mjs']), /ESLint did not run for scripts/);
});
