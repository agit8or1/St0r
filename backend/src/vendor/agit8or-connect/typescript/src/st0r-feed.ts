/** Native rem0te backup feed v1. Separate from the negotiated Connect status profiles. */
import { ConnectError, type GuardedTransport } from './index.ts';

export interface St0rMapping {
  serverId: string;
  clientId: number;
  assetName: string;
  rem0teComputerId?: string;
}
export interface St0rBackup {
  id: number; clientid: number; backuptime: number; complete: boolean; image: boolean;
  restorable?: boolean; size_bytes?: number;
}
export interface St0rSnapshot {
  serverId: string; clientId: number; file: St0rBackup[]; image: St0rBackup[];
}

const invalid = () => new ConnectError('invalid_request','invalid backup mapping or snapshot');
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;

/** Map only completed points. St0r getBackups does not establish job start, integrity or restore results. */
export function st0rBackupFeed(mapping: St0rMapping, snapshot: St0rSnapshot, nowMs = Date.now()) {
  const { serverId, clientId, rem0teComputerId } = mapping;
  if (typeof serverId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(serverId) || !positive(clientId) ||
      snapshot.serverId !== serverId || snapshot.clientId !== clientId || !positive(nowMs) ||
      typeof mapping.assetName !== 'string' || !/^[A-Za-z0-9À-ɏ .,:;()/&+'#_@-]{1,200}$/.test(mapping.assetName.trim()) ||
      (rem0teComputerId !== undefined && (typeof rem0teComputerId !== 'string' ||
        !/^[A-Za-z0-9_-]{8,64}$/.test(rem0teComputerId)))) throw invalid();
  const asset = 'urb:'+serverId+':'+clientId;
  const points: { externalId:string; pointAt:string; location:'unknown' }[] = [];
  const seen = new Set<string>();
  for (const kind of ['file','image'] as const) {
    if (!Array.isArray(snapshot[kind])) throw invalid();
    for (const row of snapshot[kind]) {
      if (!row || row.clientid !== clientId || row.image !== (kind === 'image') || !positive(row.id)) throw invalid();
      if (row.complete !== true || (row.image && (row.restorable !== true || !positive(row.size_bytes ?? 0)))) continue;
      if (!positive(row.backuptime) || row.backuptime < Date.UTC(2000,0,1) ||
          row.backuptime > nowMs + 86400000) throw invalid();
      const externalId = asset+':'+kind+':'+row.id;
      if (seen.has(externalId)) throw invalid();
      seen.add(externalId);
      points.push({ externalId, pointAt:new Date(row.backuptime).toISOString(), location:'unknown' });
    }
  }
  points.sort((a,b) => b.pointAt.localeCompare(a.pointAt) || a.externalId.localeCompare(b.externalId));
  return { v:1, assets:[{ externalId:asset, name:mapping.assetName.trim(), type:'computer',
    ...(rem0teComputerId ? { computer:{ rem0teId:rem0teComputerId } } : {}),
    recoveryPoints:points.slice(0,50) }] };
}

/** Use one server-side binding per business. The host owns credentials, scheduling and retries. */
export async function pushSt0rBackup(options: {
  mapping: St0rMapping; snapshot: St0rSnapshot; transport: Pick<GuardedTransport,'request'>;
  origin: string; backupConnectionId: string; token: string; commit?: boolean;
}) {
  const { origin,backupConnectionId,token,transport } = options;
  let url: URL;
  try { url = new URL(origin); } catch { throw invalid(); }
  if (url.protocol !== 'https:' || (origin !== url.origin && origin !== url.origin+'/') ||
      typeof token !== 'string' || !/^rbk_[A-Za-z0-9]{8,64}_[0-9a-f]{64}$/.test(token) ||
      token.split('_')[1] !== backupConnectionId) throw invalid();
  const body = JSON.stringify(st0rBackupFeed(options.mapping,options.snapshot));
  const path = url.origin+'/api/v1/backups/push';
  const headers = { Authorization:'Bearer '+token, 'Content-Type':'application/json' };
  async function send(dry: boolean) {
    const r = await transport.request('POST',path+(dry ? '?dryRun=1' : ''),headers,body);
    if (r.status !== 200) throw new ConnectError('backup_push_refused','backup receiver refused the request',r.status);
    let response;
    try { response = JSON.parse(r.body.toString('utf8')); }
    catch { throw new ConnectError('backup_response_invalid','invalid response',502); }
    const data = response?.data;
    if (response?.success !== true || data?.contractVersion !== 1 ||
        (dry ? data.dryRun !== true || data.valid !== true : data.dryRun === true || data.assets !== 1))
      throw new ConnectError('backup_push_refused','backup feed was not accepted',400);
    return data;
  }
  const preview = await send(true);
  return options.commit === true ? await send(false) : preview;
}
