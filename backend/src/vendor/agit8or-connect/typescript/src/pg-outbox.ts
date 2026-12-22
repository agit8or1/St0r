/** PostgreSQL worker leases. Same rows, time units and retry budget as SqliteEventQueue. */
import { ConnectError } from './index.ts';
import { positive, permanent, type ClaimedEvent, type EventInput } from './outbox.ts';
import { PostgresDatabase, pgInteger } from './postgres.ts';

const unavailable = 'event_queue_unavailable';

export class PostgresEventQueue {
  private db: PostgresDatabase;
  private now: () => number;
  private lease: number;
  private maxAge: number;
  private maxReached: number;
  constructor(db: PostgresDatabase, { clock = () => Date.now()/1000, lease = 60, maxAge = 7*86400, maxReached = 12 } = {}) {
    this.db = db;
    this.now = () => Math.floor(clock());
    this.lease = positive(lease);
    this.maxAge = positive(maxAge);
    this.maxReached = positive(maxReached);
  }

  async enqueue(e: EventInput) {
    const bytes = Buffer.from(e.body);
    const body = bytes.toString('utf8');
    if (!Buffer.from(body).equals(bytes) || body.includes('\0')) throw new ConnectError('invalid_request','invalid UTF-8 JSON body');
    const params = [e.event_id,e.connection_id,e.event_type,e.tenant,body,this.now()];
    return this.db.tx(unavailable, async db => pgInteger((await db.query(
      `WITH next_seq AS (
        INSERT INTO connect_event_seq (connection_id,seq) VALUES ($2,1)
        ON CONFLICT (connection_id) DO UPDATE SET seq=connect_event_seq.seq+1 RETURNING seq
      ) INSERT INTO connect_event_queue
        (event_id,connection_id,seq,event_type,tenant,body,created_at,status,attempts,reached_attempts,next_attempt_at)
        SELECT $1,$2,seq,$3,$4,$5,$6,'pending',0,0,$6 FROM next_seq RETURNING seq`,params)).rows[0].seq));
  }

  async claim(id: string, worker: string, limit = 10): Promise<ClaimedEvent[]> {
    if (!worker) throw new ConnectError('invalid_request','unique lease owner required');
    return this.db.tx(unavailable, async db => {
      const now = this.now();
      const result = await db.query(
        `WITH due AS (
          SELECT event_id,created_at < $5 AS expired FROM connect_event_queue
          WHERE connection_id=$1 AND status='pending' AND next_attempt_at<=$2
            AND (lease_until IS NULL OR lease_until<=$2)
          ORDER BY seq LIMIT $3 FOR UPDATE SKIP LOCKED
        ) UPDATE connect_event_queue AS q SET
          status=CASE WHEN due.expired THEN 'dead' ELSE 'pending' END,
          last_error=CASE WHEN due.expired THEN 'too old' ELSE q.last_error END,
          lease_owner=CASE WHEN due.expired THEN NULL ELSE $4::text END,
          lease_until=CASE WHEN due.expired THEN NULL ELSE $6::bigint END
        FROM due WHERE q.event_id=due.event_id
        RETURNING q.event_id,q.seq,q.event_type,q.tenant,q.body,q.created_at,q.attempts,q.reached_attempts,q.status`,
        [id,now,positive(limit),worker,now-this.maxAge,now+this.lease]);
      return result.rows.filter(r => r.status === 'pending').map(r => ({
        event_id:r.event_id, seq:pgInteger(r.seq), event_type:r.event_type, tenant:r.tenant,
        body:Buffer.from(r.body,'utf8'), created_at:pgInteger(r.created_at),
        attempts:pgInteger(r.attempts), reached_attempts:pgInteger(r.reached_attempts)
      })).sort((a,b) => a.seq-b.seq);
    });
  }

  markDelivered(id: string, worker: string) {
    return this.db.tx(unavailable, async db => (await db.query(
      `UPDATE connect_event_queue SET status='delivered',delivered_at=$3,lease_owner=NULL,lease_until=NULL
       WHERE event_id=$1 AND status='pending' AND lease_owner=$2 AND lease_until>$3`,
      [id,worker,this.now()])).rowCount === 1);
  }

  recordFailure(id: string, worker: string, { reached, httpStatus, error, retryAt }: {
    reached: boolean; httpStatus?: number; error?: string; retryAt?: number;
  }): Promise<'pending' | 'dead' | 'not_leased'> {
    return this.db.tx(unavailable, async db => {
      const now = this.now();
      const result = await db.query(
        `UPDATE connect_event_queue SET attempts=attempts+$4,reached_attempts=reached_attempts+$4,
          status=CASE WHEN $5::boolean OR reached_attempts+$4 >= $6 THEN 'dead' ELSE 'pending' END,
          next_attempt_at=$7,last_error=$8,lease_owner=NULL,lease_until=NULL
         WHERE event_id=$1 AND status='pending' AND lease_owner=$2 AND lease_until>$3 RETURNING status`,
        [id,worker,now,reached ? 1 : 0,reached && permanent.has(httpStatus ?? 0),this.maxReached,
          Math.floor(retryAt ?? now+60),(error || String(httpStatus ?? '')).slice(0,200)]);
      return result.rows[0]?.status ?? 'not_leased';
    });
  }

  requeue(id: string) {
    return this.db.tx(unavailable, async db => (await db.query(
      `UPDATE connect_event_queue SET status='pending',reached_attempts=0,next_attempt_at=$2,created_at=$2,
        requeued_from='dead',lease_owner=NULL,lease_until=NULL WHERE event_id=$1 AND status='dead'`,
      [id,this.now()])).rowCount === 1);
  }

  cancelConnection(id: string) {
    return this.db.tx(unavailable, async db => pgInteger((await db.query(
      `UPDATE connect_event_queue SET status='cancelled',lease_owner=NULL,lease_until=NULL
       WHERE connection_id=$1 AND status='pending'`,[id])).rowCount));
  }

  counts(id: string): Promise<Record<string,number>> {
    return this.db.tx(unavailable, async db => Object.fromEntries((await db.query(
      'SELECT status,count(*) AS n FROM connect_event_queue WHERE connection_id=$1 GROUP BY status',[id]))
      .rows.map(r => [r.status,pgInteger(r.n)])));
  }
}
