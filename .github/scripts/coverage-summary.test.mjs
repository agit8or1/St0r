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
