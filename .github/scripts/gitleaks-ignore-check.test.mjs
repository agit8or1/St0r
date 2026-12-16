// node .github/scripts/gitleaks-ignore-check.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check } from './gitleaks-ignore-check.mjs';

const sha = 'a'.repeat(40);
const good = [
  '# Header: what this file is.',
  '#',
  '# backend/tests/x.test.mjs:12, a synthetic test value; not a credential.',
  '# owner: maintainers; expires: 2027-12-13',
  `${sha}:backend/tests/x.test.mjs:generic-api-key:12`,
  `${'b'.repeat(40)}:backend/tests/x.test.mjs:generic-api-key:12`,
  '#',
].join('\n');

test('entries under a block with a reason, an owner and an expiry pass', () => {
  assert.deepEqual(check(good, '2026-12-16'), { problems: [], entries: 2 });
});

test('a missing owner, expiry or reason fails, and so does an expired entry', () => {
  const noOwner = good.replace('owner: maintainers; ', '');
  assert.match(check(noOwner, '2026-12-16').problems[0], /needs "owner:/);
  assert.match(check(good.replace('; expires: 2027-12-13', ''), '2026-12-16').problems[0], /needs "expires: YYYY-MM-DD"/);
  assert.match(check(good.replace('# backend/tests/x.test.mjs:12, a synthetic test value; not a credential.', '# ok'), '2026-12-16').problems[0], /needs a reason/);
  assert.match(check(good, '2028-01-01').problems[0], /expired on 2027-12-13/);
});

test('a "#" line ends the block: an entry after it has no reason, owner or expiry', () => {
  const text = `${good}\n${'c'.repeat(40)}:a.js:generic-api-key:3\n`;
  assert.equal(check(text, '2026-12-16').problems.length, 3);
});

test('only single findings are accepted, never wildcards, whole files or whole rules', () => {
  const block = '# a reviewed synthetic value used by a test\n# owner: maintainers; expires: 2027-01-01\n';
  for (const bad of ['backend/tests/*', 'generic-api-key', `${sha}:backend/tests/x.test.mjs`, `${sha}:backend/**/x.js:generic-api-key:1`]) {
    assert.match(check(block + bad, '2026-12-16').problems[0], /is not one finding/, bad);
  }
  assert.deepEqual(check(`${block}backend/tests/x.test.mjs:generic-api-key:4`, '2026-12-16').problems, []);
});

test('the committed .gitleaksignore passes', () => {
  const { problems, entries } = check(readFileSync(join(import.meta.dirname, '..', '..', '.gitleaksignore'), 'utf8'));
  assert.deepEqual(problems, []);
  assert.ok(entries > 0);
});
