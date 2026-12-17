// Test coverage report: node .github/scripts/coverage-summary.mjs <name>=<lcov dir>,<test cwd>[,<code dir>] ...
//
// CI runs every test file on its own with Node's built-in coverage (--experimental-test-coverage, lcov
// reporter, one .info file per test file; their paths are relative to <test cwd>). This merges them per
// project: a line counts as covered if any test file ran it. It reports line, function and branch
// coverage over the files the tests loaded, and, given <code dir>, how many of the project's compiled files no test loaded at all (those are not
// in the percentages, so read the two together). Writes <lcov dir>/merged.lcov and, with
// GITHUB_STEP_SUMMARY set, a table, and <lcov dir>/summary.json.
//
// --floor <file> (.github/quality-baseline.json): the recorded coverage per project ("coverage" key). Coverage may
// not drop more than FLOOR_TOLERANCE points below it, and a project with a floor but no coverage data fails:
// coverage that was not measured is never reported as kept. Raise the floor as coverage improves (it is never
// lowered to make a change pass, and untested production files are never excluded to raise it).
import { readFileSync, readdirSync, writeFileSync, existsSync, appendFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Parse lcov text into Map<file, { lines: Map<line, hits>, fns: Map<name, hits>, branches: Map<id, hits> }>. */
export function parseLcov(text, into = new Map()) {
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      const file = line.slice(3);
      cur = into.get(file) || { lines: new Map(), fns: new Map(), branches: new Map() };
      into.set(file, cur);
    } else if (!cur) {
      continue;
    } else if (line.startsWith('DA:')) {
      const [n, hits] = line.slice(3).split(',');
      cur.lines.set(Number(n), (cur.lines.get(Number(n)) || 0) + Number(hits));
    } else if (line.startsWith('FNDA:')) {
      const [hits, ...name] = line.slice(5).split(',');
      const key = name.join(',');
      cur.fns.set(key, (cur.fns.get(key) || 0) + Number(hits));
    } else if (line.startsWith('BRDA:')) {
      const [ln, block, branch, taken] = line.slice(5).split(',');
      const key = `${ln},${block},${branch}`;
      cur.branches.set(key, (cur.branches.get(key) || 0) + (taken === '-' ? 0 : Number(taken)));
    } else if (line === 'end_of_record') {
      cur = null;
    }
  }
  return into;
}

export function totals(files) {
  const t = { files: files.size, lines: 0, linesHit: 0, fns: 0, fnsHit: 0, branches: 0, branchesHit: 0 };
  for (const f of files.values()) {
    for (const h of f.lines.values()) { t.lines++; if (h > 0) t.linesHit++; }
    for (const h of f.fns.values()) { t.fns++; if (h > 0) t.fnsHit++; }
    for (const h of f.branches.values()) { t.branches++; if (h > 0) t.branchesHit++; }
  }
  return t;
}

export function toLcov(files) {
  const out = [];
  for (const [file, f] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    out.push('TN:', `SF:${file}`);
    for (const [name, hits] of f.fns) out.push(`FNDA:${hits},${name}`);
    out.push(`FNF:${f.fns.size}`, `FNH:${[...f.fns.values()].filter((h) => h > 0).length}`);
    for (const [key, hits] of f.branches) out.push(`BRDA:${key},${hits}`);
    out.push(`BRF:${f.branches.size}`, `BRH:${[...f.branches.values()].filter((h) => h > 0).length}`);
    for (const [n, hits] of [...f.lines].sort((a, b) => a[0] - b[0])) out.push(`DA:${n},${hits}`);
    out.push(`LF:${f.lines.size}`, `LH:${[...f.lines.values()].filter((h) => h > 0).length}`, 'end_of_record');
  }
  return out.join('\n') + '\n';
}

const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
export const FLOOR_TOLERANCE = 0.5;

const percent = (hit, all) => (all ? Math.round((1000 * hit) / all) / 10 : null);

