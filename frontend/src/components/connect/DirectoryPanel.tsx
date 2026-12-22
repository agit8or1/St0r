import { useEffect, useState } from 'react';
import { api } from '../../services/api';
import { connectApi, connectError, when, type DirectoryInfo, type DirectoryRow } from '../../services/connect';
import { Section, type Notify } from './shared';

const ACTIONS: Record<string, { value: string; label: string }[]> = {
  new: [{ value: 'skip', label: 'Skip' }, { value: 'create', label: 'Create a new customer' }, { value: 'link', label: 'Link to an existing customer' }],
  rename: [{ value: 'skip', label: 'Skip' }, { value: 'rename', label: 'Rename the customer' }],
  conflict: [{ value: 'skip', label: 'Skip' }, { value: 'use_remote', label: 'Use their name' }, { value: 'keep_local', label: 'Keep the St0r name' }],
};

/**
 * customer-directory/1 in both directions. Import: a preview of the companies the other application offers, and a
 * decision for each; nothing is created, linked or renamed without one, and nothing is ever matched by name.
 * Export: the St0r customers the other application may read.
 */
export function DirectoryPanel({ connId, guarded, notify }: { connId: string; guarded: <T>(fn: () => Promise<T>) => Promise<T>; notify: Notify }) {
  const [info, setInfo] = useState<DirectoryInfo | null>(null);
  const [rows, setRows] = useState<DirectoryRow[] | null>(null);
  const [choice, setChoice] = useState<Record<string, { action: string; customer_id?: number }>>({});
  const load = () => connectApi.directory(connId).then(setInfo, (e) => notify('error', connectError(e).message));
  useEffect(() => { load(); }, [connId]); // eslint-disable-line react-hooks/exhaustive-deps
  const preview = () => connectApi.previewDirectory(connId).then((p) => { setRows(p.rows); setChoice({}); load(); }, (e) => notify('error', connectError(e).message));
  const apply = async () => {
    const decisions = Object.entries(choice).filter(([, c]) => c.action !== 'skip').map(([review, c]) => ({ review, ...c }));
    if (!decisions.length) return;
    try {
      const { results } = await guarded(() => connectApi.applyDirectory(connId, decisions.slice(0, 500)));
      const n = (r: string) => results.filter((x) => x.result === r).length;
      notify(n('applied') ? 'success' : 'error', `${n('applied')} applied, ${n('stale')} changed since the preview, ${n('refused')} refused.`);
      await preview();
    } catch (e) { notify('error', connectError(e).message); }
  };
  return (
    <Section title="Customer directory" actions={<button className="btn btn-secondary" onClick={preview}>Preview their companies</button>}>
      <p className="text-sm text-gray-600 dark:text-gray-400">
        Last checked {when(info?.checkedAt)}{info?.error ? ` — ${info.error}` : ''}. {info?.links.length ?? 0} linked.
        {info?.counts?.no_longer_offered ? ` ${info.counts.no_longer_offered} linked companies are no longer offered.` : ''}
      </p>
      {rows && <ReviewTable rows={rows} choice={choice} setChoice={setChoice} />}
      {rows && rows.length > 0 && <button className="btn btn-primary" onClick={apply}>Apply decisions</button>}
      {info && <ExportPicker connId={connId} info={info} guarded={guarded} notify={notify} reload={load} />}
    </Section>
  );
}

function ReviewTable({ rows, choice, setChoice }: {
  rows: DirectoryRow[]; choice: Record<string, { action: string; customer_id?: number }>;
  setChoice: (c: Record<string, { action: string; customer_id?: number }>) => void;
}) {
  const open = rows.filter((r) => ACTIONS[r.action]);
  if (!open.length) return <p className="text-sm text-gray-600 dark:text-gray-400">Nothing to review: {rows.length} companies, all up to date.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead><tr className="text-left text-gray-500"><th className="py-2 pr-4">Their company</th><th className="py-2 pr-4">St0r customer</th><th className="py-2">Decision</th></tr></thead>
        <tbody>
          {open.map((r) => {
            const c = choice[r.review] ?? { action: 'skip' };
            return (
              <tr key={r.review} className="border-t border-gray-200 dark:border-gray-700">
                <td className="py-2 pr-4 text-gray-900 dark:text-gray-100">{r.label}{r.lastLabel && r.lastLabel !== r.label ? <span className="text-gray-500"> (was {r.lastLabel})</span> : null}</td>
                <td className="py-2 pr-4 text-gray-700 dark:text-gray-300">{r.customer?.name ?? '—'}</td>
                <td className="py-2 flex gap-2 max-lg:flex-col">
                  <select className="input py-1" aria-label={`Decision for ${r.label}`} value={c.action}
                    onChange={(e) => setChoice({ ...choice, [r.review]: { action: e.target.value, customer_id: r.suggestions[0]?.id } })}>
                    {ACTIONS[r.action].map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
                  </select>
                  {c.action === 'link' && (
                    <input className="input py-1" type="number" min={1} aria-label={`Customer id for ${r.label}`} placeholder="Customer id"
                      value={c.customer_id ?? ''} onChange={(e) => setChoice({ ...choice, [r.review]: { action: 'link', customer_id: Number(e.target.value) } })} />
                  )}
                  {c.action === 'link' && r.suggestions.length > 0 && (
                    <span className="text-xs text-gray-500">Same name: {r.suggestions.map((s) => `${s.name} (#${s.id})`).join(', ')}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ExportPicker({ connId, info, guarded, notify, reload }: {
  connId: string; info: DirectoryInfo; guarded: <T>(fn: () => Promise<T>) => Promise<T>; notify: Notify; reload: () => void;
}) {
  const [customers, setCustomers] = useState<{ id: number; name: string }[]>([]);
  const [picked, setPicked] = useState<number[]>(info.selection);
  useEffect(() => { api.getCustomers().then((c) => setCustomers(c.map((x) => ({ id: Number(x.id), name: x.name }))), () => setCustomers([])); }, []);
  useEffect(() => setPicked(info.selection), [info.selection]);
  const save = () => guarded(() => connectApi.setExport(connId, picked)).then(() => { notify('success', 'Shared customers saved.'); reload(); }, (e) => notify('error', connectError(e).message));
  const auto = (enabled: boolean) => guarded(() => connectApi.setAutoRename(connId, enabled)).then(reload, (e) => notify('error', connectError(e).message));
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer text-sm font-medium text-gray-700 dark:text-gray-300">Customers this application may read ({info.selection.length})</summary>
      <div className="max-h-64 overflow-y-auto space-y-1">
        {customers.map((c) => (
          <label key={c.id} className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
            <input type="checkbox" checked={picked.includes(c.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, c.id] : picked.filter((p) => p !== c.id))} />
            {c.name}
          </label>
        ))}
      </div>
      <button className="btn btn-secondary" onClick={save}>Save shared customers</button>
      <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
        <input type="checkbox" checked={info.autoRename} onChange={(e) => auto(e.target.checked)} />
        Apply their renames of linked customers automatically (daily check)
      </label>
    </details>
  );
}
