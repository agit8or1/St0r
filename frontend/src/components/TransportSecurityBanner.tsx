import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { api, TransportSecurityIssue } from '../services/api';

// Every page renders its own Layout, so the banner mounted, and asked the server, on each navigation.
// One answer is reused for five minutes; a failed check is not remembered.
const REUSE_MS = 5 * 60 * 1000;
let cached: { at: number; result: Promise<TransportSecurityIssue[]> } | null = null;
function loadIssues(): Promise<TransportSecurityIssue[]> {
  if (!cached || Date.now() - cached.at > REUSE_MS) {
    const result = api.getTransportSecurity().then((r) => r.issues.filter((i) => i.level !== 'info'));
    const entry = { at: Date.now(), result };
    cached = entry;
    result.catch(() => { if (cached === entry) cached = null; });
  }
  return cached.result;
}

/**
 * Administrators see HTTPS configuration problems and certificate expiry
 * warnings (SEC-11) on every page until they are fixed. Informational notes
 * (such as "self-signed certificate") are not shown here.
 */
export function TransportSecurityBanner() {
  const [issues, setIssues] = useState<TransportSecurityIssue[]>([]);

  useEffect(() => {
    let cancelled = false;
    loadIssues()
      .then((found) => { if (!cancelled) setIssues(found); })
      .catch(() => { /* the check is advisory; never block the page */ });
    return () => { cancelled = true; };
  }, []);

  if (!issues.length) return null;
  const critical = issues.some((i) => i.level === 'critical');
  return (
    <div
      role="alert"
      data-testid="transport-security-banner"
      className={`mb-6 rounded-lg border p-4 text-sm ${critical
        ? 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100'
        : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100'}`}
    >
      <div className="mb-2 flex items-center gap-2 font-semibold">
        <ShieldAlert className="h-5 w-5" />
        HTTPS / transport security
      </div>
      <ul className="space-y-2">
        {issues.map((i) => (
          <li key={`${i.code}:${i.message}`}>
            <div>{i.message}</div>
            {i.remediation && <div className="mt-0.5 opacity-80">{i.remediation}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}
