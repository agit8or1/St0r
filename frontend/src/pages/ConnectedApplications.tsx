import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plug } from 'lucide-react';
import { Layout } from '../components/Layout';
import { AddConnection } from '../components/connect/AddConnection';
import { ConnectionDetail } from '../components/connect/ConnectionDetail';
import { useReauth } from '../hooks/useConnectReauth';
import { Section, StateBadge } from '../components/connect/shared';
import { connectApi, connectError, when, type Connection, type ConnectStatus } from '../services/connect';

/**
 * Settings → Integrations → Connected Applications (Agit8or Connect, INTG-5). Off unless the installation turns
 * it on (AGIT8OR_CONNECT_ENABLED, docs/agit8or-connect.md); every connection needs an administrator's approval here.
 */
export function ConnectedApplications() {
  const [status, setStatus] = useState<ConnectStatus | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [audit, setAudit] = useState<string | null>(null);
  const { guarded, dialog } = useReauth();
  const notify = (type: 'success' | 'error', text: string) => setMessage({ type, text });
  const loadList = () => connectApi.connections().then(setConnections, (e) => notify('error', connectError(e).message));
  const load = () => connectApi.status().then((s) => { setStatus(s); if (s.enabled) loadList(); }, (e) => notify('error', connectError(e).message));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const kill = (engaged: boolean) => guarded(() => connectApi.killSwitch(engaged)).then(() => { load(); notify('success', engaged ? 'Kill switch engaged: every connection is paused.' : 'Kill switch released. Resume connections one by one.'); }, (e) => notify('error', connectError(e).message));
  const verify = () => connectApi.verifyAudit().then((r) => setAudit(r.firstBad === null ? `Audit log intact (${r.entries} entries).` : `Audit log broken at entry ${r.firstBad}.`), (e) => notify('error', connectError(e).message));

  return (
    <Layout>
      <div className="space-y-6">
        <div>
          <p className="text-sm text-gray-500 dark:text-gray-400"><Link to="/settings" className="hover:underline">Settings</Link> › Integrations</p>
          <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-3"><Plug className="h-8 w-8" />Connected Applications</h1>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">Agit8or Connect: share selected customers and backup status with ClientSt0r.</p>
        </div>
        {message && (
          <div role="status" className={`rounded-lg p-4 ${message.type === 'success'
            ? 'bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-200 border border-green-200 dark:border-green-800'
            : 'bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200 border border-red-200 dark:border-red-800'}`}>{message.text}</div>
        )}
        {status && !status.enabled && (
          <Section title="Agit8or Connect is off">
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {status.requested ? 'It was turned on but could not start:' : 'Connections are off on this installation. An administrator of the server turns them on in the backend configuration (see the Agit8or Connect documentation).'}
            </p>
            {status.problems.length > 0 && <ul className="text-sm text-red-700 dark:text-red-300 list-disc pl-5">{status.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          </Section>
        )}
        {status?.enabled && (
          <>
            <Section title="This installation" actions={
              status.killSwitch
                ? <button className="btn btn-primary" onClick={() => kill(false)}>Release kill switch</button>
                : <button className="btn btn-danger" onClick={() => kill(true)}>Engage kill switch</button>}>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                {status.killSwitch ? 'Kill switch engaged: no data is exchanged. ' : ''}
                SDK {status.kit.sdkVersion}, catalog {status.kit.catalogVersion}. Features: {Object.keys(status.extensions).join(', ') || 'none'}.
                {' '}<button className="underline" onClick={verify}>Check the audit log</button>{audit ? ` — ${audit}` : ''}
              </p>
            </Section>
            <AddConnection guarded={guarded} notify={notify} onAdded={(id) => { loadList(); if (id) setSelected(id); }} />
            <Section title="Connections">
              {connections.length === 0 ? <p className="text-sm text-gray-600 dark:text-gray-400">No connections yet.</p> : (
                <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                  {connections.map((c) => (
                    <li key={c.id}>
                      <button className={`w-full text-left py-3 flex items-center justify-between gap-3 ${selected === c.id ? 'font-semibold' : ''}`} onClick={() => setSelected(c.id)}>
                        <span className="text-gray-900 dark:text-gray-100">{c.name} <span className="text-sm font-normal text-gray-500">· {c.remoteDisplayName ?? c.remoteApp} · since {when(c.createdAt)}</span></span>
                        <StateBadge state={c.state} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
            {selected && <ConnectionDetail id={selected} guarded={guarded} notify={notify} onChanged={loadList} />}
          </>
        )}
      </div>
      {dialog}
    </Layout>
  );
}
