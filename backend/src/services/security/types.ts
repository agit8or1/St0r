/**
 * The Security Center's vocabulary (SEC-19). Everything here describes this installation only; evidence about
 * St0r releases lives in security/trust-v1.json and docs/security/evidence.md and is never mixed in.
 */
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

/**
 * ok: observed and as recommended. attention: observed and not as recommended.
 * unknown: St0r should have been able to read it, but could not. manual: St0r cannot judge it, so a person has to.
 * not_applicable: the feature is not in use here.
 */
export type CheckState = 'ok' | 'attention' | 'unknown' | 'manual' | 'not_applicable';

export type Area = 'access' | 'exposure' | 'keys' | 'software' | 'backups' | 'recovery' | 'audit';

export interface Check {
  id: string;
  area: Area;
  title: string;
  /** How much it matters when it is not ok. */
  severity: Severity;
  state: CheckState;
  /** What the check looked at, in general terms. */
  scope: string;
  /** What was seen: counts, dates and settings. Never a secret, name, address or path (those go in `affected`). */
  observed: string;
  reason: string;
  steps: string[];
  verify: string;
  rollback: string;
  /** Names, addresses or paths behind `observed`. Administrators only; left out of redacted exports. */
  affected: string[];
}

export interface SecurityException {
  id: string;
  check_id: string;
  scope: string;
  reason: string;
  owner: string;
  expires_at: string;
  created_by: string;
  created_at: string;
  revoked_at: string | null;
  revoked_by: string | null;
}

export interface CustomerHealth {
  name: string;
  endpoints: number;
  overdue: number;
  failing: number;
  /** Endpoints with a passed drill that restored real data within the recovery window. */
  recovered: number;
}

/** A value a collector read, or why it could not. */
export type Observed<T> = { ok: true; value: T } | { ok: false; error: string };

export interface AccountFact {
  username: string; admin: boolean; mfa: boolean; mustChange: boolean; lastLogin: Date | null; created: Date | null; customers: number;
}
export interface EndpointFact {
  id: number; name: string; disabled: boolean; fileOff: boolean; imageOff: boolean; fileOk: boolean; imageOk: boolean;
  lastFile: number | null; lastImage: number | null; customer: string | null;
}
export interface HostFact {
  uid: number; username: string; adminGroups: string[]; envMode: number | null; helperOwner: number | null; helperMode: number | null;
  firstPasswordFile: boolean;
  /** Addresses UrBackup's web interface listens on, from the kernel's socket table. */
  urbackupWebListeners: string[];
}
export interface SecretFact { stored: number; undecryptable: number; plaintextChannels: number; insecureWebhooks: number }
export interface CredentialFact { kind: string; name: string; lastUsed: Date | null; created: Date | null }
export interface TransportFact {
  mode: string; httpsRequired: boolean; bindLoopback: boolean; trustedProxies: number; checkedAt: string | null;
  daysLeft: number | null; trusted: boolean | null; selfSigned: boolean | null; nameMatches: boolean | null; issues: { level: string; code: string }[];
}
export interface ReplicationFact { enabled: boolean; targets: { name: string; enabled: boolean; rootLogin: boolean; lastSuccess: Date | null }[] }
export interface DbBackupFact { newest: number | null; count: number; readableByOthers: number }
export interface AuditFact { newest: Date | null; oldest: Date | null; lastDay: number; failedSinceStart: number }
export interface SoftwareFact { st0r: string; node: string; urbackup: string | null; dependencies: number | null }

export interface Facts {
  accounts: Observed<AccountFact[]>;
  host: Observed<HostFact>;
  transport: Observed<TransportFact>;
  secrets: Observed<SecretFact>;
  credentials: Observed<CredentialFact[]>;
  software: Observed<SoftwareFact>;
  /** Whether UrBackup answered, and whether it let St0r in without a password. */
  urbackup: Observed<{ withoutPassword: boolean }>;
  endpoints: Observed<EndpointFact[]>;
  /** Per endpoint with a finished drill on real data: when one last passed, or null when none did. */
  recoveries: Observed<Map<string, Date | null>>;
  retention: Observed<Record<string, number>>;
  replication: Observed<ReplicationFact>;
  dbBackups: Observed<DbBackupFact>;
  audit: Observed<AuditFact>;
  alerts: Observed<{ rules: number; mailReady: boolean; pushoverReady: boolean; wantsMail: boolean; wantsPushover: boolean }>;
  env: { appKeyValid: boolean; jwtLength: number; corsLocked: boolean; production: boolean; autoUpdate: boolean | null;
    /** The last nightly UrBackup update: its result line, and when. Null before the first one. */
    lastUpdate: { result: string; at: Date | null } | null };
}
