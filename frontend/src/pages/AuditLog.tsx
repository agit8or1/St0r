import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ScrollText, Search, Download, RefreshCw } from 'lucide-react';
import { Layout } from '../components/Layout';
import { Tooltip } from '../components/Tooltip';
import { auditApi, AuditEntry, AuditFilter } from '../services/api';

const PAGE = 100;

function errorText(err: any, fallback: string): string {
  return err?.response?.data?.error || err?.message || fallback;
}

function detailsText(d: Record<string, unknown> | null): string {
  if (!d) return '';
  return Object.entries(d).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ');
}

function entityText(e: AuditEntry): string {
  if (!e.entity_type) return '';
  return e.entity_type === 'api' ? e.entity_id ?? '' : `${e.entity_type} ${e.entity_id ?? ''}`.trim();
}

/** Who did what and when: every audited event St0r has stored, newest first. Administrators only. */
export function AuditLog() {
  const [form, setForm] = useState<AuditFilter>({});
  const [filter, setFilter] = useState<AuditFilter>({});
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (f: AuditFilter, before?: number) => {
    setLoading(true);
    try {
      const page = await auditApi.list({ ...f, before, limit: PAGE });
      setEntries((prev) => (before ? [...prev, ...page.entries] : page.entries));
      setNextBefore(page.nextBefore);
      setError(null);
    } catch (err) {
      setError(errorText(err, 'Failed to load the audit log'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(filter); }, [filter, load]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFilter({ ...form });
  };
  const field = (k: keyof AuditFilter) => ({
    value: (form[k] as string | undefined) ?? '',
    onChange: (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value || undefined }),
  });

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex max-lg:flex-wrap items-center justify-between max-lg:gap-y-3">
          <div>
            <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
              <ScrollText className="h-8 w-8" /> Audit log
            </h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              Sign-ins, data downloads and restores, backups started or stopped, every change made through St0r, and requests refused for lack of access, with who made them and from where.
            </p>
          </div>
          <div className="flex max-lg:flex-wrap gap-2">
            <Tooltip text="Reload with the current filters">
              <button onClick={() => load(filter)} className="btn btn-secondary flex items-center gap-2">
                <RefreshCw className="h-4 w-4" /> Refresh
              </button>
            </Tooltip>
            <Tooltip text="Download the matching entries as CSV (up to 10,000)">
              <a href={auditApi.exportUrl(filter)} className="btn btn-secondary flex items-center gap-2">
                <Download className="h-4 w-4" /> Export CSV
              </a>
            </Tooltip>
          </div>
        </div>

        <form onSubmit={submit} className="card grid grid-cols-1 gap-3 md:grid-cols-6 items-end">
          <label className="md:col-span-2 text-sm text-gray-700 dark:text-gray-300">
            Search
            <input type="search" className="input mt-1 w-full" placeholder="Endpoint, path, address…" {...field('q')} />
          </label>
          <label className="text-sm text-gray-700 dark:text-gray-300">
            User
            <input className="input mt-1 w-full" placeholder="username" {...field('user')} />
          </label>
          <label className="text-sm text-gray-700 dark:text-gray-300">
            Action starts with
            <input className="input mt-1 w-full" placeholder="auth., access., api." {...field('action')} />
          </label>
          <label className="text-sm text-gray-700 dark:text-gray-300">
            From
            <input type="date" className="input mt-1 w-full" {...field('since')} />
          </label>
          <label className="text-sm text-gray-700 dark:text-gray-300">
            To
            <input type="date" className="input mt-1 w-full" {...field('until')} />
          </label>
          <div className="md:col-span-6 flex gap-2">
            <button type="submit" className="btn btn-primary flex items-center gap-2"><Search className="h-4 w-4" /> Apply</button>
            <button type="button" className="btn btn-secondary" onClick={() => { setForm({}); setFilter({}); }}>Clear</button>
          </div>
        </form>

        {error && (
          <div className="p-3 rounded-sm bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-200 text-sm">{error}</div>
        )}

        <div className="card overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-gray-600 dark:text-gray-400 border-b border-gray-200 dark:border-gray-700">
                <th className="py-2 pr-4 font-medium">Time</th>
                <th className="py-2 pr-4 font-medium">User</th>
                <th className="py-2 pr-4 font-medium">Action</th>
                <th className="py-2 pr-4 font-medium">Applies to</th>
                <th className="py-2 pr-4 font-medium">Details</th>
                <th className="py-2 font-medium">Address</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id} className="border-b border-gray-100 dark:border-gray-800 align-top text-gray-900 dark:text-gray-100">
                  <td className="py-2 pr-4 whitespace-nowrap">{new Date(e.created_at).toLocaleString()}</td>
                  <td className="py-2 pr-4">{e.username ?? '—'}</td>
                  <td className="py-2 pr-4 font-mono text-xs">{e.action}</td>
                  <td className="py-2 pr-4 font-mono text-xs break-all">{entityText(e)}</td>
                  <td className="py-2 pr-4 text-xs text-gray-600 dark:text-gray-400 break-all">{detailsText(e.details)}</td>
                  <td className="py-2 font-mono text-xs">{e.ip_address ?? ''}</td>
                </tr>
              ))}
              {!loading && entries.length === 0 && !error && (
                <tr><td colSpan={6} className="py-6 text-center text-gray-500 dark:text-gray-400">No audit entries match these filters.</td></tr>
              )}
            </tbody>
          </table>
          <div className="mt-3 flex items-center gap-3 text-sm text-gray-600 dark:text-gray-400">
            {loading ? <span>Loading…</span> : <span>{entries.length} {entries.length === 1 ? 'entry' : 'entries'} shown</span>}
            {nextBefore && !loading && (
              <button className="btn btn-secondary" onClick={() => load(filter, nextBefore)}>Load older entries</button>
            )}
          </div>
        </div>
      </div>
    </Layout>
  );
}
