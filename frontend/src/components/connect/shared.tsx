import type { ReactNode } from 'react';
import { SCOPES, STATE_LABELS } from '../../services/connect';

export type Notify = (type: 'success' | 'error', text: string) => void;

export function StateBadge({ state }: { state: string }) {
  const tone = state === 'active' ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300'
    : state === 'awaiting_local_approval' ? 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300'
      : ['revoked', 'failed'].includes(state) ? 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300'
        : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300';
  return <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${tone}`}>{STATE_LABELS[state] ?? state}</span>;
}

export function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function ScopePicker({ value, onChange, allowed, label }: { value: string[]; onChange: (v: string[]) => void; allowed?: string[]; label: string }) {
  const list = SCOPES.filter((s) => !allowed || allowed.includes(s.id));
  const extra = (allowed ?? []).filter((a) => !SCOPES.some((s) => s.id === a));
  return (
    <fieldset className="space-y-1">
      <legend className="label">{label}</legend>
      {[...list, ...extra.map((id) => ({ id, label: id }))].map((s) => (
        <label key={s.id} className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-300">
          <input type="checkbox" className="mt-1" checked={value.includes(s.id)}
            onChange={(e) => onChange(e.target.checked ? [...value, s.id] : value.filter((v) => v !== s.id))} />
          <span><code className="text-xs">{s.id}</code> — {s.label}</span>
        </label>
      ))}
    </fieldset>
  );
}
