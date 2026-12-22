import { useState } from 'react';
import { connectApi, connectError, type DestinationPreview } from '../../services/connect';
import { ScopePicker, Section, type Notify } from './shared';

/**
 * Two ways to connect. Invite: St0r creates a one-time code the other application's administrator enters there.
 * Quick Connect: St0r starts pairing with another application's code. Its address is shown first and only the
 * addresses an administrator ticks are ever contacted.
 */
export function AddConnection({ guarded, notify, onAdded }: {
  guarded: <T>(fn: () => Promise<T>) => Promise<T>; notify: Notify; onAdded: (id?: string) => void;
}) {
  const [mode, setMode] = useState<'invite' | 'pair'>('invite');
  return (
    <Section title="Add a connection" actions={
      <div className="flex gap-2">
        <button className={`btn ${mode === 'invite' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setMode('invite')}>Invite</button>
        <button className={`btn ${mode === 'pair' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setMode('pair')}>Quick Connect</button>
      </div>}>
      {mode === 'invite' ? <Invite guarded={guarded} notify={notify} /> : <QuickConnect guarded={guarded} notify={notify} onAdded={onAdded} />}
    </Section>
  );
}

function Invite({ guarded, notify }: { guarded: <T>(fn: () => Promise<T>) => Promise<T>; notify: Notify }) {
  const [name, setName] = useState('');
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const create = () => guarded(() => connectApi.createInvitation(name)).then(setCode, (e) => notify('error', connectError(e).message));
  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-600 dark:text-gray-400">
        Creates a one-time invitation code. Enter it, with this St0r's address, in the other application. The request then
        appears here for your approval; nothing is shared before you approve it.
      </p>
      <div className="flex gap-2 max-lg:flex-col">
        <input className="input" aria-label="Invitation name" placeholder="Name, e.g. ClientSt0r main office" maxLength={100}
          value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn btn-primary whitespace-nowrap" disabled={!name.trim()} onClick={create}>Create code</button>
      </div>
      {code && (
        <div className="rounded-lg p-4 bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700">
          <p className="text-sm text-gray-600 dark:text-gray-400">Invitation code (shown once, valid until {new Date(code.expiresAt * 1000).toLocaleString()}):</p>
          <p className="font-mono text-2xl tracking-widest text-gray-900 dark:text-gray-100" aria-label="Invitation code">{code.code}</p>
        </div>
      )}
    </div>
  );
}

function QuickConnect({ guarded, notify, onAdded }: { guarded: <T>(fn: () => Promise<T>) => Promise<T>; notify: Notify; onAdded: (id?: string) => void }) {
  const [base, setBase] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [scopes, setScopes] = useState<string[]>(['connection:read']);
  const [dest, setDest] = useState<DestinationPreview | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const preview = async () => {
    setBusy(true);
    try {
      const d = await connectApi.previewDestination(base);
      setDest(d);
      setPicked(d.addresses.filter((a) => !a.refused && !a.private).map((a) => a.net));
    } catch (e) { notify('error', connectError(e).message); } finally { setBusy(false); }
  };
  const pair = async () => {
    if (!dest) return;
    setBusy(true);
    try {
      const addresses = dest.addresses.filter((a) => picked.includes(a.net)).map((a) => ({ net: a.net, private: a.private }));
      const c = await guarded(() => connectApi.pair({ name, base: dest.discoveryUrl, code, requestedScopes: scopes, destination: { addresses } }));
      notify('success', `Pairing started with ${c.remoteDisplayName ?? dest.host}. Compare the security code on both sides before approving.`);
      onAdded(c.id);
    } catch (e) { notify('error', connectError(e).message); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3">
      <div className="flex gap-2 max-lg:flex-col">
        <input className="input" aria-label="Address of the other application" placeholder="https://clientst0r.example.com"
          value={base} onChange={(e) => { setBase(e.target.value); setDest(null); }} />
        <button className="btn btn-secondary whitespace-nowrap" disabled={!base.trim() || busy} onClick={preview}>Check address</button>
      </div>
      {dest && (
        <>
          <fieldset className="space-y-1">
            <legend className="label">St0r will only contact these addresses of {dest.host}:{dest.port}</legend>
            {dest.addresses.length === 0 && <p className="text-sm text-red-600 dark:text-red-400">The name did not resolve.</p>}
            {dest.addresses.map((a) => (
              <label key={a.net} className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                <input type="checkbox" disabled={a.refused} checked={picked.includes(a.net)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, a.net] : picked.filter((p) => p !== a.net))} />
                <code>{a.address}</code> <span className="text-xs text-gray-500">{a.refused ? 'never allowed' : a.private ? 'private network' : a.category}</span>
              </label>
            ))}
          </fieldset>
          <input className="input" aria-label="Connection name" placeholder="Name for this connection" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          <input className="input font-mono" aria-label="Pairing code" placeholder="Code from the other application" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          <ScopePicker label="Ask the other application for" value={scopes} onChange={setScopes} />
          <button className="btn btn-primary" disabled={busy || !name.trim() || !code.trim() || !picked.length} onClick={pair}>Connect</button>
        </>
      )}
    </div>
  );
}
