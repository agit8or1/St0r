// Code-scanning gate: node .github/scripts/sarif-gate.mjs <sarif file or directory>...
//
// Fails on NEW high-confidence findings in SARIF reports (CodeQL, Gitleaks), so they block a pull
// request instead of only appearing in the Security tab. High confidence: the rule has
// security-severity >= 7.0 (high or critical) and precision "high" or "very-high". Every Gitleaks
// result counts (Gitleaks already skips what .gitleaksignore lists).
//
// New means not in .github/code-scanning-baseline.json: the CodeQL findings that existed when the gate
// was introduced, one entry per finding (rule, file and CodeQL's line fingerprint, never a whole rule
// or path), still visible in the Security tab and tracked for triage (roadmap SEC-12). Fixed findings
// are reported so their entries can be removed; `--write-baseline` rewrites the file from a report.
// A single finding can also be accepted in .github/code-scanning-exceptions.json: rule, file and line
// fingerprint (one finding, so a new finding of the same rule in the same file still blocks), a reason,
// an owner and an expiry date, after which it must be reviewed again. An unreadable report or a report without runs is an error, never a clean result.
// Findings are printed as ::error annotations and, with GITHUB_STEP_SUMMARY set, as a job summary.
import { readFileSync, readdirSync, statSync, existsSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export class GateError extends Error {}

export function loadSarif(paths) {
  const files = paths.flatMap((p) => (statSync(p).isDirectory()
    ? readdirSync(p).filter((f) => f.endsWith('.sarif')).map((f) => join(p, f)) : [p]));
  if (!files.length) throw new GateError(`no SARIF files in ${paths.join(', ')}`);
  return files.map((file) => {
    let doc;
    try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new GateError(`${file}: not JSON (${err.message})`); }
    if (!Array.isArray(doc?.runs) || !doc.runs.length) throw new GateError(`${file}: no runs`);
    return { file, doc };
  });
}

function ruleOf(run, result) {
  const rules = [...(run.tool?.driver?.rules || []), ...(run.tool?.extensions || []).flatMap((e) => e.rules || [])];
  if (result.rule?.index !== undefined && run.tool?.driver?.rules?.[result.rule.index]) return run.tool.driver.rules[result.rule.index];
  if (result.ruleIndex !== undefined && run.tool?.driver?.rules?.[result.ruleIndex]) return run.tool.driver.rules[result.ruleIndex];
  const id = result.ruleId || result.rule?.id;
  return rules.find((r) => r.id === id) || { id };
}

export function blocking(sarifs) {
  const out = [];
  for (const { doc } of sarifs) {
    for (const run of doc.runs) {
      const tool = String(run.tool?.driver?.name || 'unknown');
      for (const result of run.results || []) {
        if ((result.suppressions || []).some((s) => s.status === undefined || s.status === 'accepted')) continue;
        const rule = ruleOf(run, result);
        const props = rule.properties || {};
        const severity = Number(props['security-severity'] ?? NaN);
        const precision = String(props.precision || '');
        const level = result.level || rule.defaultConfiguration?.level || 'warning';
        const isSecretScan = tool.toLowerCase() === 'gitleaks';
        const high = isSecretScan || (severity >= 7 && /^(high|very-high)$/.test(precision));
        if (!high) continue;
        const loc = result.locations?.[0]?.physicalLocation;
        const line = loc?.region?.startLine || 0;
        out.push({
          tool, ruleId: result.ruleId || rule.id, file: loc?.artifactLocation?.uri || '', line, level,
          fingerprint: result.partialFingerprints?.primaryLocationLineHash || `line:${line}`,
          severity: Number.isNaN(severity) ? null : severity, message: String(result.message?.text || '').split('\n')[0].slice(0, 300),
        });
      }
    }
  }
  return out;
}

export function validateExceptions(list, today = new Date().toISOString().slice(0, 10)) {
  const problems = [];
  for (const [i, e] of list.entries()) {
    const where = `exception ${i + 1}`;
    if (!e.ruleId || !e.file) problems.push(`${where}: needs ruleId and file (no whole rules or directories)`);
    if (typeof e.fingerprint !== 'string' || !/^\S+$/.test(e.fingerprint)) problems.push(`${where}: needs the finding's fingerprint (one finding, not a whole file)`);
    if (/[*?]/.test(String(e.file || '')) || String(e.file || '').endsWith('/')) problems.push(`${where}: file must be one exact path`);
    if (!e.reason || String(e.reason).length < 20) problems.push(`${where}: needs a reason`);
    if (typeof e.owner !== 'string' || !e.owner.trim()) problems.push(`${where}: needs an owner (who answers for it and reviews it)`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(e.expires || ''))) problems.push(`${where}: needs expires (YYYY-MM-DD)`);
    else if (e.expires < today) problems.push(`${where}: expired on ${e.expires}`);
  }
  return problems;
}

