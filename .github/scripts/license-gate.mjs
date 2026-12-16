// Dependency licence gate for one project directory: node .github/scripts/license-gate.mjs backend
//
// Checks the licence of every package in the project's lockfile against .github/license-policy.json:
// `allowed` licences anywhere, `allowedDevOnly` only for packages outside the production tree, and
// per-version exceptions (with the licence checked by hand, a reason, an owner and an expiry) for
// packages whose lockfile entry has no usable licence. SPDX expressions are evaluated: OR needs one
// acceptable licence, AND needs all. A package with no licence, an unknown one or a malformed
// expression fails. Roadmap SEC-15.
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export class PolicyError extends Error {}

/** Parses an SPDX licence expression into a tree; throws PolicyError if it is malformed. */
export function parseSpdx(text) {
  const tokens = String(text).match(/\(|\)|[^\s()]+/g) || [];
  let i = 0;
  const peek = () => tokens[i];
  function primary() {
    const t = tokens[i++];
    if (t === undefined) throw new PolicyError(`incomplete licence expression "${text}"`);
    if (t === '(') {
      const node = or();
      if (tokens[i++] !== ')') throw new PolicyError(`unbalanced parentheses in "${text}"`);
      return node;
    }
    if (/^(AND|OR|WITH|\))$/i.test(t)) throw new PolicyError(`unexpected "${t}" in "${text}"`);
    let id = t;
    if (/^WITH$/i.test(peek() || '')) { i++; const ex = tokens[i++]; if (!ex || ex === '(' || ex === ')') throw new PolicyError(`WITH needs an exception in "${text}"`); id = `${t} WITH ${ex}`; }
    return { id };
  }
  function and() { let node = primary(); while (/^AND$/i.test(peek() || '')) { i++; node = { and: [node, primary()] }; } return node; }
  function or() { let node = and(); while (/^OR$/i.test(peek() || '')) { i++; node = { or: [node, and()] }; } return node; }
  const tree = or();
  if (i !== tokens.length) throw new PolicyError(`unexpected "${tokens[i]}" in "${text}"`);
  return tree;
}

/** Whether the expression tree is acceptable when every licence id in `ok` is. */
export function acceptable(tree, ok) {
  if (tree.or) return tree.or.some(t => acceptable(t, ok));
  if (tree.and) return tree.and.every(t => acceptable(t, ok));
  return ok.has(tree.id) || (tree.id.endsWith('+') && ok.has(tree.id.slice(0, -1)));
}

export function licenseOf(entry) {
  const l = entry.license;
  if (typeof l === 'string' && l.trim()) return l.trim();
  if (l && typeof l === 'object' && typeof l.type === 'string') return l.type;
  return '';
}

export function checkPolicy(policy, today = new Date().toISOString().slice(0, 10)) {
  const problems = [];
  if (!Array.isArray(policy?.allowed) || !policy.allowed.length) problems.push('license-policy.json: "allowed" must list licences');
  for (const [n, e] of (policy?.exceptions || []).entries()) {
    const where = `licence exception ${n + 1} (${e.package || '?'})`;
    for (const key of ['project', 'package', 'version', 'license', 'reason', 'owner', 'expires']) {
      if (typeof e[key] !== 'string' || !e[key].trim()) problems.push(`${where}: missing "${key}"`);
    }
    if (e.expires && !/^\d{4}-\d{2}-\d{2}$/.test(e.expires)) problems.push(`${where}: expires must be YYYY-MM-DD`);
    else if (e.expires && e.expires < today) problems.push(`${where}: expired on ${e.expires}`);
  }
  return problems;
}

export function evaluate(lock, policy, project, today = new Date().toISOString().slice(0, 10)) {
  const problems = checkPolicy(policy, today);
  const allowed = new Set(policy.allowed || []);
  const devAllowed = new Set([...allowed, ...(policy.allowedDevOnly || [])]);
  const rules = (policy.exceptions || []).filter(e => e.project === project);
  const used = new Set();
  const results = [];
  for (const [path, entry] of Object.entries(lock.packages || {})) {
    if (!path || entry.link) continue;
    const name = entry.name || path.slice(path.lastIndexOf('node_modules/') + 13);
    const dev = entry.dev === true;
    let license = licenseOf(entry), note = '', status = 'ok';
    const rule = rules.find(r => r.package === name && r.version === entry.version);
    if (rule) { used.add(rule); if (!license) { license = rule.license; note = `exception: ${rule.reason}`; } }
    if (!license) { status = 'blocking'; note = 'no licence in the lockfile'; }
    else {
      try {
        const tree = parseSpdx(license);
        if (!acceptable(tree, dev ? devAllowed : allowed)) {
          status = 'blocking';
          note = !dev && acceptable(tree, devAllowed) ? 'allowed only for packages outside the production tree' : 'licence not in the policy';
        }
      } catch (err) { status = 'blocking'; note = err.message; }
    }
    results.push({ path, name, version: entry.version, license, dev, status, note });
  }
  const unused = rules.filter(r => !used.has(r));
  for (const r of unused) problems.push(`licence exception for ${r.package}@${r.version} matches no package without a licence in ${project}: remove or update it`);
  for (const r of results) if (r.status === 'ok' && rules.some(x => x.package === r.name && x.version === r.version) && licenseOf(lock.packages[r.path])) {
    problems.push(`licence exception for ${r.name}@${r.version} is not needed: the lockfile now gives "${r.license}"`);
  }
  return { results, problems };
}

function main(project) {
  const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const lockPath = join(root, project, 'package-lock.json');
  if (!existsSync(lockPath)) throw new PolicyError('no package-lock.json to check');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  const policy = JSON.parse(readFileSync(join(root, '.github/license-policy.json'), 'utf8'));
  const { results, problems } = evaluate(lock, policy, project);
  if (!results.length && Object.keys(lock.packages || {}).length > 1) throw new PolicyError('no packages checked');

  const blocking = results.filter(r => r.status === 'blocking');
  const counts = {};
  for (const r of results) counts[r.license || 'none'] = (counts[r.license || 'none'] || 0) + 1;
  const lines = [`### Licences: \`${project}\` (${results.length} packages)`, '',
    Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l}: ${n}`).join(' · '), ''];
  if (blocking.length) {
    lines.push('| Package | Licence | Tree | Problem |', '| --- | --- | --- | --- |');
    for (const r of blocking) lines.push(`| ${r.name}@${r.version} | ${r.license || '(none)'} | ${r.dev ? 'dev' : 'production'} | ${r.note} |`);
  } else lines.push('Every licence is accepted by .github/license-policy.json.');
  for (const p of problems) lines.push(`- ${p}`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n\n');
  for (const p of problems) console.log(`::error::${project}: ${p}`);
  for (const r of blocking) console.log(`::error::${project}: ${r.name}@${r.version} (${r.license || 'no licence'}, ${r.dev ? 'dev' : 'production'}): ${r.note}`);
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
