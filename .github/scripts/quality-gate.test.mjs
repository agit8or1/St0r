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

test('source files exclude tests, build output and type declarations', () => {
  const list = () => ['backend/src/a.ts', 'backend/src/tests/x.ts', 'backend/src/b.d.ts', 'backend/src/c.json', ''].join('\n');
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
