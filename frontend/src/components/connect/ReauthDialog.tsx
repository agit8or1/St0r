import { useState } from 'react';
import { connectApi, connectError } from '../../services/connect';

/** Password (and 2FA code) for Connect approvals; see hooks/useConnectReauth. */
export function ReauthDialog({ onCancel, onDone }: { onCancel: () => void; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await connectApi.reauth(password, totp || undefined);
      onDone();
    } catch (err) {
      setError(connectError(err).code === 'reauthentication_failed' ? 'Password or 2FA code incorrect.' : connectError(err).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fixed inset-0 max-lg:p-4 z-60 flex items-center-safe overflow-y-auto justify-center bg-black/60" role="dialog" aria-modal="true">
      <form onSubmit={submit} className="bg-white dark:bg-gray-800 rounded-xl p-6 max-w-md w-full mx-4 shadow-2xl space-y-3">
        <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">Confirm it is you</h3>
        <p className="text-sm text-gray-600 dark:text-gray-400">Enter your password (and your 2FA code if it is on) to approve this change.</p>
        <input type="password" className="input w-full" aria-label="Your password" placeholder="Password" autoComplete="current-password"
          value={password} onChange={(e) => setPassword(e.target.value)} />
        <input className="input w-full" aria-label="2FA code" placeholder="2FA code (if enabled)" inputMode="numeric" autoComplete="one-time-code"
          value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, '').slice(0, 6))} />
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy || !password}>{busy ? 'Checking…' : 'Confirm'}</button>
        </div>
      </form>
    </div>
  );
}
