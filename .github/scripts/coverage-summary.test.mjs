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
