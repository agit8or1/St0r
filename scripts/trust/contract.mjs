// The shared public evidence contract, security/trust-v1.json (schemaVersion 1): the same keys in every MSP Zero
// product repository, read by the website at an exact commit. Node standard library only.
export const STATUS = ['verified', 'partial', 'failed', 'unknown', 'stale', 'not_applicable'];
const DEFAULT_STATE = ['on', 'off', 'conditional', 'unknown'];
const RESULT = ['pass', 'fail', 'skipped', 'cancelled', 'unavailable', 'pending'];
const HOSTS = ['github.com', 'scorecard.dev', 'api.scorecard.dev', 'mspzero.com'];
const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

const text = (v) => (typeof v === 'string' && v.trim() ? null : 'must be a non-empty string');
const orNull = (f) => (v) => (v === null ? null : f(v));
const oneOf = (list) => (v) => (list.includes(v) ? null : `must be one of ${list.join(', ')}`);
const matches = (re, what) => (v) => (typeof v === 'string' && re.test(v) ? null : `must be ${what}`);
const date = (v) => (typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v)) ? null : 'must be a UTC ISO 8601 time');

/** A public HTTPS link on a known evidence host, without credentials, port or query secrets. */
export function link(v) {
  let u;
  try { u = new URL(v); } catch { return 'must be a URL'; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return 'must be a plain https URL';
  return HOSTS.includes(u.hostname) ? null : `is on ${u.hostname}, which is not a known evidence host`;
}

const COMMON = { id: matches(ID, 'a lower-case id'), version: orNull(text), commit: orNull(matches(SHA1, 'a full commit SHA')), reviewedAt: orNull(date), status: oneOf(STATUS), limitations: text };
const FIELDS = {
  claims: { title: text, summary: text, defaultState: oneOf(DEFAULT_STATE), setup: text, method: text },
  checks: { name: text, scope: text, result: oneOf(RESULT), runUrl: orNull(link) },
  connections: { component: text, destination: text, purpose: text, trigger: text, data: text, disable: text, offlineImpact: text, enabledByDefault: (v) => (v === null || typeof v === 'boolean' ? null : 'must be true, false or null') },
  artifacts: { kind: text, url: orNull(link), sha256: orNull(matches(SHA256, 'a SHA-256 digest')), verification: orNull(text) },
};
const ROOT = ['schemaVersion', 'repo', 'policyUrl', 'reportUrl', ...Object.keys(FIELDS)];

const sameRepo = (url, repo) => !url.startsWith('https://github.com/') || url.toLowerCase().startsWith(`https://github.com/${repo.toLowerCase()}/`);

function evidenceProblems(item, repo) {
  if (!Array.isArray(item.evidence)) return ['evidence must be an array'];
  const out = [];
  for (const url of item.evidence) {
    const bad = link(url);
    if (bad) { out.push(`evidence ${url} ${bad}`); continue; }
    if (!sameRepo(url, repo)) out.push(`evidence ${url} belongs to another repository`);
    const blob = /\/(?:blob|tree)\/([^/]+)\//.exec(url);
    if (blob && !SHA1.test(blob[1])) out.push(`evidence ${url} must name a full commit, not a branch`);
    else if (blob && item.commit && blob[1] !== item.commit) out.push(`evidence ${url} is of another commit than the item`);
  }
  if (new Set(item.evidence).size !== item.evidence.length) out.push('evidence has a duplicate');
  return out;
}

function verifiedProblems(kind, item, now) {
  const out = [];
  if (item.reviewedAt && Date.parse(item.reviewedAt) > now) out.push('was reviewed in the future');
  if (item.status !== 'verified') return out;
  if (!item.evidence?.length) out.push('is verified without evidence');
  if (!item.commit) out.push('is verified without a commit');
  if (!item.reviewedAt) out.push('is verified without a review date');
  if (kind === 'checks' && item.result !== 'pass') out.push(`is verified but its result is ${item.result}`);
  if (kind === 'checks' && !item.runUrl) out.push('is verified without a run');
  if (kind === 'artifacts' && !(item.sha256 && item.verification)) out.push('is verified without a digest and how to check it');
  return out;
}

function itemProblems(kind, item, repo, now) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return ['must be an object'];
  const rules = { ...COMMON, ...FIELDS[kind] };
  const out = Object.entries(rules).flatMap(([k, rule]) => {
    const bad = k in item ? rule(item[k]) : 'is missing';
    return bad ? [`${k} ${bad}`] : [];
  });
  for (const k of Object.keys(item)) if (!(k in rules) && k !== 'evidence') out.push(`${k} is not part of the contract`);
  for (const k of ['runUrl', 'url']) if (typeof item[k] === 'string' && !link(item[k]) && !sameRepo(item[k], repo)) out.push(`${k} belongs to another repository`);
  return [...out, ...evidenceProblems(item, repo), ...verifiedProblems(kind, item, now)];
}

/** Every problem of a trust document, in words; an empty list means it follows the contract. */
export function problemsOf(doc, { repo, now = Date.now() } = {}) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['the document must be an object'];
  const out = [];
  if (doc.schemaVersion !== 1) out.push('schemaVersion must be the integer 1');
  if (typeof doc.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(doc.repo)) return [...out, 'repo must be owner/name'];
  if (repo && doc.repo !== repo) out.push(`repo must be ${repo}`);
  for (const k of ['policyUrl', 'reportUrl']) if (doc[k] !== null) { const bad = link(doc[k]); if (bad) out.push(`${k} ${bad}`); }
  for (const k of Object.keys(doc)) if (!ROOT.includes(k)) out.push(`${k} is not part of the contract`);
  for (const kind of Object.keys(FIELDS)) {
    if (!Array.isArray(doc[kind])) { out.push(`${kind} must be an array`); continue; }
    const seen = new Set();
    doc[kind].forEach((item, i) => {
      const name = `${kind}/${item?.id ?? i}`;
      if (seen.has(item?.id)) out.push(`${name} has the same id as another entry`);
      seen.add(item?.id);
      for (const p of itemProblems(kind, item, doc.repo, now)) out.push(`${name}: ${p}`);
    });
  }
  return out;
}

/**
 * A live workflow run may replace a check's recorded result only when it is of the same repository, workflow, event,
 * scope and commit, and it has finished. Anything else leaves the recorded result as it is.
 */
export function overlayRun(check, expected, run) {
  const same = run && run.repository === expected.repository && run.path === expected.workflow && run.event === expected.event
    && run.scope === check.scope && run.head_sha === check.commit;
  if (!same || run.status !== 'completed') return check;
  const result = { success: 'pass', failure: 'fail', timed_out: 'fail', cancelled: 'cancelled', skipped: 'skipped' }[run.conclusion] ?? 'unavailable';
  return { ...check, result, runUrl: run.html_url, reviewedAt: run.updated_at, status: result === 'pass' ? 'verified' : result === 'fail' ? 'failed' : 'unknown' };
}

/** Marks a check as stale once it is older than its documented cadence allows. The last result stays, dated. */
export function ageCheck(check, maxHours, now = Date.now()) {
  if (check.status !== 'verified' || !maxHours || now - Date.parse(check.reviewedAt) <= maxHours * 3_600_000) return check;
  return { ...check, status: 'stale', limitations: `Last known result, older than ${maxHours} hours. ${check.limitations}` };
}
