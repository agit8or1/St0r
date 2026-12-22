/** At-least-once event delivery. Shares the Python SqlEventQueue tables and Unix-second timestamps. */
import { ConnectError, type SqliteDatabase } from './index.ts';

export const permanent = new Set([400,401,403,404,405,409,410,413,415,422]);
const failure = 'event_queue_unavailable';
export interface EventInput {
  event_id: string; connection_id: string; event_type: string; tenant: string; body: Uint8Array;
}
export interface ClaimedEvent extends Omit<EventInput,'connection_id'|'body'> {
  body: Buffer; seq: number; attempts: number; reached_attempts: number; created_at: number;
}
export function positive(n: number) {
  if (!Number.isSafeInteger(n) || n < 1) throw new ConnectError('invalid_request','positive integer required');
  return n;
}
export class SqliteEventQueue {
  private db: SqliteDatabase;
  private now: () => number;
  private lease: number;
  private maxAge: number;
  private maxReached: number;
  constructor(db: SqliteDatabase, { clock = () => Date.now()/1000, lease = 60, maxAge = 7*86400, maxReached = 12 } = {}) {
    this.db = db;
    this.now = () => Math.floor(clock());
    this.lease = positive(lease);
    this.maxAge = positive(maxAge);
    this.maxReached = positive(maxReached);
  }
  enqueue(event: EventInput): number {
    const bytes = Buffer.from(event.body);
    const body = bytes.toString('utf8');
    if (!Buffer.from(body).equals(bytes) || body.includes('\0')) throw new ConnectError('invalid_request','invalid UTF-8 JSON body');
    return this.db.tx(failure, db => {
      const now = this.now();
      const { seq } = db.prepare(`INSERT INTO connect_event_seq (connection_id,seq) VALUES (?,1)
        ON CONFLICT(connection_id) DO UPDATE SET seq=seq+1 RETURNING seq`).get(event.connection_id);
      db.prepare(`INSERT INTO connect_event_queue
        (event_id,connection_id,seq,event_type,tenant,body,created_at,status,attempts,reached_attempts,next_attempt_at)
        VALUES (?,?,?,?,?,?,?,'pending',0,0,?)`)
        .run(event.event_id,event.connection_id,seq,event.event_type,event.tenant,body,now,now);
      return seq;
    });
  }
  claim(connectionId: string, worker: string, limit = 10): ClaimedEvent[] {
    if (!worker) throw new ConnectError('invalid_request','unique lease owner required');
    return this.db.tx(failure, db => {
      const now = this.now();
      // BEGIN IMMEDIATE serializes selection and lease assignment across processes.
      const rows = db.prepare(`SELECT event_id,seq,event_type,tenant,body,created_at,attempts,reached_attempts
        FROM connect_event_queue WHERE connection_id=? AND status='pending' AND next_attempt_at<=?
        AND (lease_until IS NULL OR lease_until<=?) ORDER BY seq LIMIT ?`).all(connectionId,now,now,positive(limit));
      const claimed: ClaimedEvent[] = [];
      for (const row of rows) {
        if (now - row.created_at > this.maxAge) {
          db.prepare(`UPDATE connect_event_queue SET status='dead',last_error='too old',lease_owner=NULL,
            lease_until=NULL WHERE event_id=?`).run(row.event_id);
          continue;
        }
        db.prepare('UPDATE connect_event_queue SET lease_owner=?,lease_until=? WHERE event_id=?')
          .run(worker,now+this.lease,row.event_id);
        claimed.push({ ...row, body: Buffer.from(row.body,'utf8') });
      }
      return claimed;
    });
  }
  markDelivered(id: string, worker: string): boolean {
    return this.db.tx(failure, db => {
      const now = this.now();
      return !!db.prepare(`UPDATE connect_event_queue SET status='delivered',delivered_at=?,lease_owner=NULL,
        lease_until=NULL WHERE event_id=? AND status='pending' AND lease_owner=? AND lease_until>?`)
        .run(now,id,worker,now).changes;
    });
  }
  recordFailure(id: string, worker: string, { reached, httpStatus, error, retryAt }: {
    reached: boolean; httpStatus?: number; error?: string; retryAt?: number;
  }): 'pending' | 'dead' | 'not_leased' {
    return this.db.tx(failure, db => {
      const now = this.now();
      const row = db.prepare(`SELECT reached_attempts FROM connect_event_queue WHERE event_id=?
        AND status='pending' AND lease_owner=? AND lease_until>?`).get(id,worker,now);
      if (!row) return 'not_leased';
      const spent = reached ? 1 : 0;
      const status = (reached && permanent.has(httpStatus ?? 0)) || row.reached_attempts + spent >= this.maxReached
        ? 'dead' : 'pending';
      db.prepare(`UPDATE connect_event_queue SET status=?,attempts=attempts+?,reached_attempts=reached_attempts+?,
        next_attempt_at=?,last_error=?,lease_owner=NULL,lease_until=NULL WHERE event_id=?`)
        .run(status,spent,spent,Math.floor(retryAt ?? now+60),(error || String(httpStatus ?? '')).slice(0,200),id);
      return status;
    });
  }
  requeue(id: string): boolean {
    return this.db.tx(failure, db => {
      const now = this.now();
      return !!db.prepare(`UPDATE connect_event_queue SET status='pending',reached_attempts=0,next_attempt_at=?,
        created_at=?,requeued_from='dead',lease_owner=NULL,lease_until=NULL WHERE event_id=? AND status='dead'`)
        .run(now,now,id).changes;
    });
  }
  cancelConnection(connectionId: string): number {
    return this.db.tx(failure, db => Number(db.prepare(`UPDATE connect_event_queue SET status='cancelled',
      lease_owner=NULL,lease_until=NULL WHERE connection_id=? AND status='pending'`).run(connectionId).changes));
  }
  counts(connectionId: string): Record<string, number> {
    return this.db.tx(failure, db => Object.fromEntries(db.prepare(`SELECT status,count(*) AS n FROM connect_event_queue
      WHERE connection_id=? GROUP BY status`).all(connectionId).map(r => [r.status,r.n])));
  }
}
