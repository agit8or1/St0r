import { useEffect, useRef } from 'react';

/**
 * Runs `fn` now and every `intervalMs` while the tab is visible. A hidden tab makes no requests; when it
 * becomes visible again `fn` runs at once if a poll was missed, then the interval resumes. `enabled: false`
 * stops polling. `fn` may change between renders; the latest one is called.
 */
export function usePolling(fn: () => unknown, intervalMs: number, { enabled = true, immediate = true } = {}) {
  const latest = useRef(fn);
  useEffect(() => { latest.current = fn; });

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    let missed = false;
    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) { missed = true; return; }
      latest.current();
    };
    const onVisibility = () => {
      if (!document.hidden && missed) { missed = false; latest.current(); }
    };
    if (immediate) latest.current();
    timer = setInterval(tick, intervalMs);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timer) clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [intervalMs, enabled, immediate]);
}
