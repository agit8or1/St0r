// Background work for St0r's Connect installation, on one timer: outbox delivery (every tick), backup health and
// alerts (HEALTH_INTERVAL, 5 minutes; a full re-send daily), expired replay and rate-limit rows, retiring keys past
// their overlap, and the customer-directory preview (PREVIEW_INTERVAL, daily). One pass at a time; a failure is
// logged and retried on the next tick. Nothing is sent while the kill switch is engaged. UrBackup is only read.
import { logger } from '../utils/logger.js';
import type { ConnectHost } from './host.js';
import { retireDue } from './keys.js';
import { pruneReplay } from './stores.js';
import { DIRECTORY, directoryUsable, PREVIEW_INTERVAL, registerDirectory, scheduledPreview } from './directory.js';
import { collect, deliver, HEALTH_INTERVAL, PROFILE, RECONCILE_INTERVAL, registerStatus, type StatusSource } from './status.js';

export const TICK_SECONDS = 60;

/** Registers the resources of the extensions this installation advertises. */
export function enableFeatures(host: ConnectHost): void {
  if (host.extensions[DIRECTORY]?.includes(1)) registerDirectory(host);
  if (host.extensions[PROFILE]?.includes(1)) registerStatus(host);
}

/** When the periodic jobs last ran (in memory: after a restart they run at once, which is the restart recovery). */
export interface SchedulerState { lastHealth: number; lastReconcile: number; lastHousekeeping: number }
export const newState = (): SchedulerState => ({ lastHealth: 0, lastReconcile: 0, lastHousekeeping: 0 });

/** One scheduler pass. Exported for tests. */
export async function tick(host: ConnectHost, source: StatusSource | null = null, state: SchedulerState = newState()): Promise<{ previews: number }> {
  const now = host.now();
  if (now - state.lastHousekeeping >= 15 * 60) { await pruneReplay(host.pool, now); state.lastHousekeeping = now; }
  if (await host.killSwitch()) return { previews: 0 };
  if (source && host.extensions[PROFILE]?.includes(1) && now - state.lastHealth >= HEALTH_INTERVAL) {
    const reconcile = now - state.lastReconcile >= RECONCILE_INTERVAL;
    const r = await collect(host, source, { reconcile });
    if (!r.skipped) { state.lastHealth = now; if (reconcile) state.lastReconcile = now; }
  }
  await deliver(host);
  let previews = 0;
  for (const conn of await host.listConnections()) {
    if (conn.state !== 'active') continue;
    await retireDue(host.q(), conn.id, host.now());
    if (!host.extensions[DIRECTORY]?.includes(1) || !directoryUsable(conn)) continue;
    const [s] = await host.q()('SELECT checked_at FROM connect_directory_status WHERE connection_id = ?', [conn.id]);
    if (s && host.now() - Number(s.checked_at) < PREVIEW_INTERVAL) continue;
    await scheduledPreview(host, conn);
    previews++;
  }
  return { previews };
}

export function startScheduler(host: ConnectHost, source: StatusSource | null = null): () => void {
  let running = false;
  const state = newState();
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    tick(host, source, state).catch((e) => logger.error(`[Connect] Scheduler: ${e instanceof Error ? e.message : String(e)}`)).finally(() => { running = false; });
  }, TICK_SECONDS * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
