import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { api, TransportSecurityIssue } from '../services/api';

/**
 * Administrators see HTTPS configuration problems and certificate expiry
 * warnings (SEC-11) on every page until they are fixed. Informational notes
 * (such as "self-signed certificate") are not shown here.
 */
export function TransportSecurityBanner() {
  const [issues, setIssues] = useState<TransportSecurityIssue[]>([]);

  useEffect(() => {
    let cancelled = false;
    api.getTransportSecurity()
      .then((r) => { if (!cancelled) setIssues(r.issues.filter((i) => i.level !== 'info')); })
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
