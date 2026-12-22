// Code quality baseline and ratchet: node .github/scripts/quality-gate.mjs [--json <file>] [--write-baseline]
//
// Measures St0r's production source (backend/src, frontend/src, agent/src and the repository scripts; tests,
// generated files and checksum-pinned third-party code under a vendor/ directory are left out — see
// docs/ENGINEERING_STANDARDS.md, "Vendored code") and compares it with .github/quality-baseline.json, so existing debt is
// recorded and new debt fails:
//   - complex functions: ESLint `complexity` above LIMITS.complexity, counted per file;
//   - long functions: ESLint `max-lines-per-function` above LIMITS.functionLines (blank and comment lines not
//     counted), per file;
//   - oversized modules: files above LIMITS.fileLines lines;
//   - duplicated code: share of significant lines inside a block of LIMITS.dupWindow lines that occurs more than
//     once in the measured source (see duplication());
//   - polling timers: setInterval( calls, per project (each one is periodic work that runs for as long as the
//     page or the service does).
// Fails (exit 1) when a file gains complex or long functions, a new file is oversized, an oversized file grows by
// more than LIMITS.fileGrowth over its recorded size, duplication rises more than LIMITS.dupTolerance points, or a
// project gains polling timers. Exit 2 when ESLint did not run: a measurement that did not happen is never a pass.
// --write-baseline records the current figures (keeping the coverage floors, which come from CI): do it only for
// debt that is reduced, or with the reason in the commit, as with the bundle budget.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIMITS = {
  complexity: 20, functionLines: 150, fileLines: 800, fileGrowth: 0.10,
  dupWindow: 10, dupTolerance: 0.25, dupTarget: 5,
};

const repo = resolve(import.meta.dirname, '..', '..');
const BASELINE = join(repo, '.github', 'quality-baseline.json');

// Where each project's source is and which ESLint configuration lints it (as in the Lint step of ci.yml).
const PROJECTS = [
  { name: 'backend', cwd: 'backend', eslint: 'backend/node_modules/.bin/eslint', args: [], src: ['src'] },
  { name: 'frontend', cwd: 'frontend', eslint: 'frontend/node_modules/.bin/eslint', args: [], src: ['src'] },
  { name: 'agent', cwd: 'agent', eslint: 'backend/node_modules/.bin/eslint', args: ['--config', '../backend/eslint.config.js'], src: ['src'] },
  { name: 'scripts', cwd: '.', eslint: 'backend/node_modules/.bin/eslint', args: ['--config', 'backend/eslint.config.js'], src: ['scripts', '.github/scripts'] },
];

const SOURCE = /\.(ts|tsx|mjs|js)$/;
const EXCLUDED = /(^|\/)(tests?|node_modules|dist|demo|vendor)\/|\.test\.mjs$|\.d\.ts$/;

/** Production source files of a project, from git (so build output and untracked files never count). */
export function projectFiles(project, list = (paths) => execFileSync('git', ['ls-files', '--', ...paths], { cwd: repo, encoding: 'utf8' })) {
  const roots = project.src.map((s) => join(project.cwd, s));
  return list(roots).split('\n').filter((f) => f && SOURCE.test(f) && !EXCLUDED.test(f)
    && (project.name !== 'scripts' || /^(scripts|\.github\/scripts)\/[^/]+$/.test(f)));
}

/** Per-file counts of complex and long functions from ESLint's JSON output (paths made repository-relative). */
export function parseEslint(results, root = repo) {
  const out = {};
  for (const r of results) {
    const file = relative(root, r.filePath);
    for (const m of r.messages) {
      if (m.fatal) throw new Error(`ESLint could not parse ${file}: ${m.message}`);
      const key = m.ruleId === 'complexity' ? 'complexFunctions' : m.ruleId === 'max-lines-per-function' ? 'longFunctions' : null;
      if (!key) continue;
      out[file] ??= { complexFunctions: 0, longFunctions: 0 };
      out[file][key]++;
    }
  }
  return out;
}

const significant = (line) => {
  const t = line.trim();
  if (!t || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || /^import\s/.test(t)) return null;
  // Brackets, closing tags and short fragments (`});`, `</div>`, `} else {`) say nothing about duplication.
  if (t.replace(/\W/g, '').length < 4) return null;
  return t.replace(/\s+/g, ' ');
};

/**
 * Duplicated code: the share of significant lines (not blank, comment, import or bracket-only) that lie inside a
 * run of `window` consecutive significant lines repeated elsewhere, in the same file or another one.
 * files: Map<path, text>. Returns { lines, duplicated, percent, blocks: [{ files, lines }] } (largest first).
 */
