// Background work for St0r's Connect installation: expired replay and rate-limit rows, retiring keys past their
// overlap, and the scheduled customer-directory preview (PREVIEW_INTERVAL, daily). One pass at a time; a failure
// is logged and retried on the next tick. Nothing here runs while the kill switch is engaged, and nothing here
// touches UrBackup or a backup.
import { logger } from '../utils/logger.js';
import type { ConnectHost } from './host.js';
import { retireDue } from './keys.js';
import { pruneReplay } from './stores.js';
import { DIRECTORY, directoryUsable, PREVIEW_INTERVAL, registerDirectory, scheduledPreview } from './directory.js';

export const TICK_SECONDS = 15 * 60;

/** Registers the resources of the extensions this installation advertises. */
export function enableFeatures(host: ConnectHost): void {
  if (host.extensions[DIRECTORY]?.includes(1)) registerDirectory(host);
}

/** One scheduler pass. Exported for tests. */
export async function tick(host: ConnectHost): Promise<{ previews: number }> {
  await pruneReplay(host.pool, host.now());
  if (await host.killSwitch()) return { previews: 0 };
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

export function startScheduler(host: ConnectHost): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    tick(host).catch((e) => logger.error(`[Connect] Scheduler: ${e instanceof Error ? e.message : String(e)}`)).finally(() => { running = false; });
  }, TICK_SECONDS * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
