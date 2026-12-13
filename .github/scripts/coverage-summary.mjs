// Test coverage report: node .github/scripts/coverage-summary.mjs <name>=<lcov dir>,<test cwd>[,<code dir>] ...
//
// CI runs every test file on its own with Node's built-in coverage (--experimental-test-coverage, lcov
// reporter, one .info file per test file; their paths are relative to <test cwd>). This merges them per
// project: a line counts as covered if any test file ran it. It reports line, function and branch
// coverage over the files the tests loaded, and, given <code dir>, how many of the project's compiled files no test loaded at all (those are not
// in the percentages, so read the two together). Writes <lcov dir>/merged.lcov and, with
// GITHUB_STEP_SUMMARY set, a table. Reporting only: no threshold is enforced.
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
const pct = (hit, all) => (all ? `${((100 * hit) / all).toFixed(1)}%` : '–');

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rows = [];
  for (const spec of process.argv.slice(2)) {
    const [name, rest] = spec.split('=');
    const [lcovDir, runDir, codeDir] = rest.split(',');
    if (!existsSync(lcovDir)) { rows.push(`| ${name} | no coverage data | | | | |`); continue; }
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
    rows.push(`| ${name} | ${pct(t.linesHit, t.lines)} (${t.linesHit}/${t.lines}) | ${pct(t.fnsHit, t.fns)} | ${pct(t.branchesHit, t.branches)} | ${t.files} | ${unloaded} |`);
  }
  const summary = ['## Test coverage', '',
    '| Project | Lines | Functions | Branches | Files loaded by tests | Compiled files no test loads |', '|---|---:|---:|---:|---:|---:|',
    ...rows, '',
    'Percentages cover the files the tests loaded. Not measured here: the agent (its tests run it as a separate process) and the frontend (its tests run components through Vite and the browser, which Node\'s coverage does not see).', ''].join('\n');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
}
