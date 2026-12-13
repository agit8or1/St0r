import { useState, useEffect } from 'react';
import { api, startNewSession } from '../services/api';
import type { User } from '../types';

// Every guard, the sidebar and most pages call useAuth(), and each used to ask the server whether the
// session is valid when it mounted: four requests for one dashboard load. They now share one check,
// reused for a few seconds; signing in or out starts over. Only a valid result is reused: a session that
// was not valid a moment ago may have been created since (a sign-in), and a stale "not signed in" would
// sign the new session out.
const REUSE_MS = 10_000;
let check: { at: number; result: Promise<boolean> } | null = null;

export function validateSession(): Promise<boolean> {
  if (!check || Date.now() - check.at > REUSE_MS) {
    const current: { at: number; result: Promise<boolean> } = { at: Date.now(), result: api.validateToken() };
    check = current;
    current.result.then((valid) => { if (!valid && check === current) check = null; });
  }
  return check.result;
}

/** After signing in or out: earlier session checks and 401s no longer describe the session. */
export function resetSessionCheck() {
  check = null;
  startNewSession();
}

export function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const userData = localStorage.getItem('user');
    if (userData) {
      try {
        setUser(JSON.parse(userData));
        // Verify the cookie-based session is still valid. validateToken()
        // resolves false rather than rejecting, so this must branch on the
        // result -- a .catch() here can never fire and the guard would treat
        // any stale or hand-written localStorage entry as a live session.
        validateSession().then((valid) => {
          // Only forget the session that was checked: a sign-in while the check was in flight
          // (the sign-in page mounts this hook too) stored a new one that must stay.
          if (!valid && localStorage.getItem('user') === userData) {
            localStorage.removeItem('user');
            setUser(null);
          }
        }).finally(() => {
          setLoading(false);
        });
      } catch {
        localStorage.removeItem('user');
        setLoading(false);
      }
    } else {
      setLoading(false);
    }
  }, []);

  const login = async (username: string, password: string) => {
    const response = await api.login(username, password);
    resetSessionCheck(); // before storing the user, as in Login
    // Store only non-sensitive display data; token is in HttpOnly cookie
    localStorage.setItem('user', JSON.stringify(response.user));
    setUser(response.user);
    return response;
  };

  const logout = async () => {
    await api.logout().catch(() => {});
    resetSessionCheck();
    localStorage.removeItem('user');
    setUser(null);
  };

  return { user, loading, login, logout, isAuthenticated: !!user };
}
