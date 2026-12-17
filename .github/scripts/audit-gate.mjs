// npm audit gate for one project directory: node .github/scripts/audit-gate.mjs backend
//
// Every advisory in the lockfile must either be fixed or be listed in
// .github/audit-exceptions.json with a reason, an owner and an expiry date. An exception marked
// devOnly stops applying the moment the vulnerable package reaches the production tree.
// A scanner that fails, returns something unexpected, or scans nothing is an error,
// never a clean result.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export class ScannerError extends Error {}

const GHSA = /GHSA(-[23456789cfghjmpqrvwx]{4}){3}/;

// Throws ScannerError unless `report` is a complete npm audit v2 report.
export function checkReport(report, lock) {
  if (!report || typeof report !== 'object') throw new ScannerError('npm audit produced no JSON report');
  if (report.error) {
    const { summary, detail, code } = report.error;
    throw new ScannerError(`npm audit failed: ${summary || detail || code || 'no detail given (registry unreachable?)'}`);
  }
  if (report.auditReportVersion !== 2 || typeof report.vulnerabilities !== 'object' || !report.metadata?.dependencies) {
    throw new ScannerError('npm audit report is not in the expected v2 format');
  }
  const locked = Object.keys(lock.packages || {}).filter(path => path !== '').length;
  if (locked > 0 && !(report.metadata.dependencies.total > 0)) {
    throw new ScannerError(`npm audit scanned 0 dependencies but the lockfile lists ${locked}`);
  }
}

// One finding per (package, advisory), with the lockfile paths it occurs at.
export function findings(report, lock) {
  const out = [];
  for (const [name, vuln] of Object.entries(report.vulnerabilities)) {
    for (const via of vuln.via) {
      if (typeof via !== 'object') continue; // propagated from a dependency; reported there
      const id = (String(via.url || '').match(GHSA) || [String(via.source)])[0];
      const nodes = vuln.nodes || [];
      const prod = nodes.filter(node => !lock.packages?.[node]?.dev);
      out.push({ name, id, severity: via.severity, range: via.range, title: via.title, nodes, prod });
    }
  }
  return out;
}

// Problems with the exceptions for one project. Each needs the package, the advisory, a reason, an
// owner (the person or team who answers for it and reviews it) and an expiry. Shared with osv-gate.mjs.
export function checkRules(rules) {
  const problems = [];
  for (const rule of rules) {
    for (const key of ['package', 'advisory', 'reason', 'owner', 'expires']) {
      if (!rule[key] || typeof rule[key] !== 'string' || !rule[key].trim()) problems.push(`exception ${JSON.stringify(rule)} is missing "${key}"`);
    }
    if (rule.expires && !/^\d{4}-\d{2}-\d{2}$/.test(rule.expires)) problems.push(`exception ${rule.advisory}: expires must be YYYY-MM-DD`);
  }
  return problems;
}

export function evaluate(report, lock, exceptions, project, today = new Date().toISOString().slice(0, 10)) {
  checkReport(report, lock);
  const rules = exceptions.filter(e => e.project === project);
  const problems = checkRules(rules);
  const used = new Set();
  const results = findings(report, lock).map(f => {
    const rule = rules.find(r => r.package === f.name && r.advisory === f.id);
    let status = 'blocking', note = '';
    if (rule) {
      used.add(rule);
      if (rule.expires < today) note = `exception expired ${rule.expires}`;
      else if (rule.devOnly && f.prod.length) note = `exception is devOnly but reaches production via ${f.prod.join(', ')}`;
      else { status = 'accepted'; note = rule.reason; }
    }
    return { ...f, status, note, exposure: f.prod.length ? 'production' : 'dev/build only' };
  });
  const stale = rules.filter(rule => !used.has(rule));
  return { results, problems, stale };
}

// Runs npm audit on the lockfile only (no install) and returns its raw JSON output.
function npmAudit(dir) {
  try {
    return execFileSync('npm', ['audit', '--json', '--package-lock-only'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    // npm audit exits non-zero when it finds anything; the report decides
    if (!err.stdout) throw new ScannerError(`npm audit did not run: ${err.stderr || err.message}`);
    return err.stdout;
  }
}

/**
 * Audits one project and returns the exit code: 0 clean, 1 blocking advisories or invalid exceptions,
 * 2 the scan could not run. `audit` (npm audit) and the output targets can be replaced for tests.
 */
export function main(project, { root = resolve(fileURLToPath(new URL('../..', import.meta.url))), audit = npmAudit,
  log = console.log, summaryFile = process.env.GITHUB_STEP_SUMMARY } = {}) {
  try {
    return gate(project, { root, audit, log, summaryFile });
  } catch (err) {
    log(`::error::${project}: ${err.message}`);
    return 2;
  }
}

function gate(project, { root, audit, log, summaryFile }) {
  const dir = join(root, project);
  const lockPath = join(dir, 'package-lock.json');
  if (!existsSync(lockPath)) throw new ScannerError('no package-lock.json to audit');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  const exceptions = JSON.parse(readFileSync(join(root, '.github/audit-exceptions.json'), 'utf8')).exceptions;

  const raw = audit(dir);
  let report;
  try { report = JSON.parse(raw); } catch { throw new ScannerError(`npm audit output is not JSON: ${raw.slice(0, 200)}`); }

  const { results, problems, stale } = evaluate(report, lock, exceptions, project);
  const lines = [`### npm audit: \`${project}\` (${report.metadata.dependencies.total} dependencies scanned)`, ''];
  if (results.length) {
    lines.push('| Status | Severity | Package | Advisory | Exposure | Note |', '| --- | --- | --- | --- | --- | --- |');
    for (const r of results) lines.push(`| ${r.status} | ${r.severity} | ${r.name} ${r.range} | ${r.id} | ${r.exposure} | ${r.note.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')} |`);
  } else {
    lines.push('No known advisories.');
  }
  for (const rule of stale) lines.push('', `Stale exception (no longer matches anything, remove it): ${rule.package} ${rule.advisory}`);
  log(lines.join('\n'));
  if (summaryFile) appendFileSync(summaryFile, lines.join('\n') + '\n\n');
  for (const rule of stale) log(`::warning::${project}: stale audit exception ${rule.package} ${rule.advisory}`);

  const blocking = results.filter(r => r.status === 'blocking');
  for (const p of problems) log(`::error::${project}: ${p}`);
  for (const r of blocking) log(`::error::${project}: ${r.severity} ${r.name} ${r.id} (${r.exposure})${r.note ? ' - ' + r.note : ''}: ${r.title}`);
  return blocking.length || problems.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv[2] || '.');
}