export function duplication(files, window = LIMITS.dupWindow) {
  const seen = new Map();
  const norm = new Map();
  let lines = 0;
  for (const [file, text] of files) {
    const sig = text.split('\n').map(significant).filter((l) => l !== null);
    norm.set(file, sig);
    lines += sig.length;
    for (let i = 0; i + window <= sig.length; i++) {
      const key = sig.slice(i, i + window).join('\n');
      if (!seen.has(key)) seen.set(key, []);
      seen.get(key).push([file, i]);
    }
  }
  const marked = new Map([...norm].map(([f, sig]) => [f, new Uint8Array(sig.length)]));
  const pairs = new Map();
  for (const at of seen.values()) {
    if (at.length < 2) continue;
    for (const [f, i] of at) marked.get(f).fill(1, i, i + window);
    const key = [...new Set(at.map(([f]) => f))].sort().join(' · ');
    pairs.set(key, (pairs.get(key) || 0) + 1);
  }
  let duplicated = 0;
  for (const m of marked.values()) for (const v of m) duplicated += v;
  const percent = lines ? Math.round((1000 * duplicated) / lines) / 10 : 0;
  const blocks = [...pairs].map(([f, n]) => ({ files: f, windows: n })).sort((a, b) => b.windows - a.windows).slice(0, 10);
  return { lines, duplicated, percent, blocks };
}

/** Measure every project. eslint(project, files) returns ESLint's JSON results. */
export function measure({ eslint = runEslint, read = (f) => readFileSync(join(repo, f), 'utf8'), list } = {}) {
  const files = {};
  const polling = {};
  const all = new Map();
  for (const p of PROJECTS) {
    const paths = projectFiles(p, list);
    if (!paths.length) throw new Error(`no source files found for ${p.name}`);
    const counts = parseEslint(eslint(p, paths));
    polling[p.name] = 0;
    for (const f of paths) {
      const text = read(f);
      all.set(f, text);
      const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
      // Calls in code only: a comment that mentions one is not a timer.
      const code = text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
      polling[p.name] += (code.match(/\bsetInterval\(/g) || []).length;
      const c = counts[f] || { complexFunctions: 0, longFunctions: 0 };
      if (c.complexFunctions || c.longFunctions || lines > LIMITS.fileLines) files[f] = { lines, ...c };
    }
  }
  const dup = duplication(all);
  return {
    limits: LIMITS,
    sourceFiles: all.size,
    sourceLines: [...all.values()].reduce((n, t) => n + t.split('\n').length, 0),
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))),
    duplication: { percent: dup.percent, lines: dup.lines, duplicated: dup.duplicated, blocks: dup.blocks },
    polling,
  };
}

export function runEslint(project, paths) {
  const cwd = join(repo, project.cwd);
  const rel = paths.map((f) => relative(cwd, join(repo, f)));
  const args = [...project.args, '--format', 'json', '--no-warn-ignored',
    '--rule', `complexity: [warn, ${LIMITS.complexity}]`,
    '--rule', `max-lines-per-function: [warn, { max: ${LIMITS.functionLines}, skipBlankLines: true, skipComments: true }]`,
    ...rel];
  let stdout;
  try {
    stdout = execFileSync(join(repo, project.eslint), args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20 });
  } catch (err) {
    // ESLint exits 1 when it reports lint errors (the Lint step fails on those); output is still complete.
    if (err.status !== 1 || !err.stdout) throw new Error(`ESLint did not run for ${project.name}: ${err.message}`, { cause: err });
    stdout = err.stdout;
  }
  return JSON.parse(stdout);
}

