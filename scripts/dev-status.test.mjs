// Tests for scripts/dev-status.mjs: validation, calculation, rendering, anti-inflation rules and
// commit reconciliation. Run: node --test scripts/dev-status.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  ROOT, validate, compute, pct, outputs, loadRoadmap, renderSvg, checkCommit, compareRoadmaps,
  needsReconciliation, updateReadme, readmeBlock, RoadmapError, STATUS_KEYS,
} from './dev-status.mjs';

const clone = (o) => JSON.parse(JSON.stringify(o));

function tiny() {
  return {
    schema: 'st0r-roadmap/1', product: 'St0r', updated: '2026-11-30', version_reviewed: '0.0.0',
    reference_installation: 'A test install.',
    capabilities: [{ id: 'backups', title: 'Backups', state: 'verified', summary: 's', items: ['A-1'] }],
    categories: [
      { id: 'a', title: 'Area A', items: [
        { id: 'A-1', title: 'one', status: 'complete', requires: 'test', evidence: [{ kind: 'test', ref: 'scripts/dev-status.mjs' }] },
        { id: 'A-2', title: 'two', status: 'awaiting_verification', requires: 'production', evidence: [{ kind: 'test', ref: 'scripts/dev-status.mjs' }] },
        { id: 'A-3', title: 'three', status: 'planned', requires: 'test' },
      ] },
      { id: 'b', title: 'Area B', items: [
        { id: 'B-1', title: 'four', status: 'deferred', requires: 'production' },
      ] },
    ],
  };
}

test('the committed roadmap is valid and the generated files are current', () => {
  const outs = outputs(loadRoadmap());
  for (const [p, content] of Object.entries(outs)) {
    assert.equal(readFileSync(join(ROOT, p), 'utf8'), content, `${p} is stale: run node scripts/dev-status.mjs`);
  }
});

test('completion counts only Complete items, over every item including Deferred', () => {
  const s = compute(tiny());
  assert.deepEqual(s.overall, { complete: 1, total: 4, percent: 25 });
  assert.equal(s.categories[0].percent, 33.3);
  assert.equal(s.categories[1].percent, 0);
  assert.equal(Object.values(s.counts).reduce((a, b) => a + b, 0), 4);
});

test('percentages round down, never up', () => {
  assert.equal(pct(2, 3), 66.6);
  assert.equal(pct(9999, 10000), 99.9);
  assert.equal(pct(0, 0), 0);
});

test('Complete without evidence, or with only a test where production is required, is refused', () => {
  const d = tiny();
  d.categories[0].items[0].evidence = [];
  assert.throws(() => validate(d), /A-1: Complete needs test or production evidence/);
  const e = tiny();
  e.categories[0].items[1].status = 'complete';
  e.capabilities = [];
  assert.throws(() => validate(e), /A-2: Complete needs production evidence/);
});

test('test evidence must point at a file in the repository', () => {
  const d = tiny();
  d.categories[0].items[0].evidence = [{ kind: 'test', ref: 'backend/tests/does-not-exist.test.mjs' }];
  assert.throws(() => validate(d), /does not exist/);
});

test('production evidence needs a date and an observation', () => {
  const d = tiny();
  d.categories[0].items[0].evidence = [{ kind: 'production' }];
  assert.throws(() => validate(d), /YYYY-MM-DD date[\s\S]*needs a note/);
});

test('a capability cannot claim "verified" unless all its items are Complete', () => {
  const d = tiny();
  d.capabilities[0].items = ['A-1', 'A-2'];
  assert.throws(() => validate(d), /"verified" needs every listed item Complete/);
});

test('unknown statuses, duplicate ids and malformed refs are refused', () => {
  const d = tiny();
  d.categories[0].items[2].status = 'done';
  d.categories[1].items[0].id = 'A-1';
  d.categories[0].items[0].refs = ['issue 5'];
  assert.throws(() => validate(d), (e) => e instanceof RoadmapError
    && /unknown status "done"/.test(e.message) && /A-1: duplicate id/.test(e.message) && /ref "issue 5"/.test(e.message));
});

test('infrastructure details and credentials are refused in public data', () => {
  for (const bad of ['host 10.1.2.3', 'mail me@example.com', 'token: abc']) {
    const d = tiny();
    d.categories[0].items[2].notes = bad;
    assert.throws(() => validate(d), /looks sensitive/, bad);
  }
});

test('removing an item is refused; Deferred keeps it counted', () => {
  const before = tiny();
  const after = clone(before);
  after.categories[0].items.splice(2, 1);
  assert.match(compareRoadmaps(before, after).join('\n'), /A-3 \("three"\) was removed/);
  const deferred = clone(before);
  deferred.categories[0].items[2].status = 'deferred';
  assert.deepEqual(compareRoadmaps(before, deferred), []);
});

