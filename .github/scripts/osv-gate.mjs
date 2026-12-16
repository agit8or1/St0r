// OSV-Scanner gate for one project directory: node .github/scripts/osv-gate.mjs backend
//
// A second vulnerability source next to npm audit (audit-gate.mjs): OSV-Scanner reads the OSV
// database, which merges GitHub advisories with other sources. Every vulnerability in the lockfile
// must be fixed or accepted in .github/audit-exceptions.json, the same file and rules as npm audit
// (matched by GHSA id or any alias such as the CVE). A devOnly exception stops applying when the
// package is in the production tree. A scanner that fails, returns something unexpected, or scans
// fewer packages than the lockfile lists is an error, never a clean result. Roadmap SEC-14.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRules } from './audit-gate.mjs';

export class ScannerError extends Error {}

/** The packages OSV-Scanner reported for the lockfile; throws ScannerError unless the report covers it. */
export function scanned(report, lock) {
  if (!report || typeof report !== 'object' || !Array.isArray(report.results)) throw new ScannerError('OSV-Scanner produced no JSON report');
  const sources = report.results.filter(r => /package-lock\.json$/.test(String(r.source?.path || '')));
  if (sources.length !== 1) throw new ScannerError(`OSV-Scanner report covers ${sources.length} lockfiles, expected 1`);
  const packages = sources[0].packages;
  if (!Array.isArray(packages)) throw new ScannerError('OSV-Scanner report lists no packages (was --all-packages given?)');
  const locked = new Set(Object.entries(lock.packages || {}).filter(([path, p]) => path && !p.link)
    .map(([path, p]) => `${path.slice(path.lastIndexOf('node_modules/') + 13)}@${p.version}`));
  const seen = new Set(packages.map(p => `${p.package?.name}@${p.package?.version}`));
  const missing = [...locked].filter(k => !seen.has(k));
  if (locked.size && missing.length) throw new ScannerError(`OSV-Scanner did not scan ${missing.length} of ${locked.size} locked packages, e.g. ${missing.slice(0, 3).join(', ')}`);
  return packages;
}

/** One finding per (package, vulnerability group). */
export function findings(packages) {
  const out = [];
  for (const p of packages) {
    const vulns = p.vulnerabilities || [];
    for (const g of p.groups || []) {
      const names = [...new Set([...(g.ids || []), ...(g.aliases || [])])];
      const id = names.find(n => n.startsWith('GHSA-')) || names[0];
      const v = vulns.find(x => (g.ids || []).includes(x.id));
      out.push({
        name: p.package.name, version: p.package.version, id, names,
        severity: g.max_severity || 'unknown', title: v?.summary || '',
        prod: !(p.dependency_groups || []).includes('dev'),
      });
    }
  }
  return out;
}

export function evaluate(report, lock, exceptions, project, today = new Date().toISOString().slice(0, 10)) {
  const packages = scanned(report, lock);
  const rules = exceptions.filter(e => e.project === project);
  const problems = checkRules(rules);
  const used = new Set();
  const results = findings(packages).map(f => {
    const rule = rules.find(r => r.package === f.name && f.names.includes(r.advisory));
    let status = 'blocking', note = '';
    if (rule) {
      used.add(rule);
      if (rule.expires < today) note = `exception expired ${rule.expires}`;
      else if (rule.devOnly && f.prod) note = 'exception is devOnly but the package is in the production tree';
      else { status = 'accepted'; note = rule.reason; }
    }
    return { ...f, status, note, exposure: f.prod ? 'production' : 'dev/build only' };
  });
  return { results, problems, count: packages.length, unused: rules.filter(r => !used.has(r)) };
}

function main(project) {
  const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const lockPath = join(root, project, 'package-lock.json');
  if (!existsSync(lockPath)) throw new ScannerError('no package-lock.json to scan');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  const exceptions = JSON.parse(readFileSync(join(root, '.github/audit-exceptions.json'), 'utf8')).exceptions;

  let raw;
  try {
    raw = execFileSync(process.env.OSV_SCANNER || 'osv-scanner', ['scan', 'source', '--format', 'json', '--all-packages', '--verbosity', 'error', '-L', lockPath],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
  } catch (err) {
    // Exit 1 means it ran and found vulnerabilities; anything else (128: nothing scanned, 127: missing) is an error.
    if (err.status !== 1 || !err.stdout) throw new ScannerError(`OSV-Scanner failed (exit ${err.status}): ${String(err.stderr || err.message).slice(0, 500)}`);
    raw = err.stdout;
  }
  let report;
  try { report = JSON.parse(raw); } catch { throw new ScannerError(`OSV-Scanner output is not JSON: ${raw.slice(0, 200)}`); }

  const { results, problems, count, unused } = evaluate(report, lock, exceptions, project);
  const lines = [`### OSV-Scanner: \`${project}\` (${count} packages scanned)`, ''];
  if (results.length) {
    lines.push('| Status | Severity | Package | Vulnerability | Exposure | Note |', '| --- | --- | --- | --- | --- | --- |');
    for (const r of results) lines.push(`| ${r.status} | ${r.severity} | ${r.name} ${r.version} | ${r.names.join(', ')} | ${r.exposure} | ${r.note.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')} |`);
  } else {
    lines.push('No known vulnerabilities.');
  }
  // npm audit and OSV can differ; an exception only one of them matches is not stale, so this is informational.
  for (const rule of unused) lines.push('', `Exception not matched by OSV-Scanner: ${rule.package} ${rule.advisory}`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n\n');

  const blocking = results.filter(r => r.status === 'blocking');
  for (const p of problems) console.log(`::error::${project}: ${p}`);
  for (const r of blocking) console.log(`::error::${project}: ${r.id} (severity ${r.severity}) in ${r.name} ${r.version} (${r.exposure})${r.note ? ' - ' + r.note : ''}: ${r.title}`);
  return blocking.length || problems.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv[2] || '.');
  } catch (err) {
    console.log(`::error::${process.argv[2]}: ${err.message}`);
    process.exitCode = 2;
  }
}
