// node tests/bundle-size.test.mjs
// scripts/bundle-size.mjs (PERF-1): finds the JavaScript loaded before the first page renders from
// index.html, and fails over budget, on an oversized chunk and on a build without precompressed copies.
// The real build is checked too when there is one (CI builds before testing).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { measure, check } from '../scripts/bundle-size.mjs';

const dir = mkdtempSync(join(tmpdir(), 'stor-bundle-'));
after(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, 'assets'));
writeFileSync(join(dir, 'index.html'), `<!doctype html><html><head>
<script type="module" crossorigin src="/assets/index-a.js"></script>
<link rel="modulepreload" crossorigin href="/assets/vendor-b.js">
</head><body></body></html>`);
writeFileSync(join(dir, 'assets/index-a.js'), 'x'.repeat(10_000));
writeFileSync(join(dir, 'assets/vendor-b.js'), randomBytes(20_000).toString('hex')); // 40 kB, poorly compressible
writeFileSync(join(dir, 'assets/Reports-c.js'), 'y'.repeat(600_000)); // a lazy page, not initial

const budget = { entryJsGzipBytes: 1_000_000, maxChunkBytes: 500_000 };

test('initial JavaScript is the entry script and its preloads, not lazy pages', () => {
  const m = measure(dir);
  assert.deepEqual(m.initial.map((i) => i.file).sort(), ['assets/index-a.js', 'assets/vendor-b.js']);
  assert.equal(m.initialRaw, 50_000);
  assert.ok(m.initialGzip < m.initialRaw && m.initialBrotli <= m.initialGzip + 100);
  assert.equal(m.chunks.length, 3);
});

test('fails over budget, on a chunk over the limit and without precompressed copies', () => {
  const m = measure(dir);
  const failures = check(m, { ...budget, entryJsGzipBytes: 1000 });
  assert.ok(failures.some((f) => /initial JavaScript/.test(f)));
  assert.ok(failures.some((f) => /Reports-c\.js/.test(f)), 'the oversized chunk is named');
  assert.ok(failures.some((f) => /precompressed/.test(f)));
  writeFileSync(join(dir, 'assets/index-a.js.br'), 'x');
  rmSync(join(dir, 'assets/Reports-c.js'));
  assert.deepEqual(check(measure(dir), budget), []);
});

const real = join(import.meta.dirname, '..', 'dist');
test('the current build is within frontend/bundle-budget.json', { skip: !existsSync(join(real, 'index.html')) && 'no build' }, () => {
  const b = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'bundle-budget.json'), 'utf8'));
  assert.deepEqual(check(measure(real), b), []);
});
