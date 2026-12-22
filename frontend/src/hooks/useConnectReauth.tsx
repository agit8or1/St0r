import { useRef, useState } from 'react';
import { connectError } from '../services/connect';
import { ReauthDialog } from '../components/connect/ReauthDialog';

type Pending = { run: () => Promise<unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void };

/**
 * Approvals and other sensitive Connect changes need the administrator's password (and 2FA code) from the last
 * five minutes. guarded(fn) runs fn; when the server asks for re-authentication it shows the dialog and then
 * runs fn again. Nothing is remembered in the browser.
 */
export function useReauth() {
  const [pending, setPending] = useState<Pending | null>(null);
  const ref = useRef<Pending | null>(null);
  const guarded = <T,>(run: () => Promise<T>): Promise<T> => run().catch((err) => {
    if (connectError(err).code !== 'reauthentication_required') throw err;
    return new Promise<T>((resolve, reject) => {
      ref.current = { run, resolve: resolve as (v: unknown) => void, reject };
      setPending(ref.current);
    });
  });
  const close = () => { ref.current?.reject(new Error('Cancelled')); ref.current = null; setPending(null); };
  const done = async () => {
    const p = ref.current;
    ref.current = null;
    setPending(null);
    if (p) p.run().then(p.resolve, p.reject);
  };
  const dialog = pending ? <ReauthDialog onCancel={close} onDone={done} /> : null;
  return { guarded, dialog };
}
