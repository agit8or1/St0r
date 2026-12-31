import { FormEvent, useState } from 'react';
import { CircleCheck, CircleHelp, CircleMinus, CircleAlert, ClipboardCheck, Eye } from 'lucide-react';
import { needsAnswer, ShownState, STATE_LABELS, shownState } from '../utils/securityState';
import type { NewSecurityException, SecurityCheck } from '../types/security';

const BADGES = {
  attention: { icon: CircleAlert, tone: 'text-red-700 dark:text-red-300' },
  unknown: { icon: CircleHelp, tone: 'text-amber-700 dark:text-amber-300' },
  manual: { icon: Eye, tone: 'text-blue-700 dark:text-blue-300' },
  accepted: { icon: ClipboardCheck, tone: 'text-purple-700 dark:text-purple-300' },
  ok: { icon: CircleCheck, tone: 'text-green-700 dark:text-green-300' },
  not_applicable: { icon: CircleMinus, tone: 'text-gray-600 dark:text-gray-400' },
} satisfies Record<ShownState, unknown>;

export function StateBadge({ state }: { state: ShownState }) {
  const { icon: Icon, tone } = BADGES[state];
  return <span className={`inline-flex shrink-0 items-center gap-1 text-sm font-medium ${tone}`}><Icon className="h-4 w-4" aria-hidden="true" />{STATE_LABELS[state]}</span>;
}

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const FIELDS = [['scope', 'What it covers'], ['reason', 'Why it is accepted'], ['owner', 'Owner']] as const;

function ExceptionForm({ check, onSave, onCancel }: { check: SecurityCheck; onSave: (e: NewSecurityException) => Promise<void>; onCancel: () => void }) {
  const [form, setForm] = useState({ scope: '', reason: '', owner: '', expires_at: inDays(90) });
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { await onSave({ check_id: check.id, ...form }); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="mt-3 grid gap-3 sm:grid-cols-2" aria-label={`Accept: ${check.title}`}>
      {FIELDS.map(([key, label]) => (
        <label key={key} className="text-sm text-gray-700 dark:text-gray-300">{label}
          <input required maxLength={255} className="input mt-1 w-full" value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
        </label>
      ))}
      <label className="text-sm text-gray-700 dark:text-gray-300">Ends on
        <input required type="date" min={inDays(1)} max={inDays(364)} className="input mt-1 w-full" value={form.expires_at} onChange={(e) => setForm({ ...form, expires_at: e.target.value })} />
      </label>
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" disabled={busy} className="btn btn-primary">Save exception</button>
        <button type="button" onClick={onCancel} className="btn btn-secondary">Cancel</button>
      </div>
    </form>
  );
}

function Row({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-4 sm:grid-cols-[9rem_1fr]">
      <dt className="font-medium text-gray-700 dark:text-gray-300">{name}</dt>
      <dd className="min-w-0 wrap-break-word text-gray-800 dark:text-gray-200">{children}</dd>
    </div>
  );
}

export function SecurityCheckCard({ check: c, open, onAccept }: { check: SecurityCheck; open?: boolean; onAccept: (e: NewSecurityException) => Promise<void> }) {
  const [accepting, setAccepting] = useState(false);
  const state = shownState(c);
  const finding = needsAnswer(c);
  return (
    <li>
      <details open={open} className="border-b border-gray-200 py-3 dark:border-gray-700">
        <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-primary-500">
          <span className="inline-flex w-[calc(100%-1.5rem)] flex-wrap items-baseline justify-between gap-x-4 gap-y-1 align-top">
            <span className="min-w-0">
              <span className="font-medium text-gray-900 dark:text-gray-100">{c.title}</span>
              <span className="block text-sm text-gray-600 dark:text-gray-400">{c.observed}</span>
            </span>
            <span className="flex items-baseline gap-3">
              {finding && c.state !== 'manual' && <span className="text-xs text-gray-600 dark:text-gray-400">Severity: {c.severity}</span>}
              <StateBadge state={state} />
            </span>
          </span>
        </summary>
        <dl className="mt-3 space-y-2 pl-4 text-sm">
          {c.affected.length > 0 && <Row name="Affected">{c.affected.join(', ')}</Row>}
          <Row name="What is checked">{c.scope}</Row>
          <Row name="Why it matters">{c.reason}</Row>
          {finding && <Row name="What to do"><ol className="list-decimal space-y-1 pl-5">{c.steps.map((s) => <li key={s}>{s}</li>)}</ol></Row>}
          <Row name="How to verify">{c.verify}</Row>
          {finding && <Row name="How to go back">{c.rollback}</Row>}
          <Row name="Checked">{new Date(c.checked_at).toLocaleString()}</Row>
          {c.exception && <Row name="Accepted by">{c.exception.owner}, until {c.exception.expires_at}: {c.exception.reason} (covers: {c.exception.scope})</Row>}
        </dl>
        {finding && !c.exception && (
          <div className="pl-4 print:hidden">
            {accepting
              ? <ExceptionForm check={c} onCancel={() => setAccepting(false)} onSave={async (e) => { await onAccept(e); setAccepting(false); }} />
              : <button type="button" onClick={() => setAccepting(true)} className="mt-3 text-sm text-primary-600 hover:underline dark:text-primary-400">{c.state === 'manual' ? 'Record that you checked this' : 'Accept this finding for a limited time'}</button>}
          </div>
        )}
      </details>
    </li>
  );
}
