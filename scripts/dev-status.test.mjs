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
  needsReconciliation, updateReadme, readmeBlock, RoadmapError, STATE_KEYS, IMPLEMENTATION_KEYS, stateOf, normalize,
} from './dev-status.mjs';

const clone = (o) => JSON.parse(JSON.stringify(o));
const T = 'scripts/dev-status.mjs';

function tiny() {
  return {
    schema: 'st0r-roadmap/2', product: 'St0r', updated: '2026-11-30', version_reviewed: '0.0.0',
    reference_installation: 'A test install.',
    capabilities: [{ id: 'backups', title: 'Backups', state: 'verified', summary: 's', items: ['A-1'] }],
    categories: [
      { id: 'a', title: 'Area A', items: [
        { id: 'A-1', title: 'validated', implementation: 'complete', release: 'current', requires: 'test', evidence: [{ kind: 'test', ref: T }] },
        { id: 'A-2', title: 'tested, needs production', implementation: 'complete', release: 'current', requires: 'production', evidence: [{ kind: 'test', ref: T }] },
        { id: 'A-3', title: 'untested', implementation: 'complete', release: 'current', requires: 'test' },
        { id: 'A-4', title: 'half built', implementation: 'partial', release: 'current', requires: 'test', notes: 'half missing' },
      ] },
      { id: 'b', title: 'Area B', items: [
        { id: 'B-1', title: 'not started', implementation: 'not_started', release: 'current', requires: 'test' },
        { id: 'B-2', title: 'later', implementation: 'not_started', release: 'future', requires: 'production' },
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

test('three separate indicators over current-release items; future items are excluded', () => {
  const s = compute(tiny());
  assert.equal(s.items_current, 5);
  assert.equal(s.items_future, 1);
  // 3 implemented (100%) + 1 partial (50%) + 1 not started = 3.5 of 5
  assert.deepEqual(s.indicators.development, { label: 'Development completion', percent: 70, credit: 3.5, of: 5 });
  // tested or checked: A-1, A-2
  assert.equal(s.indicators.testing.percent, 40);
  // implemented and validated as required: A-1 only (A-2 needs a production check)
  assert.equal(s.indicators.readiness.percent, 20);
  assert.deepEqual(s.states, { validated: 1, tested: 1, untested: 1, in_development: 2, future: 1 });
});

test('untested implemented work earns full development credit', () => {
  const d = tiny();
  for (const it of d.categories[0].items) delete it.evidence;
  d.capabilities = [];
  const s = compute(d);
  assert.equal(s.indicators.development.percent, 70);
  assert.equal(s.indicators.testing.percent, 0);
  assert.equal(s.indicators.readiness.percent, 0);
});

test('each implementation level earns its credit', () => {
  const credit = {};
  for (const level of IMPLEMENTATION_KEYS) {
    const d = { ...tiny(), capabilities: [], categories: [{ id: 'x', title: 'X', items: [
      { id: 'X-1', title: 'x', implementation: level, release: 'current', requires: 'test', notes: 'n' }] }] };
    credit[level] = compute(d).indicators.development.percent;
  }
  assert.deepEqual(credit, { complete: 100, substantial: 75, partial: 50, early: 25, not_started: 0 });
});

test('adding future work does not change the current-release indicators', () => {
  const d = tiny();
  const before = compute(d).indicators;
  d.categories[1].items.push({ id: 'B-3', title: 'more later', implementation: 'not_started', release: 'future', requires: 'test' });
  assert.deepEqual(compute(d).indicators, before);
});

test('percentages round down, never up', () => {
  assert.equal(pct(2, 3), 66.6);
  assert.equal(pct(9999, 10000), 99.9);
  assert.equal(pct(0, 0), 0);
});

test('item states', () => {
  const d = tiny();
  assert.deepEqual(d.categories.flatMap(c => c.items).map(stateOf), ['validated', 'tested', 'untested', 'in_development', 'in_development', 'future']);
});

test('test evidence must point at a file in the repository; production evidence needs a date and an observation', () => {
  const d = tiny();
  d.categories[0].items[0].evidence = [{ kind: 'test', ref: 'backend/tests/does-not-exist.test.mjs' }];
  d.categories[0].items[1].evidence = [{ kind: 'production' }];
  d.capabilities = [];
  assert.throws(() => validate(d), (e) => /does not exist/.test(e.message) && /YYYY-MM-DD date/.test(e.message) && /needs a note/.test(e.message));
});

test('partial credit needs a note; implemented work cannot be moved to future', () => {
  const d = tiny();
  delete d.categories[0].items[3].notes;
  d.categories[0].items[2].release = 'future';
  assert.throws(() => validate(d), (e) => /A-4: Partially implemented needs notes/.test(e.message)
    && /A-3: an implemented item is part of the current release/.test(e.message));
});

test('a capability cannot claim "verified" unless all its items are implemented and validated', () => {
  const d = tiny();
  d.capabilities[0].items = ['A-1', 'A-2'];
  assert.throws(() => validate(d), /"verified" needs every listed item implemented and validated/);
});

test('unknown levels, old-format statuses, duplicate ids and malformed refs are refused', () => {
  const d = tiny();
  d.categories[0].items[2].implementation = 'done';
  d.categories[0].items[3].status = 'partial';
  d.categories[1].items[0].id = 'A-1';
  d.categories[0].items[0].refs = ['issue 5'];
  assert.throws(() => validate(d), (e) => e instanceof RoadmapError
    && /unknown implementation level "done"/.test(e.message) && /"status" is the old format/.test(e.message)
    && /A-1: duplicate id/.test(e.message) && /ref "issue 5"/.test(e.message));
});

test('every structural rule is enforced: document, categories, items, evidence, history and capabilities', () => {
  const d = tiny();
  d.schema = 'st0r-roadmap/1';
  d.updated = '30 Nov 2026';
  d.categories[1].id = 'a';
  delete d.categories[1].title;
  const [a1, a2, a3, a4] = d.categories[0].items;
  a1.id = 'a1';
  delete a1.title;
  a2.release = 'later';
  a2.requires = 'manual';
  a2.evidence = { kind: 'test' };
  a3.evidence = [{ kind: 'screenshot' }, { kind: 'production', date: '2026-12-31', note: 'seen' }];
  a3.history = [{ date: '2026-11-01', field: 'implementation', from: 'complete', to: 'complete', reason: 'x' }];
  a4.history = [{ date: '2026-11-01', field: 'mood', from: 'a', to: 'b', reason: 'x' }];
  d.categories.push({ id: 'c', title: 'Empty', items: [] });
  d.capabilities = [
    { id: 'x', title: 'X', state: 'mostly', summary: 's', items: ['Z-9'] },
    { id: 'y', title: 'Y', state: 'not_available', summary: 's', items: ['A-3'] },
    { id: 'z', title: 'Z', state: 'not_verified', summary: 's', items: ['B-1'] },
  ];
  let message = '';
  assert.throws(() => validate(d), (e) => { message = e.message; return e instanceof RoadmapError; });
  for (const expected of [
    /schema must be "st0r-roadmap\/2"/, /updated must be a YYYY-MM-DD date/, /category id missing or duplicated: a/,
    /category a: title missing/, /category c: needs at least one item/, /a1: id must look like ABC-1/, /a1: title missing/,
    /A-2: release must be "current" or "future", not "later"/, /A-2: requires must be "production" or "test"/,
    /A-2: evidence must be an array/, /A-3: evidence kind must be "test" or "production", not "screenshot"/,
    /A-3: history entries need/, /A-4: history entries need/,
    /capability x: unknown state "mostly"/, /capability x: unknown item Z-9/,
    /capability y: "not_available" but an item is implemented/,
  ]) assert.match(message, expected);

  // A capability whose items are all implemented and validated must say so.
  const ready = tiny();
  ready.capabilities[0].state = 'not_verified';
  assert.throws(() => validate(ready), /every listed item is implemented and validated; state should be "verified"/);
  // Evidence cannot be observed after the roadmap was last updated.
  const late = tiny();
  late.categories[0].items[2].evidence = [{ kind: 'production', date: '2026-12-31', note: 'seen' }];
  assert.throws(() => validate(late), /A-3: production evidence dated after the roadmap's updated date/);
  // No categories at all.
  assert.throws(() => validate({ ...tiny(), categories: [] }), /categories must be a non-empty array/);
});

test('infrastructure details and credentials are refused in public data', () => {
  for (const bad of ['host 10.1.2.3', 'mail me@example.com', 'token: abc']) {
    const d = tiny();
    d.categories[1].items[0].notes = bad;
    assert.throws(() => validate(d), /looks sensitive/, bad);
  }
});

test('removing an item is refused', () => {
  const before = tiny();
  const after = clone(before);
  after.categories[1].items.splice(0, 1);
  assert.match(compareRoadmaps(before, after).join('\n'), /B-1 \("not started"\) was removed/);
});

test('moving current work to future needs a recorded reason', () => {
  const before = tiny();
  const after = clone(before);
  after.categories[1].items[0].release = 'future';
  assert.match(compareRoadmaps(before, after).join('\n'), /B-1 moved from the current release to future/);
  after.categories[1].items[0].history = [{ date: '2026-12-01', field: 'release', from: 'current', to: 'future', reason: 'scope cut' }];
  assert.deepEqual(compareRoadmaps(before, after), []);
});

test('lowering an implementation level or losing validation needs a recorded reason', () => {
  const before = tiny();
  const after = clone(before);
  after.categories[0].items[2].implementation = 'partial';
  after.categories[0].items[2].notes = 'regressed';
  after.categories[0].items[0].evidence = [];
  const p = compareRoadmaps(before, after).join('\n');
  assert.match(p, /A-3 went from Implemented to Partially implemented without a history entry/);
  assert.match(p, /A-1 lost its validation/);
  after.categories[0].items[2].history = [{ date: '2026-12-01', field: 'implementation', from: 'complete', to: 'partial', reason: 'regression' }];
  after.categories[0].items[0].history = [{ date: '2026-12-01', field: 'validation', from: 'validated', to: 'not_validated', reason: 'test removed' }];
  assert.deepEqual(compareRoadmaps(before, after), []);
});

test('raising an implementation level without a code change needs a recorded reassessment', () => {
  const before = tiny();
  const after = clone(before);
  after.categories[0].items[3].implementation = 'complete';
  assert.deepEqual(compareRoadmaps(before, after, { codeChanged: true }), []);
  assert.match(compareRoadmaps(before, after, { codeChanged: false }).join('\n'), /A-4 went from Partially implemented to Implemented with no product code change/);
  after.categories[0].items[3].history = [{ date: '2026-12-01', field: 'implementation', from: 'partial', to: 'complete', reason: 'reassessed' }];
  assert.deepEqual(compareRoadmaps(before, after, { codeChanged: false }), []);
});

test('a first-format roadmap is read as the second format for comparison', () => {
  const v1 = { schema: 'st0r-roadmap/1', categories: [{ id: 'a', title: 'A', items: [
    { id: 'A-1', title: 'x', status: 'complete', requires: 'test', evidence: [{ kind: 'test', ref: T }] },
    { id: 'A-2', title: 'y', status: 'awaiting_verification', requires: 'production' },
    { id: 'A-3', title: 'z', status: 'deferred', requires: 'test' },
  ] }] };
  const n = normalize(v1).categories[0].items;
  assert.deepEqual(n.map(i => [i.implementation, i.release]), [['complete', 'current'], ['complete', 'current'], ['not_started', 'future']]);
  const v2 = normalize(v1);
  v2.categories[0].items[1].release = 'future';
  assert.match(compareRoadmaps(v1, v2).join('\n'), /A-2 moved from the current release to future/);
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

test('Dependabot version bumps need no trailer; anything else it touches still does', () => {
  const ids = new Set(['EP-6']);
  const bump = ['frontend/package.json', 'frontend/package-lock.json'];
  assert.equal(checkCommit(bump, 'build(deps): bump vite', ids, 'dependabot[bot]'), null);
  assert.match(checkCommit(bump, 'build(deps): bump vite', ids, 'someone'), /neither updates/);
  assert.match(checkCommit([...bump, 'frontend/src/main.tsx'], 'build(deps): bump vite', ids, 'dependabot[bot]'), /neither updates/);
});

test('product paths: source, installer, migrations and setup; not tests or docs', () => {
  assert.ok(needsReconciliation(['install.sh']));
  assert.ok(needsReconciliation(['database/migrations/012_x.sql']));
  assert.ok(needsReconciliation(['setup/auto-update.sh']));
  assert.ok(needsReconciliation(['frontend/package.json']));
  assert.ok(!needsReconciliation(['backend/tests/a.test.mjs', 'docs/installation.md', 'CHANGELOG.md']));
});

test('light and dark images are distinct, well-formed and name every area and indicator', () => {
  const s = compute(loadRoadmap());
  const light = renderSvg(s, 'light');
  const dark = renderSvg(s, 'dark');
  assert.notEqual(light, dark);
  for (const svg of [light, dark]) {
    assert.match(svg, /^<svg [^>]*role="img"/);
    assert.match(svg, /<\/svg>\n$/);
    for (const c of s.categories) assert.ok(svg.includes(c.title.replace(/&/g, '&amp;')), c.title);
    for (const c of s.capabilities) assert.ok(svg.includes(c.title), c.title);
    for (const l of ['Development completion', 'Testing &amp; validation', 'Production readiness']) assert.ok(svg.includes(l), l);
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
  assert.match(out, /Development completion 70%\*\* · \*\*Testing & validation 40%\*\* · \*\*Production readiness 20%/);
  assert.throws(() => updateReadme('no markers', block), /no dev-status block/);
});

test('the machine-readable status and badges match the roadmap', () => {
  const d = loadRoadmap();
  const s = JSON.parse(readFileSync(join(ROOT, 'docs/dev-status.json'), 'utf8'));
  assert.deepEqual(Object.keys(s.states), STATE_KEYS);
  assert.equal(s.categories.length, d.categories.length);
  const all = d.categories.flatMap(c => c.items);
  assert.equal(s.items.length, all.length);
  assert.equal(s.items_current + s.items_future, all.length);
  assert.equal(s.indicators.readiness.count, s.items.filter(i => i.release === 'current' && i.implementation === 'complete' && i.validated).length);
  for (const k of ['development', 'testing', 'readiness']) {
    const b = JSON.parse(readFileSync(join(ROOT, `docs/badges/${k}.json`), 'utf8'));
    assert.equal(b.schemaVersion, 1);
    assert.equal(b.message, `${s.indicators[k].percent}%`);
  }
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
