// Lockfile verification for one project: node .github/scripts/lockfile-check.mjs backend
//
// Fails when the project's package-lock.json
//   - is missing, or is not lockfileVersion 3,
//   - does not match package.json (a dependency added, removed or re-ranged without updating the lock),
//   - lists a package without an https://registry.npmjs.org tarball or without a sha512 integrity hash
//     (a git, file, http or other-registry source, or an unpinned entry).
// The match check asks npm to recompute the lock without touching the network or node_modules
// (--package-lock-only --offline is not used: npm may need metadata) and compares the result.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, cpSync, rmSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const REGISTRY = 'https://registry.npmjs.org/';

/** Problems with the entries themselves (source and integrity). */
export function checkEntries(lock) {
  const problems = [];
  if (lock.lockfileVersion !== 3) problems.push(`lockfileVersion is ${lock.lockfileVersion}, expected 3`);
  for (const [path, entry] of Object.entries(lock.packages || {})) {
    // The project itself, workspace links, and packages bundled inside another package's tarball (that
    // tarball's integrity hash covers them).
    if (path === '' || entry.link || entry.inBundle) continue;
    if (!path.includes('node_modules/')) continue;
    if (!entry.resolved) { problems.push(`${path}: no resolved tarball`); continue; }
    if (!entry.resolved.startsWith(REGISTRY)) problems.push(`${path}: resolved from ${entry.resolved.split('/').slice(0, 3).join('/')}, not the npm registry`);
    if (!/^sha512-[A-Za-z0-9+/]+=*$/.test(String(entry.integrity || ''))) problems.push(`${path}: no sha512 integrity hash`);
  }
  return problems;
}

/** Problems with the lock matching package.json: direct dependencies and their ranges. */
export function checkManifest(pkg, lock) {
  const problems = [];
  const root = lock.packages?.[''] || {};
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const want = pkg[field] || {};
    const have = root[field] || {};
    for (const [name, range] of Object.entries(want)) {
      if (have[name] !== range) problems.push(`${field}.${name}: package.json has ${range}, lock has ${have[name] ?? 'nothing'}`);
      else if (field !== 'peerDependencies' && !lock.packages[`node_modules/${name}`]) problems.push(`${name} is not installed by the lock`);
    }
    for (const name of Object.keys(have)) if (!(name in want)) problems.push(`${field}.${name}: in the lock but not in package.json`);
  }
  if (JSON.stringify(pkg.overrides || {}) !== JSON.stringify(lock.packages?.['']?.overrides || pkg.overrides || {})) {
    problems.push('overrides differ between package.json and the lock');
  }
  return problems;
}

/** Let npm recompute the lock in a scratch copy; any difference means the committed lock is stale. */
export function recompute(dir) {
  const work = mkdtempSync(join(tmpdir(), 'lockcheck-'));
  try {
    for (const f of ['package.json', 'package-lock.json', '.npmrc']) if (existsSync(join(dir, f))) cpSync(join(dir, f), join(work, f));
    execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: work, stdio: 'pipe' });
    const before = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
    const after = JSON.parse(readFileSync(join(work, 'package-lock.json'), 'utf8'));
    const changed = [];
    const keys = new Set([...Object.keys(before.packages || {}), ...Object.keys(after.packages || {})]);
    for (const k of keys) {
      const a = before.packages?.[k]; const b = after.packages?.[k];
      if (!a || !b || a.version !== b.version || a.integrity !== b.integrity) changed.push(k || '(root)');
    }
    return changed;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const project = process.argv[2];
  const root = resolve(fileURLToPath(import.meta.url), '../../..');
  const dir = join(root, project || '');
  const lockPath = join(dir, 'package-lock.json');
  if (!project || !existsSync(join(dir, 'package.json'))) { console.log(`::error::no package.json in ${dir}`); process.exit(2); }
  if (!existsSync(lockPath)) { console.log(`::error title=Lockfile::${project}: package-lock.json is missing`); process.exit(1); }
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  const problems = [...checkManifest(pkg, lock), ...checkEntries(lock)];
  if (!problems.length) {
    const changed = recompute(dir);
    if (changed.length) problems.push(`npm would change ${changed.length} lock entries (${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', …' : ''}): run npm install and commit package-lock.json`);
  }
  const packages = Object.keys(lock.packages || {}).filter((p) => p.includes('node_modules/')).length;
  for (const p of problems) console.log(`::error title=Lockfile (${project})::${p}`);
  const line = problems.length ? `**${project}**: ${problems.length} lockfile problem(s)` : `**${project}**: lockfile matches package.json; ${packages} packages, all from the npm registry with sha512 integrity`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
  process.exit(problems.length ? 1 : 0);
}
