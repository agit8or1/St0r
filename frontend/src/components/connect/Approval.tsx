import { useEffect, useState } from 'react';
import { api } from '../../services/api';
import { connectApi, connectError, type Connection, type DestinationPreview } from '../../services/connect';
import { ScopePicker, Section, type Notify } from './shared';

export interface GrantRow { remote_tenant: string; customer_id: number; scopes: string[] }

/** Which of the other application's companies (tenants) maps to which St0r customer. Nothing is mapped by default. */
export function GrantEditor({ grants, onChange, tenants, scopes }: {
  grants: GrantRow[]; onChange: (g: GrantRow[]) => void; tenants: { id: string; name?: string }[]; scopes: string[];
}) {
  const [customers, setCustomers] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => { api.getCustomers().then((c) => setCustomers(c.map((x) => ({ id: Number(x.id), name: x.name }))), () => setCustomers([])); }, []);
  const set = (i: number, patch: Partial<GrantRow>) => onChange(grants.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  return (
    <div className="space-y-2">
      <p className="label">Customers the other application may see (one company ↔ one customer)</p>
      {grants.map((g, i) => (
        <div key={i} className="flex gap-2 items-center max-lg:flex-col max-lg:items-stretch">
          <input className="input" aria-label="Their company id" list="connect-tenants" placeholder="Their company id" value={g.remote_tenant}
            onChange={(e) => set(i, { remote_tenant: e.target.value })} />
          <select className="input" aria-label="St0r customer" value={g.customer_id || ''} onChange={(e) => set(i, { customer_id: Number(e.target.value) })}>
            <option value="">Choose a customer…</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <label className="flex items-center gap-1 text-sm whitespace-nowrap text-gray-700 dark:text-gray-300">
            <input type="checkbox" checked={g.scopes.includes('events:publish')} disabled={!scopes.includes('events:publish')}
              onChange={(e) => set(i, { scopes: e.target.checked ? ['events:publish'] : [] })} /> events
          </label>
          <button className="btn btn-secondary" onClick={() => onChange(grants.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <datalist id="connect-tenants">{tenants.map((t) => <option key={t.id} value={t.id}>{t.name ?? t.id}</option>)}</datalist>
      <button className="btn btn-secondary" onClick={() => onChange([...grants, { remote_tenant: '', customer_id: 0, scopes: [] }])}>Add customer</button>
    </div>
  );
}

/** Approving a pairing request: the security code, the scopes and the customer mapping, all chosen here. */
export function Approval({ conn, guarded, notify, onDone }: {
  conn: Connection; guarded: <T>(fn: () => Promise<T>) => Promise<T>; notify: Notify; onDone: () => void;
}) {
  const [scopes, setScopes] = useState<string[]>([]);
  const [requested, setRequested] = useState<string[]>(['connection:read']);
  const [grants, setGrants] = useState<GrantRow[]>([]);
  const [sasOk, setSasOk] = useState(false);
  const [dest, setDest] = useState<DestinationPreview | null>(null);
  const responder = conn.role === 'responder';
  useEffect(() => {
    if (responder && conn.remoteBase) connectApi.previewDestination(conn.remoteBase).then(setDest, () => setDest(null));
  }, [responder, conn.remoteBase]);
  const approve = async () => {
    try {
      const g = grants.filter((x) => x.remote_tenant && x.customer_id);
      if (responder) {
        const addresses = (dest?.addresses ?? []).filter((a) => !a.refused).map((a) => ({ net: a.net, private: a.private }));
        await guarded(() => connectApi.approve(conn.id, { scopes, grants: g, requestedScopes: requested, destination: { addresses } }));
      } else {
        await guarded(() => connectApi.accept(conn.id, { scopes, grants: g }));
      }
      notify('success', 'Connection approved.');
      onDone();
    } catch (e) { notify('error', connectError(e).message); }
  };
  const reject = () => connectApi.reject(conn.id).then(() => { notify('success', 'Request rejected.'); onDone(); }, (e) => notify('error', connectError(e).message));
  return (
    <Section title="Approve this connection">
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {conn.remoteDisplayName ?? conn.remoteApp} {conn.remoteVersion ?? ''} asks to connect. Compare the security code with the one
        shown in the other application; approve only if they match.
      </p>
      <p className="font-mono text-2xl tracking-widest text-gray-900 dark:text-gray-100" aria-label="Security code">{conn.sas ?? '—'}</p>
      <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
        <input type="checkbox" checked={sasOk} onChange={(e) => setSasOk(e.target.checked)} /> The security code matches
      </label>
      <ScopePicker label="Allow the other application to" allowed={conn.peerRequestedScopes} value={scopes} onChange={setScopes} />
      {responder && <ScopePicker label="Ask the other application for" value={requested} onChange={setRequested} />}
      {responder && dest && (
        <p className="text-sm text-gray-600 dark:text-gray-400">St0r will contact it only at {dest.addresses.filter((a) => !a.refused).map((a) => a.address).join(', ') || 'no usable address'}.</p>
      )}
      <GrantEditor grants={grants} onChange={setGrants} tenants={conn.proposedTenants ?? []} scopes={scopes} />
      <div className="flex gap-2">
        <button className="btn btn-primary" disabled={!sasOk} onClick={approve}>Approve</button>
        <button className="btn btn-secondary" onClick={reject}>Reject</button>
      </div>
    </Section>
  );
}
