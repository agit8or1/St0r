import { createHmac, timingSafeEqual } from 'crypto';
import { getUrBackupDb, openUrBackupSettingsDbReadOnly } from '../config/urbackupDb.js';

/**
 * One endpoint's backup history for the St0r Desktop app on that computer (EP-10).
 *
 * UrBackup's client can list only the file backups made since it was installed. St0r's installer therefore gives the app
 * a token for `GET /api/endpoint-history`, which returns what St0r knows: every job in UrBackup's log and every stored
 * backup, with times, sizes and results. The token reads that list for one endpoint and nothing else: no files, file
 * names, log texts or other endpoints.
 */

/** As many as the app shows. */
export const HISTORY_LIMIT = 250;

/**
 * Nothing is stored: the token follows from the endpoint's id, name and key, so it stops working when the endpoint is
 * removed, is renamed or gets a new key, and when JWT_SECRET changes. Everyone on the endpoint can read the token, so a
 * JWT_SECRET short enough to be guessed from it gives no tokens (install.sh makes one of 128 characters).
 */
export function historyToken(id: number, name: string, authkey: string): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET is missing or shorter than 32 characters');
  return `${id}.${createHmac('sha256', secret).update(JSON.stringify(['endpoint-history', 1, id, name, authkey])).digest('hex')}`;
}

/** The token for an endpoint, or null when it does not exist or has no key. */
export async function endpointHistoryToken(id: number): Promise<string | null> {
  const db = await getUrBackupDb();
  const client = await db.get<{ name: string }>('SELECT name FROM clients WHERE id = ?', id);
  if (!client?.name) return null;
  const settings = await openUrBackupSettingsDbReadOnly();
  try {
    // The endpoint's own key only: the shared default would make tokens of different endpoints depend on one value.
    const row = await settings.get<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'internet_authkey' AND clientid = ? AND value <> '' ORDER BY rowid DESC", id);
    return row?.value ? historyToken(id, client.name, row.value) : null;
  } finally {
    await settings.close().catch(() => undefined);
  }
}

/** The endpoint a token is for, or null. */
export async function endpointForToken(token: unknown): Promise<number | null> {
  const match = typeof token === 'string' ? /^([1-9][0-9]{0,8})\.[0-9a-f]{64}$/.exec(token) : null;
  if (!match) return null;
  const id = Number(match[1]);
  const expected = await endpointHistoryToken(id);
  if (!expected || expected.length !== match[0].length) return null;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(match[0])) ? id : null;
}

export interface HistoryJob {
  /** The stored backup's id, for the address of its page in St0r; 0 when there is none to open. */
  id: number;
  /** Unix seconds: when a stored backup started, otherwise when the job ended. */
  time: number;
  kind: 'file' | 'image' | 'restore';
  full: boolean;
  /** ok: stored. errors: stored, with errors in its log. failed: no backup was made. removed: cleaned up since. */
  state: 'ok' | 'errors' | 'failed' | 'removed';
  /** Bytes, or -1 when unknown. */
  size: number;
  /** Drive of an image backup. */
  volume: string;
}

interface StoredRow { id: number; start: number; end: number | null; incremental: number; size: number | null; volume: string | null }
interface LogRow { end: number; errors: number; image: number; incremental: number; restore: number }

/** How far apart a backup's end and its log entry may be, as elsewhere in St0r. */
const SAME_JOB_SECONDS = 120;

/** Joins stored backups with the job log, newest first. */
export function mergeHistory(files: StoredRow[], images: StoredRow[], logs: LogRow[]): HistoryJob[] {
  const unmatched = new Set(logs);
  const jobs: HistoryJob[] = [];
  const stored = (rows: StoredRow[], kind: 'file' | 'image') => {
    for (const row of rows) {
      let log: LogRow | undefined;
      if (row.end) {
        for (const l of unmatched) {
          if (l.restore || (l.image !== 0) !== (kind === 'image')) continue;
          const apart = Math.abs(l.end - row.end);
          if (apart <= SAME_JOB_SECONDS && (!log || apart < Math.abs(log.end - row.end))) log = l;
        }
      }
      if (log) unmatched.delete(log);
      jobs.push({
        id: row.id, time: row.start, kind, full: row.incremental === 0, state: log && log.errors > 0 ? 'errors' : 'ok',
        size: row.size ?? -1, volume: row.volume ?? '',
      });
    }
  };
  stored(files, 'file');
  // An image backup also stores Windows' small boot partitions, as backups of their own. They are part of the same job.
  const drives = images.filter((i) => /^[A-Za-z]:$/.test(i.volume ?? ''));
  stored(drives.length ? drives : images, 'image');
  for (const l of unmatched) {
    jobs.push({
      id: 0, time: l.end, kind: l.restore ? 'restore' : l.image ? 'image' : 'file', full: l.incremental === 0,
      state: l.errors > 0 ? 'failed' : l.restore ? 'ok' : 'removed', size: -1, volume: '',
    });
  }
  return jobs.sort((a, b) => b.time - a.time);
}

export async function endpointHistory(id: number): Promise<{ name: string; jobs: HistoryJob[]; total: number }> {
  const db = await getUrBackupDb();
  // Its own name in St0r, which the app needs for the address of its pages there. They ask for an account.
  const client = await db.get<{ name: string }>('SELECT name FROM clients WHERE id = ?', id);
  const seconds = (column: string) => `CAST(strftime('%s', ${column}) AS INTEGER)`;
  const kept = 'clientid = ? AND complete = 1 AND (delete_pending = 0 OR delete_pending IS NULL)';
  const files = await db.all<StoredRow[]>(
    `SELECT id, ${seconds('backuptime')} AS start, synctime AS end, incremental, size_bytes AS size, NULL AS volume FROM backups WHERE ${kept}`, id);
  // A complete image without data cannot be restored (see getImageBackups): its log entry then shows the failure.
  const images = await db.all<StoredRow[]>(
    `SELECT id, ${seconds('backuptime')} AS start, synctime AS end, incremental, size_bytes AS size, letter AS volume FROM backup_images WHERE ${kept} AND size_bytes > 0`, id);
  const logs = await db.all<LogRow[]>(
    `SELECT ${seconds('created')} AS end, COALESCE(errors, 0) AS errors, COALESCE(image, 0) AS image,
            COALESCE(incremental, 0) AS incremental, COALESCE(restore, 0) AS restore
       FROM logs WHERE clientid = ? ORDER BY created DESC LIMIT 2000`, id);
  const jobs = mergeHistory(files, images, logs);
  return { name: client?.name ?? '', jobs: jobs.slice(0, HISTORY_LIMIT), total: jobs.length };
}
