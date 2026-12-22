/** Direct peer sync after source, signature, envelope and live tenant-grant checks. */
import { canonicalJson, ConnectError, sha256Hex } from './index.ts';
import type { Catalog as ApplicationCatalog } from './catalog.ts';

export interface SyncBinding {
  owner_id: string; connection_id: string; peer_installation: string; local_tenant: string; remote_tenant: string;
  local_app: string; peer_app: string; negotiated: Record<string,number>;
  active: boolean; scopes: string[]; inbound_events: string[];
}
export interface SyncChange {
  profile: string; type: string; data: Record<string,unknown>; revision: number;
  event_key: string; subject_key: string; payload_hash: string;
}

export function syncRoutes(catalog: ApplicationCatalog, local: string, peer: string, negotiated: Record<string,number>) {
  const rows: {profile:string; direction:'in'|'out'; type:string}[] = [];
  if (local === peer) return rows;
  for (const [profile,p] of Object.entries(catalog.profiles)) {
    if (negotiated[p.extension.name] !== p.extension.version) continue;
    for (const e of p.events) {
      if (e.sender === peer && e.receiver === local) rows.push({profile,direction:'in',type:e.type});
      if (e.sender === local && e.receiver === peer) rows.push({profile,direction:'out',type:e.type});
    }
  }
  return rows.sort((a,b) => {
    for (const k of ['profile','direction','type'] as const) {
      if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
    }
    return 0;
  });
}

const digest = (parts: unknown[]) => sha256Hex(canonicalJson(parts));

export function prepareSync(catalog: ApplicationCatalog, b: SyncBinding, e: Record<string,any>): SyncChange {
  const ids = [b.owner_id,b.connection_id,b.peer_installation,b.local_tenant,b.remote_tenant,b.local_app,b.peer_app];
  if (!ids.every(v => typeof v === 'string' && v.length) || b.active !== true ||
      e.tenant !== b.remote_tenant || e.sender !== b.peer_installation ||
      !Array.isArray(b.scopes) || !b.scopes.includes('events:publish') ||
      !Array.isArray(b.inbound_events) || !b.inbound_events.includes(e.type) ||
      (e.origin !== undefined && e.origin !== e.sender) || (e.hops !== undefined && e.hops !== 0))
    throw new ConnectError('event_type_not_allowed','no active direct route',403);
  const matches = syncRoutes(catalog,b.local_app,b.peer_app,b.negotiated)
    .filter(r => r.direction === 'in' && r.type === e.type);
  if (matches.length !== 1) throw new ConnectError('event_type_not_allowed','expected one negotiated profile',403);
  const { profile } = matches[0];
  const result = catalog.receiveEventData(profile,e.type,e.data);
  if (result.errors.length || typeof e.id !== 'string' || !e.id || (e.version !== undefined && e.version !== 1))
    throw new ConnectError('invalid_request','invalid profile event');
  const data = result.data as Record<string,any>;
  const obj = data.incident_id ?? data.device_id ?? data.asset_id ?? data.firewall?.id;
  if (!obj || !Number.isSafeInteger(data.revision) || data.revision < 1)
    throw new ConnectError('invalid_request','invalid subject or revision');
  const scope = [b.owner_id,b.connection_id,b.peer_installation];
  return { profile,type:e.type,data,revision:data.revision,event_key:digest([...scope,e.id]),
    subject_key:digest([...scope,b.remote_tenant,b.local_tenant,profile,data.schema,obj]),
    payload_hash:digest([e.type,data]) };
}

export type SyncQuery = (sql:string, args:unknown[]) => Promise<Record<string,any>[]>;
/** Run on ONE host transaction. Query returns rows (empty for writes). Roll back on all errors. */
export async function applySync(query: SyncQuery, dialect: 'postgres'|'mysql'|'sqlite', change: SyncChange,
  apply: (change: SyncChange) => Promise<void>) {
  if (!['postgres','mysql','sqlite'].includes(dialect)) throw new Error('unsupported database');
  const lock = dialect === 'sqlite' ? '' : ' FOR UPDATE';
  const run = (sql:string,args:unknown[]) => {
    let n = 0;
    return query(dialect === 'postgres' ? sql.replace(/\?/g,()=>'$'+(++n)) : sql,args);
  };
  const receipt = dialect === 'mysql' ? ' ON DUPLICATE KEY UPDATE event_key=event_key' : ' ON CONFLICT (event_key) DO NOTHING';
  const cursor = dialect === 'mysql' ? ' ON DUPLICATE KEY UPDATE subject_key=subject_key' : ' ON CONFLICT (subject_key) DO NOTHING';
  const { event_key:event,subject_key:subject,payload_hash:hash,revision } = change;
  await run('INSERT INTO connect_sync_receipt (event_key,subject_key,payload_hash,outcome,received_at) VALUES (?,?,?,?,?)'+receipt,
    [event,subject,hash,'pending',Math.floor(Date.now()/1000)]);
  const [seen] = await run('SELECT subject_key,payload_hash,outcome FROM connect_sync_receipt WHERE event_key=?'+lock,[event]);
  if (seen.subject_key !== subject || seen.payload_hash !== hash)
    throw new ConnectError('conflict','event id reused for different content',409);
  if (seen.outcome !== 'pending') return 'duplicate';
  await run('INSERT INTO connect_sync_cursor (subject_key,revision,payload_hash) VALUES (?,?,?)'+cursor,[subject,0,'0'.repeat(64)]);
  const [row] = await run('SELECT revision,payload_hash FROM connect_sync_cursor WHERE subject_key=?'+lock,[subject]);
  const last = Number(row.revision);
  if (!Number.isSafeInteger(last) || last < 0) throw new Error('invalid saved revision');
  let outcome: 'applied'|'stale'|'unchanged'|'conflict';
  if (revision > last) {
    await apply(change);
    await run('UPDATE connect_sync_cursor SET revision=?,payload_hash=? WHERE subject_key=?',[revision,hash,subject]);
    outcome = 'applied';
  } else if (revision < last) outcome = 'stale';
  else outcome = hash === row.payload_hash ? 'unchanged' : 'conflict';
  await run('UPDATE connect_sync_receipt SET outcome=? WHERE event_key=?',[outcome,event]);
  return outcome;
}