/** Coverage percentages of one project's totals. */
export const coverageOf = (t) => ({ lines: percent(t.linesHit, t.lines), functions: percent(t.fnsHit, t.fns), branches: percent(t.branchesHit, t.branches) });

/** Problems for one project against its recorded floor (undefined floor: nothing recorded, nothing to check). */
export function checkFloor(name, cov, floor, tolerance = FLOOR_TOLERANCE) {
  if (!floor) return [];
  if (!cov) return [`${name}: no coverage data, but a floor is recorded`];
  return ['lines', 'functions', 'branches'].filter((k) => floor[k] != null && (cov[k] == null || cov[k] < floor[k] - tolerance))
    .map((k) => `${name}: ${k} coverage ${cov[k] ?? 'not measured'}%, below the recorded ${floor[k]}% (tolerance ${tolerance} points)`);
}

const pct = (hit, all) => (all ? `${((100 * hit) / all).toFixed(1)}%` : '–');

/** The command line: merge, report, check the floor. Returns the exit code (1: below the floor). */
export function main(argv, { log = console.log, summaryFile = process.env.GITHUB_STEP_SUMMARY } = {}) {
  const rows = [];
  const problems = [];
  const floorAt = argv.indexOf('--floor');
  const floors = floorAt >= 0 ? JSON.parse(readFileSync(argv[floorAt + 1], 'utf8')).coverage || {} : {};
  const specs = floorAt >= 0 ? argv.filter((_, i) => i !== floorAt && i !== floorAt + 1) : argv;
  for (const spec of specs) {
    const [name, rest] = spec.split('=');
    const [lcovDir, runDir, codeDir] = rest.split(',');
    if (!existsSync(lcovDir)) { rows.push(`| ${name} | no coverage data | | | | |`); problems.push(...checkFloor(name, null, floors[name])); continue; }
    const files = new Map();
    for (const f of readdirSync(lcovDir).filter((f) => f.endsWith('.info'))) parseLcov(readFileSync(join(lcovDir, f), 'utf8'), files);
    writeFileSync(join(lcovDir, 'merged.lcov'), toLcov(files));
    const t = totals(files);
    let unloaded = '';
    if (codeDir && existsSync(codeDir)) {
      const loaded = new Set([...files.keys()].map((k) => resolve(runDir, k)));
      const all = walk(codeDir).filter((p) => p.endsWith('.js')).map((p) => resolve(p));
      unloaded = `${all.filter((p) => !loaded.has(p)).length} of ${all.length}`;
    }
    const cov = coverageOf(t);
    problems.push(...checkFloor(name, cov, floors[name]));
    writeFileSync(join(lcovDir, 'summary.json'), JSON.stringify({ project: name, ...cov, totals: t, unloaded, floor: floors[name] || null }, null, 2) + '\n');
    rows.push(`| ${name} | ${pct(t.linesHit, t.lines)} (${t.linesHit}/${t.lines}) | ${pct(t.fnsHit, t.fns)} | ${pct(t.branchesHit, t.branches)} | ${t.files} | ${unloaded} |`);
  }
  const summary = ['## Test coverage', '',
    '| Project | Lines | Functions | Branches | Files loaded by tests | Compiled files no test loads |', '|---|---:|---:|---:|---:|---:|',
    ...rows, '',
    'Percentages cover the files the tests loaded. Not measured here: the agent (its tests run it as a separate process) and the frontend (its tests run components through Vite and the browser, which Node\'s coverage does not see).', ''].join('\n');
  const floorText = floorAt < 0 ? '' : problems.length
    ? ['### Coverage below the recorded floor: FAIL', '', ...problems.map((p) => `- ${p}`), ''].join('\n')
    : `Coverage is at or above the recorded floor (${Object.entries(floors).map(([n, f]) => `${n}: lines ${f.lines}%, functions ${f.functions}%, branches ${f.branches}%`).join('; ')}; tolerance ${FLOOR_TOLERANCE} points): PASS\n`;
  log(summary + floorText);
  if (summaryFile) appendFileSync(summaryFile, summary + floorText);
  for (const p of problems) log(`::error::${p}`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
