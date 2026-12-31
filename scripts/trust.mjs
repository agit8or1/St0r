#!/usr/bin/env node
// St0r's public security evidence. Reads security/trust-inputs.json (reviewed by hand) and writes
//   security/trust-v1.json                       the shared contract the website reads at an exact commit
//   docs/security/{evidence,outbound,claims}.md  the same content for people
//
//   node scripts/trust.mjs                    write the files
//   node scripts/trust.mjs --check            fail when they are stale or malformed, when reviewed code or a default
//                                             changed, when a new outside address appears, or when a link is broken
//   node scripts/trust.mjs --reviewed <file>… record that the claims about these files were read against the code
//   node scripts/trust.mjs --live <out.json>  overlay current public run results (scheduled job; writes only <out.json>)
//
// Node standard library and git only. Only --live uses the network, for public GitHub records.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ageCheck, overlayRun, problemsOf } from './trust/contract.mjs';
import { brokenLinks, digest, outsideAddresses, unreviewed, watchedFiles, wrongDefaults } from './trust/drift.mjs';
import { claimsPage, evidencePage, outboundPage } from './trust/pages.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const INPUTS = 'security/trust-inputs.json';
// The only records --live asks GitHub for. They are named here, so the inputs file cannot send a request elsewhere.
const REPO = 'agit8or1/St0r';
const WORKFLOWS = ['ci.yml', 'security.yml', 'dependency-audit.yml', 'msz-source-evidence.yml', 'scorecard.yml', 'dev-status.yml', 'desktop.yml'];
const EVENTS = ['push', 'schedule'];
const DOCUMENTS = ['README.md', 'SECURITY.md', ...['README', 'architecture', 'hardening', 'evidence', 'outbound', 'claims', 'release-verification', 'ai-development', 'assessment-scope', 'recovery-drill', 'claim-review-2026-12-29'].map((n) => `docs/security/${n}.md`)];

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] });

/** The link to the first line with `text` in `file` at `commit`; the file and the line must exist there. */
export function sourceLink(root, repo, commit, { file, text }) {
  let body;
  try { body = git(root, 'show', `${commit}:${file}`); } catch { throw new Error(`${file} does not exist at ${commit}`); }
  if (!text) return `https://github.com/${repo}/blob/${commit}/${file}`;
  const line = body.split('\n').findIndex((l) => l.includes(text));
  if (line < 0) throw new Error(`"${text}" is not in ${file} at ${commit}`);
  return `https://github.com/${repo}/blob/${commit}/${file}#L${line + 1}`;
}

const runLink = (repo, id) => `https://github.com/${repo}/actions/runs/${id}`;

function evidenceOf(root, inputs, item, commit) {
  if (!commit) return [];
  const tests = (item.tests ?? []).map((t) => ({ file: `backend/tests/${t}.test.mjs` }));
  return [...[...(item.sources ?? []), ...tests].map((s) => sourceLink(root, inputs.repo, commit, s)), ...(item.run ? [runLink(inputs.repo, item.run)] : [])];
}

const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));

/** The contract document, built from the reviewed inputs. */
export function buildDocument(root, inputs) {
  const { repo, release } = inputs;
  const base = (item, released = true) => ({ version: released ? release.version : null, commit: released ? release.commit : null, reviewedAt: item.reviewedAt ?? (released ? inputs.updated : null) });
  return {
    schemaVersion: 1, repo, policyUrl: inputs.policyUrl, reportUrl: inputs.reportUrl,
    claims: inputs.claims.map((c) => ({ ...pick(c, ['id', 'title', 'summary', 'defaultState', 'setup', 'method']), ...base(c, c.released), evidence: evidenceOf(root, inputs, c, c.released ? release.commit : null), ...pick(c, ['status', 'limitations']) })),
    checks: inputs.checks.map((c) => ({ ...pick(c, ['id', 'name', 'scope', 'result']), runUrl: runLink(repo, c.run), ...pick(c, ['version', 'commit', 'reviewedAt']), evidence: [runLink(repo, c.run), sourceLink(root, repo, c.commit, { file: `.github/workflows/${c.workflow}` })],
      status: c.result === 'pass' ? 'verified' : c.result === 'fail' ? 'failed' : 'unknown', limitations: c.limitations })),
    connections: inputs.connections.map((c) => ({ ...pick(c, ['id', 'component']), destination: `${c.destination} (${c.port})`, ...pick(c, ['purpose', 'trigger', 'data', 'enabledByDefault', 'disable', 'offlineImpact']), ...base(c), evidence: evidenceOf(root, inputs, c, release.commit), ...pick(c, ['status', 'limitations']) })),
    artifacts: inputs.artifacts.map((a) => ({ ...pick(a, ['id', 'kind', 'url', 'sha256', 'verification', 'version', 'commit', 'reviewedAt']),
      evidence: a.evidence.map((e) => (e === 'release' ? `https://github.com/${repo}/releases/tag/v${a.version}` : sourceLink(root, repo, a.commit, { file: e }))), ...pick(a, ['status', 'limitations']) })),
  };
}

export function generate(root, inputs) {
  const doc = buildDocument(root, inputs);
  return { doc, files: {
    'security/trust-v1.json': `${JSON.stringify(doc, null, 2)}\n`,
    'docs/security/evidence.md': evidencePage(doc, inputs),
    'docs/security/outbound.md': outboundPage(doc, inputs),
    'docs/security/claims.md': claimsPage(doc, inputs),
  } };
}