test('leaving Complete needs a history entry', () => {
  const before = tiny();
  const after = clone(before);
  after.categories[0].items[0].status = 'partial';
  assert.match(compareRoadmaps(before, after).join('\n'), /A-1 went from Complete to Partial/);
  after.categories[0].items[0].history = [{ date: '2026-12-01', from: 'complete', to: 'partial', reason: 'regression found' }];
  assert.deepEqual(compareRoadmaps(before, after), []);
});

test('product commits must update the roadmap or carry a valid Roadmap trailer', () => {
  const ids = new Set(['EP-6', 'SEC-9']);
  const code = ['backend/src/routes/users.ts'];
  assert.match(checkCommit(code, 'Fix a thing', ids), /neither updates docs\/roadmap.json/);
  assert.equal(checkCommit(code, 'Fix\n\nRoadmap: EP-6, SEC-9', ids), null);
  assert.match(checkCommit(code, 'Fix\n\nRoadmap: XYZ-1', ids), /unknown item/);
  assert.equal(checkCommit(code, 'Refactor\n\nRoadmap: none - rename only', ids), null);
  assert.match(checkCommit(code, 'Refactor\n\nRoadmap: none', ids), /unknown item/);
  assert.equal(checkCommit([...code, 'docs/roadmap.json'], 'Fix', ids), null);
  assert.equal(checkCommit(['README.md', 'backend/tests/x.test.mjs'], 'Docs', ids), null);
});

test('product paths: source, installer, migrations and setup; not tests or docs', () => {
  assert.ok(needsReconciliation(['install.sh']));
  assert.ok(needsReconciliation(['database/migrations/012_x.sql']));
  assert.ok(needsReconciliation(['setup/auto-update.sh']));
  assert.ok(needsReconciliation(['frontend/package.json']));
  assert.ok(!needsReconciliation(['backend/tests/a.test.mjs', 'docs/installation.md', 'CHANGELOG.md']));
});

test('light and dark images are distinct, well-formed and name every area', () => {
  const s = compute(loadRoadmap());
  const light = renderSvg(s, 'light');
  const dark = renderSvg(s, 'dark');
  assert.notEqual(light, dark);
  for (const svg of [light, dark]) {
    assert.match(svg, /^<svg [^>]*role="img"/);
    assert.match(svg, /<\/svg>\n$/);
    for (const c of s.categories) assert.ok(svg.includes(c.title.replace(/&/g, '&amp;')), c.title);
    for (const c of s.capabilities) assert.ok(svg.includes(c.title), c.title);
  }
  assert.match(light, /fill="#ffffff"/);
  assert.match(dark, /fill="#0d1117"/);
});

test('the README block replaces only what is between its markers', () => {
  const s = compute(tiny());
  const block = readmeBlock(s);
  const start = block.split('\n')[0];
  const text = `before\n${start}\nold\n<!-- dev-status:end -->\nafter\n`;
  const out = updateReadme(text, block);
  assert.ok(out.startsWith('before\n') && out.endsWith('\nafter\n'));
  assert.ok(!out.includes('\nold\n'));
  assert.throws(() => updateReadme('no markers', block), /no dev-status block/);
});

test('the machine-readable status lists every status, area and item', () => {
  const d = loadRoadmap();
  const s = JSON.parse(readFileSync(join(ROOT, 'docs/dev-status.json'), 'utf8'));
  assert.deepEqual(Object.keys(s.counts), STATUS_KEYS);
  assert.equal(s.categories.length, d.categories.length);
  assert.equal(s.items.length, d.categories.reduce((n, c) => n + c.items.length, 0));
  assert.equal(s.overall.complete, s.items.filter(i => i.status === 'complete').length);
});

test('reconcile in a scratch repository: an unreconciled product commit is reported', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dev-status-'));
  try {
    const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
    g('init', '-q', '-b', 'main');
    g('config', 'user.email', 'test@example.invalid');
    g('config', 'user.name', 'test');
    for (const f of ['scripts/dev-status.mjs', 'docs/roadmap.json', 'README.md']) {
      mkdirSync(join(dir, f, '..'), { recursive: true });
      copyFileSync(join(ROOT, f), join(dir, f));
    }
    g('add', '.');
    g('commit', '-q', '-m', 'base');
    const base = g('rev-parse', 'HEAD').trim();
    mkdirSync(join(dir, 'backend/src'), { recursive: true });
    writeFileSync(join(dir, 'backend/src/a.ts'), 'export {};\n');
    g('add', '.');
    g('commit', '-q', '-m', 'Add a feature');
    writeFileSync(join(dir, 'backend/src/b.ts'), 'export {};\n');
    g('add', '.');
    g('commit', '-q', '-m', 'Add another\n\nRoadmap: EP-6');
    const out = (() => {
      try { return execFileSync('node', ['scripts/dev-status.mjs', '--reconcile', base, 'HEAD'], { cwd: dir, encoding: 'utf8' }); }
      catch (e) { return `EXIT ${e.status}\n${e.stdout}`; }
    })();
    assert.match(out, /^EXIT 1/);
    assert.match(out, /Add a feature: changes product code/);
    assert.doesNotMatch(out, /Add another/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
