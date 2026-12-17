// node .github/scripts/coverage-summary.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLcov, totals, toLcov } from './coverage-summary.mjs';

const a = `TN:\nSF:dist/x.js\nFNDA:1,f\nFNDA:0,g\nBRDA:3,0,0,1\nBRDA:3,0,1,0\nDA:1,1\nDA:2,0\nDA:3,0\nend_of_record\n`;
const b = `TN:\nSF:dist/x.js\nFNDA:0,f\nFNDA:2,g\nBRDA:3,0,1,-\nDA:1,0\nDA:2,4\nDA:3,0\nend_of_record\nSF:dist/y.js\nDA:1,0\nend_of_record\n`;

test('a line, function or branch is covered when any test file ran it', () => {
  const files = parseLcov(b, parseLcov(a));
  const t = totals(files);
  assert.deepEqual(t, { files: 2, lines: 4, linesHit: 2, fns: 2, fnsHit: 2, branches: 2, branchesHit: 1 });
});

test('the merged report is valid lcov that parses back to the same totals', () => {
  const files = parseLcov(b, parseLcov(a));
  const again = parseLcov(toLcov(files));
  assert.deepEqual(totals(again), totals(files));
  assert.match(toLcov(files), /^TN:\nSF:dist\/x\.js\n/);
  assert.match(toLcov(files), /LF:3\nLH:2\nend_of_record/);
});

test('coverage may not fall below the recorded floor; missing data with a floor fails', async () => {
  const { checkFloor, coverageOf } = await import('./coverage-summary.mjs');
  const floor = { lines: 56, functions: 64.2, branches: 66.8 };
  assert.deepEqual(checkFloor('backend', { lines: 55.6, functions: 64.2, branches: 70 }, floor), [], 'within 0.5 points');
  const low = checkFloor('backend', { lines: 55.4, functions: 64.2, branches: null }, floor);
  assert.equal(low.length, 2);
  assert.match(low[0], /lines coverage 55\.4%, below the recorded 56%/);
  assert.match(low[1], /branches coverage not measured/);
  assert.deepEqual(checkFloor('backend', null, floor), ['backend: no coverage data, but a floor is recorded']);
  assert.deepEqual(checkFloor('agent', null, undefined), [], 'no floor recorded');
  assert.deepEqual(coverageOf({ lines: 3, linesHit: 1, fns: 0, fnsHit: 0, branches: 8, branchesHit: 8 }), { lines: 33.3, functions: null, branches: 100 });
});

test('the command line merges per project, writes summary.json and fails below the floor', async () => {
  const { main } = await import('./coverage-summary.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'cov-'));
  try {
    mkdirSync(join(dir, 'lcov')); mkdirSync(join(dir, 'code'));
    writeFileSync(join(dir, 'lcov', 'a.info'), a);
    writeFileSync(join(dir, 'lcov', 'b.info'), b);
    writeFileSync(join(dir, 'code', 'x.js'), ''); writeFileSync(join(dir, 'code', 'never.js'), '');
    const floor = join(dir, 'floor.json');
    const logs = [];
    const run = (f) => { writeFileSync(floor, JSON.stringify({ coverage: f })); return main(['--floor', floor, `p=${join(dir, 'lcov')},${dir},${join(dir, 'code')}`, `gone=${join(dir, 'nope')}`], { log: (l) => logs.push(l), summaryFile: join(dir, 'summary.md') }); };
    assert.equal(run({ p: { lines: 50, functions: 100, branches: 50 } }), 0);
    const s = JSON.parse(readFileSync(join(dir, 'lcov', 'summary.json'), 'utf8'));
    assert.deepEqual([s.lines, s.functions, s.branches], [50, 100, 50]);
    assert.match(logs.join('\n'), /\| gone \| no coverage data/);
    assert.match(readFileSync(join(dir, 'summary.md'), 'utf8'), /at or above the recorded floor.*PASS/);
    assert.equal(run({ p: { lines: 60, functions: 100, branches: 50 }, gone: { lines: 1 } }), 1);
    assert.match(logs.join('\n'), /::error::p: lines coverage 50%, below the recorded 60%/);
    assert.match(logs.join('\n'), /::error::gone: no coverage data, but a floor is recorded/);
  } finally { rmSync(dir, { recursive: true }); }
});