export function check(root, inputs, { documents = DOCUMENTS, now = Date.now() } = {}) {
  let made;
  try { made = generate(root, inputs); } catch (err) { return [err.message]; }
  const stale = Object.entries(made.files).filter(([f, body]) => !existsSync(join(root, f)) || readFileSync(join(root, f), 'utf8') !== body)
    .map(([f]) => `${f} is out of date: run node scripts/trust.mjs and commit it`);
  const files = git(root, 'ls-files', '--cached', '--others', '--exclude-standard').trim().split('\n');
  return [...problemsOf(made.doc, { repo: inputs.repo, now }), ...stale, ...unreviewed(root, inputs), ...wrongDefaults(root, inputs), ...outsideAddresses(root, files, inputs), ...brokenLinks(root, documents)];
}

/** Current results on top of the recorded ones. A failed request keeps the recorded result, which then ages to stale. */
export async function live(doc, inputs, { get, now = Date.now() }) {
  const problems = [];
  const checks = [];
  for (const c of doc.checks) {
    const input = inputs.checks.find((i) => i.id === c.id);
    const expected = { repository: inputs.repo, workflow: `.github/workflows/${input.workflow}`, event: input.event };
    let next = c;
    try {
      const workflow = WORKFLOWS.find((w) => w === input.workflow);
      const event = EVENTS.find((e) => e === input.event);
      if (!workflow || !event) throw new Error(`${input.workflow} (${input.event}) is not a known workflow of ${REPO}`);
      const { workflow_runs: runs } = await get(`actions/workflows/${workflow}/runs?branch=main&event=${event}&status=completed&per_page=1`);
      const run = runs?.[0];
      // The newest run may be of a newer commit: then the result is of that commit, and says so.
      if (run) next = overlayRun({ ...c, commit: run.head_sha, version: run.head_sha === inputs.release.commit ? inputs.release.version : null }, expected, { ...run, repository: run.repository?.full_name, scope: c.scope });
      if (run && next.runUrl !== run.html_url) next = c;
      else if (run) next = { ...next, evidence: [run.html_url] };
    } catch (err) { problems.push(`${c.id}: ${err.message}`); }
    checks.push(ageCheck(next, input.cadenceHours, now));
  }
  let { claims } = doc;
  try {
    const latest = (await get('releases/latest')).tag_name;
    if (latest !== `v${inputs.release.version}`) {
      claims = claims.map((c) => (c.status === 'verified' || c.status === 'partial' ? { ...c, status: 'stale', limitations: `Reviewed for v${inputs.release.version}; ${latest} has been released since. ${c.limitations}` } : c));
      problems.push(`${latest} is released, but the evidence is of v${inputs.release.version}`);
    }
  } catch (err) { problems.push(`latest release: ${err.message}`); }
  return { doc: { ...doc, claims, checks }, problems };
}

async function publicGitHub(path) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/${path}`, { signal: AbortSignal.timeout(20_000),
    headers: { Accept: 'application/vnd.github+json', ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) } });
  if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
  return res.json();
}

async function main([mode, ...args]) {
  const file = join(ROOT, INPUTS);
  const inputs = JSON.parse(readFileSync(file, 'utf8'));
  if (mode === '--check') {
    const problems = check(ROOT, inputs);
    for (const p of problems) console.log(`::error::${p}`);
    console.log(problems.length ? `${problems.length} problem(s)` : 'Security evidence matches the inputs, the code and the contract.');
    return problems.length ? 1 : 0;
  }
  if (mode === '--live') {
    if (!args[0]) throw new Error('--live needs an output file');
    if (inputs.repo !== REPO) throw new Error(`The inputs are of ${inputs.repo}, not ${REPO}`);
    const { doc, problems } = await live(buildDocument(ROOT, inputs), inputs, { get: publicGitHub });
    problems.push(...problemsOf(doc, { repo: inputs.repo }));
    writeFileSync(args[0], `${JSON.stringify(doc, null, 2)}\n`);
    for (const c of doc.checks) console.log(`${c.id}: ${c.result} (${c.status}), ${c.reviewedAt}`);
    for (const p of problems) console.log(`::warning::${p}`);
    return problems.length ? 1 : 0;
  }
  if (mode === '--reviewed') {
    const known = watchedFiles(inputs);
    const names = args.length ? args : [];
    for (const f of names) {
      if (!known.includes(f)) throw new Error(`${f} is not watched by a claim`);
      inputs.reviewed = [...inputs.reviewed.filter((r) => r.file !== f), { file: f, sha256: digest(readFileSync(join(ROOT, f))) }];
    }
    if (!names.length) throw new Error(`Name the files: ${known.join(' ')}`);
    inputs.reviewed = inputs.reviewed.filter((r) => known.includes(r.file)).sort((a, b) => (a.file < b.file ? -1 : 1));
    writeFileSync(file, `${JSON.stringify(inputs, null, 2)}\n`);
  } else if (mode) throw new Error(`Unknown option ${mode}`);
  for (const [f, body] of Object.entries(generate(ROOT, inputs).files)) writeFileSync(join(ROOT, f), body);
  console.log('Wrote security/trust-v1.json and docs/security/{evidence,outbound,claims}.md');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(`::error::${err.message}`); process.exitCode = 1; });
}
