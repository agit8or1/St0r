/**
 * The installation security report (SEC-19): checks, customer health and exceptions, kept in memory for a few
 * minutes. Nothing runs in the background and nothing leaves this server.
 */
import { collectFacts } from './collect.js';
import { customerHealth, runChecks } from './checks.js';
import { inForce, listExceptions } from './exceptions.js';
import type { Check, CheckState, CustomerHealth, SecurityException } from './types.js';

export const CACHE_MS = 5 * 60_000;
/** A recheck this soon after the last one answers with that one. */
export const RECHECK_MIN_MS = 10_000;

interface Snapshot { at: number; version: string; checks: Check[]; customers: CustomerHealth[] }

let snapshot: Snapshot | null = null;
let running: Promise<Snapshot> | null = null;

async function take(): Promise<Snapshot> {
  const facts = await collectFacts();
  const at = Date.now();
  return { at, version: facts.software.ok ? facts.software.value.st0r : 'unknown', checks: runChecks(facts, at), customers: customerHealth(facts, at) };
}

async function current(maxAgeMs: number): Promise<Snapshot> {
  if (snapshot && Date.now() - snapshot.at < maxAgeMs) return snapshot;
  running ??= take().then((s) => (snapshot = s)).finally(() => { running = null; });
  return running;
}

/** For tests. */
export const clearSecurityReport = (): void => { snapshot = null; };

export type ReportedCheck = Check & { checked_at: string; exception: SecurityException | null };

export interface SecurityReport {
  schema: 'st0r-security-report/1';
  generated_at: string;
  checked_at: string;
  st0r_version: string;
  scope: string;
  redacted: boolean;
  summary: Record<CheckState | 'accepted', number>;
  checks: ReportedCheck[];
  customers: CustomerHealth[];
  exceptions: (SecurityException & { in_force: boolean })[];
  limitations: string[];
}

const LIMITATIONS = [
  'This is an automated self-check by St0r of one installation. It is not an audit, a certification or a statement of compliance.',
  'St0r cannot see firewall rules, storage snapshots or immutability, journal forwarding, or copies made by other tools. Such checks say "check yourself", never "OK".',
  'A finished backup or an accepted restore request is not counted as recovery. Only drills that restored real data and passed are.',
  'An exception records that a finding was accepted. It does not change the finding.',
];

export async function securityReport({ recheck = false } = {}): Promise<SecurityReport> {
  const [snap, all] = await Promise.all([current(recheck ? RECHECK_MIN_MS : CACHE_MS), listExceptions()]);
  const now = new Date();
  const checked_at = new Date(snap.at).toISOString();
  const active = all.filter((e) => inForce(e, now));
  const checks = snap.checks.map((c) => ({ ...c, checked_at, exception: active.find((e) => e.check_id === c.id) ?? null }));
  const summary = { ok: 0, attention: 0, unknown: 0, manual: 0, not_applicable: 0, accepted: 0 };
  for (const c of checks) summary[c.state !== 'ok' && c.state !== 'not_applicable' && c.exception ? 'accepted' : c.state]++;
  return {
    schema: 'st0r-security-report/1', generated_at: now.toISOString(), checked_at, st0r_version: snap.version,
    scope: 'This St0r installation and the UrBackup server it manages', redacted: false, summary, checks,
    customers: snap.customers, exceptions: all.map((e) => ({ ...e, in_force: inForce(e, now) })), limitations: LIMITATIONS,
  };
}

const HIDDEN = '[removed]';

/** Without names, addresses and free text, which can identify people, customers or machines. */
export function redactReport(r: SecurityReport): SecurityReport {
  const hide = <T extends SecurityException>(e: T): T => ({
    ...e, id: HIDDEN, scope: HIDDEN, reason: HIDDEN, owner: HIDDEN, created_by: HIDDEN, revoked_by: e.revoked_by && HIDDEN,
  });
  return {
    ...r, redacted: true,
    checks: r.checks.map((c) => ({ ...c, affected: [], exception: c.exception && hide(c.exception) })),
    customers: r.customers.map((c, i) => ({ ...c, name: `Customer ${i + 1}` })),
    exceptions: r.exceptions.map(hide),
    limitations: [...r.limitations, 'Names of accounts, endpoints, customers and servers, and the text of exceptions, were removed from this copy.'],
  };
}