export function applyExceptions(found, list) {
  return found.filter((f) => !list.some((e) => e.ruleId === f.ruleId && e.file === f.file && e.fingerprint === f.fingerprint));
}

const keyOf = (f) => `${f.ruleId}|${f.file}|${f.fingerprint}`;

/** Split findings into new ones and baselined ones; list baseline entries that were not found (fixed). */
export function applyBaseline(found, baseline) {
  const known = new Set(baseline.map(keyOf));
  const seen = new Set(found.map(keyOf));
  return {
    fresh: found.filter((f) => f.tool.toLowerCase() === 'gitleaks' || !known.has(keyOf(f))),
    baselined: found.filter((f) => f.tool.toLowerCase() !== 'gitleaks' && known.has(keyOf(f))),
    fixed: baseline.filter((b) => !seen.has(keyOf(b))),
  };
}

export function toBaseline(found) {
  return found.filter((f) => f.tool.toLowerCase() !== 'gitleaks')
    .map(({ ruleId, file, fingerprint }) => ({ ruleId, file, fingerprint }))
    .sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

function parseArgs(args) {
  const write = args.includes('--write-baseline');
  const bi = args.indexOf('--baseline');
  const baseFile = bi >= 0 ? resolve(args[bi + 1]) : null; // only the run the baseline was made from passes it
  const inputs = args.filter((a, i) => !a.startsWith('--') && !(bi >= 0 && i === bi + 1));
  if (write && !baseFile) throw new GateError('--write-baseline needs --baseline <file>');
  return { write, baseFile, inputs };
}

function summaryText(sarifs, { fresh, baselined, fixed, accepted, problems }) {
  const tools = [...new Set(sarifs.flatMap(({ doc }) => doc.runs.map((r) => r.tool?.driver?.name)))].join(', ');
  return [
    `## ${tools} gate`, '',
    fresh.length ? `**${fresh.length} new high-confidence finding(s):**` : 'No new high-confidence findings.', '',
    ...(fresh.length ? ['| Tool | Rule | Location | Severity |', '|---|---|---|---:|',
      ...fresh.map((f) => `| ${f.tool} | ${f.ruleId} | ${f.file}:${f.line} | ${f.severity ?? ''} |`), ''] : []),
    accepted ? `${accepted} finding(s) accepted in .github/code-scanning-exceptions.json (reviewed false positives, each with a reason and an expiry).` : '',
    baselined.length ? `${baselined.length} existing finding(s) from the baseline are still open (Security tab; roadmap SEC-12).` : '',
    fixed.length ? `${fixed.length} baseline entr${fixed.length === 1 ? 'y is' : 'ies are'} no longer found (fixed or moved): refresh the baseline with --write-baseline.` : '',
    ...problems.map((p) => `- ${p}`), '',
  ].join('\n');
}

/**
 * The command line: node sarif-gate.mjs [--baseline <file> [--write-baseline]] <sarif file or directory>...
 * Returns the exit code: 0 clean, 1 new findings or invalid exceptions, 2 the gate could not run.
 */
export function main(args, { root = resolve(fileURLToPath(import.meta.url), '../../..'), log = console.log,
  summaryFile = process.env.GITHUB_STEP_SUMMARY } = {}) {
  try {
    const { write, baseFile, inputs } = parseArgs(args);
    const exFile = join(root, '.github/code-scanning-exceptions.json');
    const exceptions = existsSync(exFile) ? JSON.parse(readFileSync(exFile, 'utf8')).exceptions || [] : [];
    const baselineDoc = baseFile && existsSync(baseFile) ? JSON.parse(readFileSync(baseFile, 'utf8')) : { findings: [] };
    const sarifs = loadSarif(inputs);
    const all = blocking(sarifs);
    const high = applyExceptions(all, exceptions);
    const accepted = all.length - high.length;
    if (write) {
      const findings = toBaseline(high);
      writeFileSync(baseFile, JSON.stringify({ _comment: baselineDoc._comment, findings }, null, 2) + '\n');
      log(`wrote ${findings.length} findings to ${baseFile}`);
      return 0;
    }
    const problems = validateExceptions(exceptions);
    const { fresh, baselined, fixed } = applyBaseline(high, baselineDoc.findings || []);
    for (const p of problems) log(`::error title=Code scanning exceptions::${p}`);
    for (const f of fresh) log(`::error file=${f.file},line=${f.line},title=${f.tool} ${f.ruleId}::${f.message}`);
    const summary = summaryText(sarifs, { fresh, baselined, fixed, accepted, problems });
    if (summaryFile) appendFileSync(summaryFile, summary);
    log(summary);
    return fresh.length || problems.length ? 1 : 0;
  } catch (err) {
    log(`::error title=Code scanning gate::${err.message}`);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