/** Problems: the current measurement against the baseline. */
export function compare(baseline, current, limits = LIMITS) {
  const problems = [];
  for (const [file, cur] of Object.entries(current.files)) {
    const base = baseline.files?.[file];
    for (const key of ['complexFunctions', 'longFunctions']) {
      const was = base?.[key] || 0;
      if (cur[key] > was) {
        const what = key === 'complexFunctions' ? `function(s) with a complexity above ${limits.complexity}` : `function(s) longer than ${limits.functionLines} lines`;
        problems.push(`${file}: ${cur[key]} ${what} (recorded: ${was})`);
      }
    }
    if (cur.lines > limits.fileLines) {
      if (!base || base.lines <= limits.fileLines) problems.push(`${file}: ${cur.lines} lines, over the ${limits.fileLines}-line limit for a module`);
      else if (cur.lines > Math.round(base.lines * (1 + limits.fileGrowth))) {
        problems.push(`${file}: grew from ${base.lines} to ${cur.lines} lines; an oversized module may grow at most ${limits.fileGrowth * 100}%`);
      }
    }
  }
  const dupWas = baseline.duplication?.percent ?? 0;
  if (current.duplication.percent > dupWas + limits.dupTolerance) {
    problems.push(`duplicated code ${current.duplication.percent}% (recorded: ${dupWas}%, tolerance ${limits.dupTolerance} points)`);
  }
  for (const [project, n] of Object.entries(current.polling)) {
    const was = baseline.polling?.[project] ?? 0;
    if (n > was) problems.push(`${project}: ${n} setInterval timers (recorded: ${was}); new polling needs a reason and a baseline update`);
  }
  return problems;
}

export function summary(current, baseline, problems) {
  const improved = Object.entries(baseline.files || {}).filter(([f, b]) => {
    const c = current.files[f];
    return !c || c.complexFunctions < b.complexFunctions || c.longFunctions < b.longFunctions;
  }).length;
  const count = (k) => Object.values(current.files).reduce((n, f) => n + f[k], 0);
  return ['## Code quality', '',
    `Status: **${problems.length ? 'FAIL' : 'PASS'}** (compared with .github/quality-baseline.json)`, '',
    '| Measure | Now | Recorded | Limit or target |', '|---|---:|---:|---|',
    `| Production source files | ${current.sourceFiles} | ${baseline.sourceFiles ?? '–'} | |`,
    `| Functions above complexity ${LIMITS.complexity} | ${count('complexFunctions')} | ${sum(baseline, 'complexFunctions')} | none new per file |`,
    `| Functions over ${LIMITS.functionLines} lines | ${count('longFunctions')} | ${sum(baseline, 'longFunctions')} | none new per file |`,
    `| Modules over ${LIMITS.fileLines} lines | ${Object.values(current.files).filter((f) => f.lines > LIMITS.fileLines).length} | ${Object.values(baseline.files || {}).filter((f) => f.lines > LIMITS.fileLines).length} | none new; at most ${LIMITS.fileGrowth * 100}% growth |`,
    `| Duplicated code | ${current.duplication.percent}% | ${baseline.duplication?.percent ?? '–'}% | below ${LIMITS.dupTarget}% |`,
    ...Object.entries(current.polling).map(([p, n]) => `| Polling timers (${p}) | ${n} | ${baseline.polling?.[p] ?? '–'} | none new |`),
    '', improved ? `${improved} recorded file(s) improved: run \`node .github/scripts/quality-gate.mjs --write-baseline\` to lock the improvement in.` : '',
    ...(problems.length ? ['', '### Regressions', '', ...problems.map((p) => `- ${p}`)] : []), ''].join('\n');
}

const sum = (b, k) => Object.values(b.files || {}).reduce((n, f) => n + (f[k] || 0), 0);

/** The recorded baseline, or null when there is none. Read directly (no exists-then-read race). */
function readBaseline(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * The command line: [--json <file>] [--write-baseline]. Returns the exit code: 0 within the baseline, 1 new debt,
 * 2 not measured or no baseline.
 */
export function main(args, { measureFn = measure, baselinePath = BASELINE, log = console.log, summaryFile = process.env.GITHUB_STEP_SUMMARY } = {}) {
  let current;
  try {
    current = measureFn();
  } catch (err) {
    log(`::error::Code quality was not measured: ${err.message}`);
    return 2;
  }
  const jsonAt = args.indexOf('--json');
  if (jsonAt >= 0) writeFileSync(args[jsonAt + 1], JSON.stringify(current, null, 2) + '\n');
  if (args.includes('--write-baseline')) {
    const old = readBaseline(baselinePath) || {};
    const { limits: _limits, ...rest } = current;
    writeFileSync(baselinePath, JSON.stringify({ updated: new Date().toISOString().slice(0, 10), ...rest, coverage: old.coverage }, null, 2) + '\n');
    log(`Baseline written to ${relative(repo, baselinePath)}`);
    return 0;
  }
  const baseline = readBaseline(baselinePath);
  if (!baseline) {
    log(`::error::${relative(repo, baselinePath)} is missing`);
    return 2;
  }
  const problems = compare(baseline, current);
  const text = summary(current, baseline, problems);
  log(text);
  if (summaryFile) appendFileSync(summaryFile, text);
  for (const p of problems) log(`::error::${p}`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
