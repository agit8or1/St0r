// Tests for test-summary.mjs: node .github/scripts/test-summary.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTotals, summarize, markdown } from './test-summary.mjs';

const spec = '✔ works (1ms)\nℹ tests 3\nℹ suites 0\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\nℹ skipped 1\nℹ todo 0\nℹ duration_ms 5\n';
const tap = 'ok 1 - a\nnot ok 2 - b\n1..2\n# tests 2\n# suites 0\n# pass 1\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n';

test('reads the totals of the spec and TAP reporters', () => {
  assert.deepEqual(parseTotals(spec), { tests: 3, pass: 2, fail: 0, cancelled: 0, skipped: 1, todo: 0 });
  assert.deepEqual(parseTotals(tap), { tests: 2, pass: 1, fail: 1, cancelled: 0, skipped: 0, todo: 0 });
  assert.equal(parseTotals('# Subtest: x\nok 1 - x # pass 3 inside a name\n'), null, 'no totals: the file did not finish');
});

test('adds up per project; a file without totals is listed, not counted as passed', () => {
  const s = summarize([
    { name: 'backend--a.test.mjs.log', text: spec },
    { name: 'backend--b.test.mjs.log', text: tap },
    { name: 'agent--c.test.mjs.log', text: 'Error: Cannot find module\n' },
  ]);
  assert.deepEqual(s.total, { tests: 5, pass: 3, fail: 1, cancelled: 0, skipped: 1, todo: 0 });
  assert.equal(s.projects.backend.files, 2);
  assert.equal(s.projects.agent.tests, 0);
  assert.deepEqual(s.noResult, ['agent/c.test.mjs']);
  assert.deepEqual(s.failed, ['backend/b.test.mjs']);
  assert.match(markdown(s), /\*\*No result\*\* \(crashed or killed before its totals\): agent\/c\.test\.mjs/);
  assert.match(markdown(s), /\| \*\*Total\*\* \| 3 \| 5 \| 3 \| 1 \| 0 \| 1 \| 0 \|/);
});
