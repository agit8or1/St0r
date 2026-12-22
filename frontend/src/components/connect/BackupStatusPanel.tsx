import { useEffect, useState } from 'react';
import { connectApi, connectError, when, type BackupStatus, type Routes } from '../../services/connect';
import { Section, type Notify } from './shared';

const EVENT_LABELS: Record<string, string> = {
  'alert.raised': 'Backup alert raised', 'alert.updated': 'Backup alert changed', 'alert.resolved': 'Backup alert resolved',
  'st0r.backup.health': 'Backup health (current, overdue, failed, unknown)', 'clientst0r.ticket.status': 'Ticket status (received)',
};

/**
 * st0r-clientst0r/1: which events this connection may carry (none until approved here), what is queued, what
 * failed (Retry Failed), and the incidents St0r raised with the ticket status the other side reported.
 */
export function BackupStatusPanel({ connId, guarded, notify }: { connId: string; guarded: <T>(fn: () => Promise<T>) => Promise<T>; notify: Notify }) {
  const [routes, setRoutes] = useState<Routes | null>(null);
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const load = () => {
    connectApi.routes(connId).then(setRoutes, (e) => notify('error', connectError(e).message));
    connectApi.backupStatus(connId).then(setStatus, (e) => notify('error', connectError(e).message));
  };
  useEffect(() => { load(); }, [connId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!routes || (!routes.available.out.length && !routes.available.in.length)) return null;
  const toggle = (dir: 'out' | 'in', type: string, on: boolean) => {
    const next = { out: routes.out, in: routes.in, [dir]: on ? [...routes[dir], type] : routes[dir].filter((t) => t !== type) };
    guarded(() => connectApi.setRoutes(connId, next)).then(load, (e) => notify('error', connectError(e).message));
  };
  const retry = () => connectApi.action(connId, 'outbox/retry').then((r) => { notify('success', `${r.requeued} failed events queued again.`); load(); }, (e) => notify('error', connectError(e).message));
  return (
    <Section title="Backup status" actions={status?.outbox.dead ? <button className="btn btn-secondary" onClick={retry}>Retry failed</button> : undefined}>
      <fieldset className="space-y-1">
        <legend className="label">Events this connection may carry</legend>
        {(['out', 'in'] as const).flatMap((dir) => routes.available[dir].map((t) => (
          <label key={dir + t} className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
            <input type="checkbox" checked={routes[dir].includes(t)} onChange={(e) => toggle(dir, t, e.target.checked)} />
            {EVENT_LABELS[t] ?? t} <code className="text-xs text-gray-500">{t}</code>
          </label>
        )))}
      </fieldset>
      {status && (
        <>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {status.assets.length} backup clients reported · {status.outbox.pending} waiting · {status.outbox.sent} sent · {status.outbox.dead} failed · last sent {when(status.outbox.lastSentAt)}
          </p>
          {status.failed.length > 0 && (
            <ul className="text-sm text-red-700 dark:text-red-300 list-disc pl-5">
              {status.failed.slice(0, 10).map((f) => <li key={f.id}>{f.event_type} {f.subject}: {f.last_error}</li>)}
            </ul>
          )}
          {status.incidents.length > 0 && (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead><tr className="text-left text-gray-500"><th className="py-2 pr-4">Backup client</th><th className="py-2 pr-4">Problem</th><th className="py-2 pr-4">State</th><th className="py-2">Ticket</th></tr></thead>
                <tbody>
                  {status.incidents.map((i) => (
                    <tr key={i.incident_id} className="border-t border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300">
                      <td className="py-2 pr-4"><code className="text-xs">{i.asset_id}</code></td>
                      <td className="py-2 pr-4">{i.condition === 'backup_failed' ? 'Backup failed' : 'Backup out of date'} ({i.severity})</td>
                      <td className="py-2 pr-4">{i.state === 'open' ? `Open since ${when(i.opened_at)}` : `Resolved ${when(i.resolved_at)}`}</td>
                      <td className="py-2">{i.ticket_id ? `${i.ticket_id} (${i.ticket_state})` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Section>
  );
}
