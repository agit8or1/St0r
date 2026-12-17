// Test result totals: node .github/scripts/test-summary.mjs <log dir> [<out.json>]
//
// The Test step of ci.yml writes each test file's output to <log dir>/<project>--<file>.log. Node's test runner
// ends each with its totals, in the spec reporter's form ("ℹ pass 12") or TAP's ("# pass 12"). This adds them up
// per project and overall, writes them as JSON (for the weekly audit report) and, with GITHUB_STEP_SUMMARY set, as
// a table. A log without totals means the file crashed or was killed before finishing: it is listed as
// "no result", never counted as passed. Reporting only; the Test step's own exit status decides pass or fail.
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEYS = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];

/** Totals from one file's output, or null when it has none. The last value of each counter wins. */
export function parseTotals(text) {
  const out = {};
  for (const m of text.matchAll(/^\s*(?:ℹ|#) (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$/gm)) out[m[1]] = Number(m[2]);
  return 'tests' in out ? Object.fromEntries(KEYS.map((k) => [k, out[k] || 0])) : null;
}

/** logs: [{ name: '<project>--<file>.log', text }]. */
export function summarize(logs) {
  const zero = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
  const total = zero();
  const projects = {};
  const noResult = [];
  const failed = [];
  for (const { name, text } of logs) {
    const [project, file] = name.replace(/\.log$/, '').split('--');
    projects[project] ??= { files: 0, ...zero() };
    projects[project].files++;
    const t = parseTotals(text);
    if (!t) { noResult.push(`${project}/${file}`); continue; }
    if (t.fail || t.cancelled) failed.push(`${project}/${file}`);
    for (const k of KEYS) { projects[project][k] += t[k]; total[k] += t[k]; }
  }
  return { total, projects, noResult, failed, files: logs.length };
}

export function markdown(s) {
  const row = (name, t) => `| ${name} | ${t.files ?? s.files} | ${KEYS.map((k) => t[k]).join(' | ')} |`;
  return ['## Tests', '', '| Project | Files | Tests | Passed | Failed | Cancelled | Skipped | Todo |', '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(s.projects).map(([p, t]) => row(p, t)), row('**Total**', s.total), '',
    s.noResult.length ? `**No result** (crashed or killed before its totals): ${s.noResult.join(', ')}` : 'Every test file reported its totals.', ''].join('\n');
}

/** The command line: <log dir> [<out.json>]. */
export function main([dir, out], { log = console.log, summaryFile = process.env.GITHUB_STEP_SUMMARY } = {}) {
  const logs = readdirSync(dir).filter((f) => f.endsWith('.log')).sort().map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));
  const s = summarize(logs);
  if (out) writeFileSync(out, JSON.stringify(s, null, 2) + '\n');
  const text = markdown(s);
  log(text);
  if (summaryFile) appendFileSync(summaryFile, text);
  return s;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
