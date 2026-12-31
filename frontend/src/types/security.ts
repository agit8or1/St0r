export type CheckState = 'ok' | 'attention' | 'unknown' | 'manual' | 'not_applicable';
export type CheckArea = 'access' | 'exposure' | 'keys' | 'software' | 'backups' | 'recovery' | 'audit';

export interface NewSecurityException { check_id: string; scope: string; reason: string; owner: string; expires_at: string }

export interface SecurityException extends NewSecurityException {
  id: string;
  created_by: string;
  created_at: string;
  revoked_at: string | null;
  revoked_by: string | null;
}

export interface SecurityCheck {
  id: string;
  area: CheckArea;
  title: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  state: CheckState;
  scope: string;
  observed: string;
  reason: string;
  steps: string[];
  verify: string;
  rollback: string;
  affected: string[];
  checked_at: string;
  exception: SecurityException | null;
}

/** GET /api/security-center (backend/src/services/security/report.ts). */
export interface SecurityReport {
  schema: string;
  generated_at: string;
  checked_at: string;
  st0r_version: string;
  scope: string;
  redacted: boolean;
  summary: Record<CheckState | 'accepted', number>;
  checks: SecurityCheck[];
  customers: { name: string; endpoints: number; overdue: number; failing: number; recovered: number }[];
  exceptions: (SecurityException & { in_force: boolean })[];
  limitations: string[];
}
