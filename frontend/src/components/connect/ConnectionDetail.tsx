import { useEffect, useState } from 'react';
import { connectApi, connectError, when, type ConnectionDetail as Detail } from '../../services/connect';
import { Approval, GrantEditor, type GrantRow } from './Approval';
import { BackupStatusPanel } from './BackupStatusPanel';
import { DirectoryPanel } from './DirectoryPanel';
import { Section, StateBadge, type Notify } from './shared';

type Action = 'test' | 'sync' | 'pause' | 'resume' | 'rotate' | 'disconnect' | 'revoke';
const ENDS: Action[] = ['disconnect', 'revoke'];

export function ConnectionDetail({ id, guarded, notify, onChanged }: {
  id: string; guarded: <T>(fn: () => Promise<T>) => Promise<T>; notify: Notify; onChanged: () => void;
}) {
  const [c, setC] = useState<Detail | null>(null);
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [steps, setSteps] = useState<{ step: string; ok: boolean; detail?: string }[] | null>(null);
  const load = () => connectApi.connection(id).then(setC, (e) => notify('error', connectError(e).message));
  useEffect(() => { setSteps(null); setConfirm(null); load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!c) return null;
  const run = async (a: Action) => {
    setConfirm(null);
    try {
      const r = await guarded(() => connectApi.action(c.id, a));
      if (a === 'test') setSteps(r.steps);
      else notify('success', a === 'sync' ? 'Sync done.' : 'Done.');
      await load();
      onChanged();
    } catch (e) { notify('error', connectError(e).message); }
  };
  const live = c.state === 'active' || c.state === 'suspended';
  const actions: [Action, string, boolean][] = [
    ['test', 'Test', c.state === 'active'], ['sync', 'Sync now', c.state === 'active'], ['pause', 'Pause', c.state === 'active'],
    ['resume', 'Resume', c.state === 'suspended'], ['rotate', 'Rotate keys', c.state === 'active'],
    ['disconnect', 'Disconnect', live], ['revoke', 'Revoke', !['revoked', 'failed'].includes(c.state)],
  ];
  return (
    <div className="space-y-6">
      <Section title={c.name} actions={<StateBadge state={c.state} />}>
        <dl className="grid grid-cols-1 lg:grid-cols-2 gap-x-6 gap-y-1 text-sm text-gray-700 dark:text-gray-300">
          <div><dt className="inline text-gray-500">Application: </dt><dd className="inline">{c.remoteDisplayName ?? c.remoteApp} {c.remoteVersion ?? ''}</dd></div>
          <div><dt className="inline text-gray-500">Address: </dt><dd className="inline">{c.remoteBase ?? '—'}</dd></div>
          <div><dt className="inline text-gray-500">They may: </dt><dd className="inline">{c.inboundScopes.join(', ') || 'nothing'}</dd></div>
          <div><dt className="inline text-gray-500">St0r may: </dt><dd className="inline">{c.outboundScopes.join(', ') || 'nothing'}</dd></div>
          <div><dt className="inline text-gray-500">Features: </dt><dd className="inline">{Object.entries(c.negotiated).map(([k, v]) => `${k}/${v}`).join(', ') || '—'}</dd></div>
          <div><dt className="inline text-gray-500">Last success: </dt><dd className="inline">{when(c.lastSuccessAt)}</dd></div>
          <div><dt className="inline text-gray-500">Events received: </dt><dd className="inline">{c.receivedEvents} (last {when(c.lastEventAt)})</dd></div>
          {c.lastError && <div className="text-red-700 dark:text-red-300"><dt className="inline">Last error: </dt><dd className="inline">{c.lastError} ({when(c.lastErrorAt)})</dd></div>}
        </dl>
        <div className="flex flex-wrap gap-2">
          {actions.filter(([, , show]) => show).map(([a, label]) => (
            <button key={a} className={`btn ${ENDS.includes(a) ? 'btn-danger' : 'btn-secondary'}`} onClick={() => (ENDS.includes(a) ? setConfirm(a) : run(a))}>{label}</button>
          ))}
          {c.state === 'awaiting_remote_approval' && <button className="btn btn-secondary" onClick={() => connectApi.poll(c.id).then(load)}>Check again</button>}
        </div>
        {confirm && (
          <div className="rounded-lg p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-sm text-red-800 dark:text-red-200 space-y-2" role="alert">
            <p>{confirm === 'disconnect' ? 'Disconnect tells the other application and ends the connection on both sides.' : 'Revoke ends the connection here at once, without telling the other application.'} Customers and backups are kept. This cannot be undone.</p>
            <div className="flex gap-2"><button className="btn btn-danger" onClick={() => run(confirm)}>Yes, {confirm}</button><button className="btn btn-secondary" onClick={() => setConfirm(null)}>Cancel</button></div>
          </div>
        )}
        {steps && <ul className="text-sm">{steps.map((s) => <li key={s.step} className={s.ok ? 'text-green-700 dark:text-green-300' : 'text-red-700 dark:text-red-300'}>{s.ok ? '✓' : '✗'} {s.step}{s.detail ? `: ${s.detail}` : ''}</li>)}</ul>}
      </Section>
      {c.state === 'awaiting_local_approval' && <Approval conn={c} guarded={guarded} notify={notify} onDone={() => { load(); onChanged(); }} />}
      {live && <Grants c={c} guarded={guarded} notify={notify} reload={load} />}
      {live && c.negotiated['customer-directory'] === 1 && <DirectoryPanel connId={c.id} guarded={guarded} notify={notify} />}
      {live && c.negotiated['st0r-clientst0r'] === 1 && <BackupStatusPanel connId={c.id} guarded={guarded} notify={notify} />}
    </div>
  );
}

function Grants({ c, guarded, notify, reload }: { c: Detail; guarded: <T>(fn: () => Promise<T>) => Promise<T>; notify: Notify; reload: () => void }) {
  const initial = () => c.grants.filter((g) => g.active).map((g) => ({ remote_tenant: g.remoteTenant, customer_id: g.customerId, scopes: g.scopes }));
  const [grants, setGrants] = useState<GrantRow[]>(initial);
  useEffect(() => setGrants(initial()), [c]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => guarded(() => connectApi.setGrants(c.id, grants.filter((g) => g.remote_tenant && g.customer_id)))
    .then(() => { notify('success', 'Customer mapping saved.'); reload(); }, (e) => notify('error', connectError(e).message));
  return (
    <Section title="Customer mapping" actions={<button className="btn btn-primary" onClick={save}>Save mapping</button>}>
      <GrantEditor grants={grants} onChange={setGrants} tenants={c.proposedTenants ?? []} scopes={c.inboundScopes} />
    </Section>
  );
}
