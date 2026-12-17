// Deprecated, outdated and unmaintained components: node .github/scripts/dependency-health.mjs [--json <file>]
//
// For the weekly review. Vulnerabilities are the npm audit and OSV-Scanner gates' job (dependency-audit.yml); this
// reports what they do not:
//   - direct dependencies (runtime and development) of every package whose locked version is deprecated on npm,
//     is a major version behind the latest release, or whose latest release is over STALE_DAYS old;
//   - the Node.js major the installer installs (install.sh NODE_MAJOR) against the Node.js release schedule: past
//     its end of life fails, within NODE_EOL_WARN_DAYS of it is a warning.
// Status: FAIL (a deprecated dependency or an unsupported Node.js), WARNING (outdated or stale), PASS, or UNAVAILABLE
// when the registry or the schedule could not be read (never PASS). Exit 0 except for UNAVAILABLE (2) and FAIL (1).
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STALE_DAYS = 2 * 365;
export const NODE_EOL_WARN_DAYS = 180;
const PROJECTS = ['backend', 'frontend', 'agent', 'scripts/demo'];
const SCHEDULE = 'https://raw.githubusercontent.com/nodejs/Release/main/schedule.json';
const repo = resolve(import.meta.dirname, '..', '..');

const major = (v) => Number(String(v).replace(/^[^\d]*/, '').split('.')[0]);

/** Direct dependencies of a package with the versions its lockfile pins. */
export function directDependencies(pkg, lock) {
  const out = [];
  for (const [scope, deps] of [['runtime', pkg.dependencies], ['development', pkg.devDependencies]]) {
    for (const name of Object.keys(deps || {})) {
      const version = lock.packages?.[`node_modules/${name}`]?.version;
      if (version) out.push({ name, version, scope });
    }
  }
  return out;
}

/** Findings for one dependency from its registry data ({ deprecated, latest, latestTime }). */
export function assess(dep, info, now = Date.now()) {
  const findings = [];
  if (info.deprecated) findings.push({ level: 'FAIL', what: `deprecated: ${String(info.deprecated).slice(0, 160)}` });
  if (info.latest && major(info.latest) > major(dep.version)) findings.push({ level: 'WARNING', what: `major update available: ${dep.version} → ${info.latest}` });
  if (info.latestTime && now - Date.parse(info.latestTime) > STALE_DAYS * 86400e3) {
    findings.push({ level: 'WARNING', what: `no release since ${info.latestTime.slice(0, 10)}` });
  }
  return findings;
}

/** The Node.js major against the release schedule ({ "v22": { end: "2027-04-30", ... } }). */
export function assessNode(nodeMajor, schedule, now = Date.now()) {
  const entry = schedule[`v${nodeMajor}`];
  if (!entry) return { level: 'WARNING', what: `Node.js ${nodeMajor} is not in the release schedule` };
  // Only a well-formed date is used, and the report carries the date as reformatted here, never the raw text.
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(entry.end));
  if (!match) return { level: 'UNAVAILABLE', what: `Node.js ${nodeMajor}: the release schedule has no valid end-of-life date` };
  const endMs = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const end = new Date(endMs).toISOString().slice(0, 10);
  const days = Math.floor((endMs - now) / 86400e3);
  if (days < 0) return { level: 'FAIL', what: `Node.js ${nodeMajor} reached end of life on ${end}` };
  if (days <= NODE_EOL_WARN_DAYS) return { level: 'WARNING', what: `Node.js ${nodeMajor} reaches end of life on ${end} (${days} days)` };
  return { level: 'PASS', what: `Node.js ${nodeMajor} is supported until ${end}` };
}

export function status(findings) {
  if (findings.some((f) => f.level === 'UNAVAILABLE')) return 'UNAVAILABLE';
  if (findings.some((f) => f.level === 'FAIL')) return 'FAIL';
  if (findings.some((f) => f.level === 'WARNING')) return 'WARNING';
  return 'PASS';
}

/** Registry data for one locked version: { deprecated, latest, latestTime }. */
export function registry(name, version, exec = execFileSync) {
  const out = exec('npm', ['view', `${name}@${version}`, 'deprecated', 'dist-tags.latest', 'time', '--json'],
    { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] });
  const v = out.trim() ? JSON.parse(out) : {};
  const latest = v['dist-tags.latest'];
  return { deprecated: v.deprecated, latest, latestTime: v.time?.[latest] };
}

// A Markdown table cell: backslashes first, then pipes, so neither can end the cell early.
const cell = (s) => String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

export function markdown(result) {
  return ['## Dependency health', '', `Status: **${result.status}** (${result.checked} direct dependencies checked; ${result.node.what})`, '',
    ...(result.findings.length ? ['| Level | Project | Package | Scope | Finding |', '|---|---|---|---|---|',
      ...result.findings.map((f) => `| ${f.level} | ${f.project} | ${f.package} | ${f.scope} | ${cell(f.what)} |`)] : ['No deprecated, outdated or stale direct dependencies.']), ''].join('\n');
}

/** The command line: [--json <file>]. Returns { result, code }; code 0 PASS or WARNING, 1 FAIL, 2 UNAVAILABLE. */
export async function main(args, {
  projects = PROJECTS, read = (f) => readFileSync(join(repo, f), 'utf8'), lookup = registry, fetchFn = fetch,
  log = console.log, summaryFile = process.env.GITHUB_STEP_SUMMARY,
} = {}) {
  const findings = [];
  let checked = 0;
  for (const project of projects) {
    const json = (f) => JSON.parse(read(join(project, f)));
    for (const dep of directDependencies(json('package.json'), json('package-lock.json'))) {
      const where = { project, package: `${dep.name}@${dep.version}`, scope: dep.scope };
      try {
        for (const f of assess(dep, lookup(dep.name, dep.version))) findings.push({ ...where, ...f });
        checked++;
      } catch (err) {
        findings.push({ ...where, level: 'UNAVAILABLE', what: `registry not readable: ${err.message.split('\n')[0]}` });
      }
    }
  }
  const nodeMajor = Number(/^\s*NODE_MAJOR=(\d+)/m.exec(read('install.sh'))?.[1]);
  const runtime = { project: 'runtime', package: `node@${nodeMajor}`, scope: 'runtime' };
  try {
    if (!nodeMajor) throw new Error('NODE_MAJOR not found in install.sh');
    const res = await fetchFn(SCHEDULE, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    findings.push({ ...runtime, ...assessNode(nodeMajor, await res.json()) });
  } catch (err) {
    findings.push({ ...runtime, level: 'UNAVAILABLE', what: `Node.js release schedule not readable: ${err.message}` });
  }
  const result = { status: status(findings), checked, findings: findings.filter((f) => f.level !== 'PASS'), node: findings.find((f) => f.project === 'runtime') };
  const jsonAt = args.indexOf('--json');
  if (jsonAt >= 0) writeFileSync(args[jsonAt + 1], JSON.stringify(result, null, 2) + '\n');
  const text = markdown(result);
  log(text);
  if (summaryFile) appendFileSync(summaryFile, text);
  return { result, code: result.status === 'UNAVAILABLE' ? 2 : result.status === 'FAIL' ? 1 : 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit((await main(process.argv.slice(2))).code);
