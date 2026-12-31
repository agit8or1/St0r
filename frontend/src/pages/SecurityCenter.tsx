import { useCallback, useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { Download, Printer, RefreshCw, ShieldAlert } from 'lucide-react';
import { Layout } from '../components/Layout';
import { SecurityCheckCard } from '../components/SecurityCheckCard';
import { securityCenterApi } from '../services/api';
import { SHOWN_STATES, ShownState, shownState, STATE_LABELS } from '../utils/securityState';
import type { CheckArea, NewSecurityException, SecurityReport } from '../types/security';

const AREAS: [CheckArea, string][] = [
  ['access', 'Accounts and access'], ['exposure', 'Exposure'], ['keys', 'Keys and credentials'], ['backups', 'Backups and copies'],
  ['recovery', 'Recovery'], ['audit', 'Audit and alerts'], ['software', 'Versions and updates'],
];
const EVIDENCE = 'https://github.com/agit8or1/St0r/blob/main/docs/security/evidence.md';

function errorText(err: any, fallback: string): string {
  return err?.response?.data?.error || err?.message || fallback;
}

function Customers({ list }: { list: SecurityReport['customers'] }) {
  if (!list.length) return null;
  return (
    <section className="card" aria-labelledby="customer-health">
      <h2 id="customer-health" className="text-lg font-semibold text-gray-900 dark:text-gray-100">Customers</h2>
      <p className="mb-3 text-sm text-gray-600 dark:text-gray-400">Backups and tested recovery per customer. This is separate from the checks of the installation itself.</p>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm text-gray-900 dark:text-gray-100">
          <thead><tr className="border-b border-gray-200 text-left text-gray-600 dark:border-gray-700 dark:text-gray-400">
            {['Customer', 'Endpoints', 'Backup overdue', 'Last backup failed', 'Recovery tested'].map((h) => <th key={h} scope="col" className="py-2 pr-4 font-medium">{h}</th>)}
          </tr></thead>
          <tbody>{list.map((c) => (
            <tr key={c.name} className="border-b border-gray-100 dark:border-gray-800">
              <th scope="row" className="py-2 pr-4 text-left font-normal">{c.name}</th>
              <td className="py-2 pr-4">{c.endpoints}</td><td className="py-2 pr-4">{c.overdue}</td><td className="py-2 pr-4">{c.failing}</td><td className="py-2">{c.recovered} of {c.endpoints}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

function Exceptions({ list, onEnd }: { list: SecurityReport['exceptions']; onEnd: (id: string) => void }) {
  if (!list.length) return null;
  return (
    <section className="card" aria-labelledby="exceptions">
      <h2 id="exceptions" className="mb-3 text-lg font-semibold text-gray-900 dark:text-gray-100">Exceptions</h2>
      <ul className="space-y-3 text-sm text-gray-800 dark:text-gray-200">{list.map((e) => (
        <li key={e.id} className="flex flex-wrap items-start justify-between gap-2">
          <span className="min-w-0 wrap-break-word">
            <strong className="font-medium">{e.check_id}</strong>, {e.scope}: {e.reason}
            <span className="block text-gray-600 dark:text-gray-400">
              Owner {e.owner}, recorded by {e.created_by} on {e.created_at.slice(0, 10)}, {e.revoked_at ? `ended by ${e.revoked_by} on ${e.revoked_at.slice(0, 10)}` : `${e.in_force ? 'ends' : 'ended'} ${e.expires_at}`}
            </span>
          </span>
          {e.in_force && <button type="button" onClick={() => onEnd(e.id)} className="btn btn-secondary print:hidden">End now</button>}
        </li>
      ))}</ul>
    </section>
  );
}

/** Security and recovery checks of this installation. Administrators only; nothing here leaves the server. */
export function SecurityCenter() {
  const [report, setReport] = useState<SecurityReport | null>(null);
  const [filter, setFilter] = useState<ShownState | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);

  const run = useCallback(async (what: string, job: () => Promise<SecurityReport>) => {
    setBusy(true);
    try { setReport(await job()); setError(null); } catch (err) { setError(errorText(err, `Could not ${what}`)); } finally { setBusy(false); }
  }, []);
  useEffect(() => { run('load the checks', () => securityCenterApi.report()); }, [run]);

  // A printed report shows every check, unfolded.
  useEffect(() => {
    const before = () => flushSync(() => setPrinting(true));
    const done = () => setPrinting(false);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', done);
    return () => { window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', done); };
  }, []);

  const accept = (e: NewSecurityException) => run('save the exception', async () => { await securityCenterApi.addException(e); return securityCenterApi.report(); });
  const end = (id: string) => run('end the exception', async () => { await securityCenterApi.endException(id); return securityCenterApi.report(); });
  const shown = useMemo(() => (report?.checks ?? []).filter((c) => printing || !filter || shownState(c) === filter), [report, filter, printing]);

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex max-lg:flex-wrap items-center justify-between max-lg:gap-y-3">
          <div>
            <h1 className="flex items-center gap-2 text-3xl font-bold text-gray-900 dark:text-gray-100"><ShieldAlert className="h-8 w-8" aria-hidden="true" /> Security Center</h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              Checks of this installation. They only read, change nothing and send nothing. How St0r itself is built and tested is a separate matter: see the{' '}
              <a href={EVIDENCE} target="_blank" rel="noopener noreferrer" className="text-primary-600 underline dark:text-primary-400">release evidence</a>.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 print:hidden">
            <button type="button" disabled={busy} onClick={() => run('run the checks', () => securityCenterApi.recheck())} className="btn btn-secondary flex items-center gap-2">
              <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" /> Recheck
            </button>
            <button type="button" onClick={() => window.print()} className="btn btn-secondary flex items-center gap-2"><Printer className="h-4 w-4" aria-hidden="true" /> Print</button>
            <a href="/api/security-center/export.json" className="btn btn-secondary flex items-center gap-2"><Download className="h-4 w-4" aria-hidden="true" /> Export without names</a>
            <a href="/api/security-center/export.json?details=1" className="btn btn-secondary flex items-center gap-2"><Download className="h-4 w-4" aria-hidden="true" /> Export with names</a>
          </div>
        </div>

        {error && <div role="alert" className="rounded-sm bg-red-100 p-3 text-sm text-red-800 dark:bg-red-900/30 dark:text-red-200">{error}</div>}
        {!report && busy && <p role="status" className="text-sm text-gray-600 dark:text-gray-400">Running the checks…</p>}

        {report && (
          <>
            <div role="group" aria-label="Show checks by result" className="flex flex-wrap gap-2">
              {SHOWN_STATES.map((s) => (
                <button key={s} type="button" aria-pressed={filter === s} onClick={() => setFilter(filter === s ? null : s)}
                  className={`btn ${filter === s ? 'btn-primary' : 'btn-secondary'}`}>{STATE_LABELS[s]}: {report.summary[s]}</button>
              ))}
            </div>
            <p role="status" className="text-sm text-gray-600 dark:text-gray-400">
              {printing || !filter ? `All ${report.checks.length} checks` : `${shown.length} of ${report.checks.length} checks`}, read {new Date(report.checked_at).toLocaleString()} from St0r {report.st0r_version}.
            </p>
            {AREAS.map(([area, title]) => {
              const list = shown.filter((c) => c.area === area);
              return list.length > 0 && (
                <section key={area} className="card" aria-labelledby={`area-${area}`}>
                  <h2 id={`area-${area}`} className="text-lg font-semibold text-gray-900 dark:text-gray-100">{title}</h2>
                  <ul>{list.map((c) => <SecurityCheckCard key={`${c.id}-${printing}`} check={c} open={printing} onAccept={accept} />)}</ul>
                </section>
              );
            })}
            <Customers list={report.customers} />
            <Exceptions list={report.exceptions} onEnd={end} />
            <section className="card" aria-labelledby="limits">
              <h2 id="limits" className="mb-2 text-lg font-semibold text-gray-900 dark:text-gray-100">What this report does not show</h2>
              <ul className="list-disc space-y-1 pl-5 text-sm text-gray-700 dark:text-gray-300">{report.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
            </section>
          </>
        )}
      </div>
    </Layout>
  );
}
