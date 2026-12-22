/** Async PostgreSQL adapters. Supply a host-managed pg-compatible pool, never a synchronous ReplayStore. */
import type { KeyObject } from 'node:crypto';
import { SCHEMA, ConnectError, MAX_REPLAY_TTL, SourcePolicy, GENESIS, entryHash, canonicalJson,
  redactAudit, signCheckpoint, destinationDigest, destinationRecord, validateDestination, loadCheckedDestination,
  destinationUnavailable, sanitizeEvidence, authenticateResourceRequest, verifyClientAssertion, verifyDpopProof,
  type ApprovedDestination, type ActionRequest, type AuditHead, type AuditEntry, type ReplayStore } from './index.ts';

export interface PgConnection {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string,any>[]; rowCount: number | null }>;
  release(discard?: boolean): void;
}
export interface PgPool { connect(): Promise<PgConnection> }
const seconds = () => Math.floor(Date.now()/1000);
const conflict = () => new ConnectError('conflict','version changed',409);
const invalid = () => new ConnectError('invalid_request','invalid storage arguments');
const audit = 'audit_unavailable', approval = 'approval_store_unavailable', replay = 'replay_store_unavailable';
const source = 'source_policy_unavailable', destination = 'destination_policy_unavailable';

export function pgInteger(value: unknown): number {
  if (typeof value !== 'bigint' && typeof value !== 'number' &&
      (typeof value !== 'string' || !/^-?\d+$/.test(value))) throw new Error('invalid database integer');
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error('database integer outside safe range');
  return n;
}

export class PostgresDatabase {
  private pool: PgPool;
  constructor(pool: PgPool) { this.pool = pool; }

  async tx<T>(code: string, fn: (db: PgConnection) => Promise<T>): Promise<T> {
    let db: PgConnection | undefined;
    let discard = false;
    try {
      db = await this.pool.connect();
      await db.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      const result = await fn(db);
      await db.query('COMMIT');
      return result;
    } catch (err) {
      if (db) {
        try { await db.query('ROLLBACK'); } catch { discard = true; }
      }
      if (err instanceof ConnectError) throw err;
      throw new ConnectError(code,'storage unavailable',503);
    } finally { db?.release(discard); }
  }

  migrate() {
    return this.tx('storage_unavailable', async db => {
      for (const ddl of SCHEMA) await db.query(ddl);
    });
  }
}

class Store {
  protected db: PostgresDatabase;
  protected now: () => number;
  constructor(db: PostgresDatabase, clock = seconds) {
    this.db = db;
    this.now = () => Math.floor(clock());
  }
}

const last = async (db: PgConnection): Promise<AuditHead | undefined> => {
  const [row] = (await db.query('SELECT seq,hash FROM connect_audit ORDER BY seq DESC LIMIT 1')).rows;
  return row && { seq:pgInteger(row.seq), hash:row.hash };
};

export class PostgresAuditLog extends Store {
  head() { return this.db.tx(audit,last); }

  async append(input: Record<string,unknown>): Promise<AuditEntry> {
    const record = redactAudit(input);
    return this.db.tx(audit, async db => {
      // Serialize through the first insert too. Ordinary readers can still observe the committed prefix.
      await db.query('LOCK TABLE connect_audit IN SHARE ROW EXCLUSIVE MODE');
      const head = await last(db);
      const seq = pgInteger((head?.seq ?? 0)+1);
      const prev_hash = head ? head.hash : GENESIS;
      const hash = entryHash(prev_hash,record);
      await db.query('INSERT INTO connect_audit (seq,record,prev_hash,hash,created_at) VALUES ($1,$2,$3,$4,$5)',
        [seq,canonicalJson(record),prev_hash,hash,this.now()]);
      return { seq,record,prev_hash,hash };
    });
  }

  async entries(after = 0, limit = 100000): Promise<AuditEntry[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100000) throw invalid();
    return this.db.tx(audit, async db => {
      const result = await db.query('SELECT seq,record,prev_hash,hash FROM connect_audit WHERE seq>$1 ORDER BY seq LIMIT $2',
        [after,limit]);
      return result.rows.map(r => ({ seq:pgInteger(r.seq), record:JSON.parse(r.record), prev_hash:r.prev_hash, hash:r.hash }));
    });
  }

  checkpoint(key: KeyObject, issuer: string) {
    return this.db.tx(audit, async db => {
      const head = await last(db);
      if (!head) throw new ConnectError('audit_invalid','empty audit log');
      const now = this.now();
      const jws = signCheckpoint(key,issuer,head,now);
      await db.query('INSERT INTO connect_audit_checkpoint (seq,hash,jws,created_at) VALUES ($1,$2,$3,$4)',
        [head.seq,head.hash,jws,now]);
      return { ...head,jws };
    });
  }

  checkpoints() {
    return this.db.tx(audit, async db => (await db.query(
      'SELECT seq,hash,jws FROM connect_audit_checkpoint ORDER BY seq')).rows
      .map(r => ({ seq:pgInteger(r.seq), hash:r.hash, jws:r.jws })));
  }
}

export class PostgresReplayStore extends Store {
  async reserve(namespace: string, key: string, expiresAt: number) {
    const now = this.now();
    const exp = Math.min(Math.floor(expiresAt),now + MAX_REPLAY_TTL);
    if (!namespace || !key || namespace.length > 64 || key.length > 512 || !Number.isSafeInteger(exp)) throw invalid();
    return this.db.tx(replay, async db => (await db.query(
      `INSERT INTO connect_replay (namespace,key,expires_at) VALUES ($1,$2,$3)
       ON CONFLICT (namespace,key) DO UPDATE SET expires_at=excluded.expires_at
       WHERE connect_replay.expires_at <= $4`,[namespace,key,Math.max(exp,now+1),now])).rowCount === 1);
  }

  purge(limit = 10000) {
    return this.db.tx(replay, async db => (await db.query(
      `DELETE FROM connect_replay WHERE (namespace,key) IN
       (SELECT namespace,key FROM connect_replay WHERE expires_at <= $1 LIMIT $2 FOR UPDATE SKIP LOCKED)`,
      [this.now(),limit])).rowCount);
  }

  // A synchronous verifier must never see a Promise as its boolean replay decision.
  // Hold the validated result privately until the database confirms the single reservation.
  private async checked<T>(verify: (capture: ReplayStore) => T): Promise<T> {
    const pending: [string,string,number][] = [];
    const result = verify({ add(ns,key,exp) { pending.push([ns,key,exp]); return true; } });
    if (pending.length !== 1) throw new ConnectError(replay,'expected one replay reservation',503);
    if (!await this.reserve(...pending[0])) throw new ConnectError('replayed','already used',401);
    return result;
  }

  authenticateResourceRequest(options: Omit<Parameters<typeof authenticateResourceRequest>[0],'replay'>) {
    return this.checked(replay => authenticateResourceRequest({ ...options,replay }));
  }
  verifyDpopProof(token: string, options: Omit<Parameters<typeof verifyDpopProof>[1],'replay'>) {
    return this.checked(replay => verifyDpopProof(token,{ ...options,replay }));
  }
  verifyClientAssertion(token: string, keys: Parameters<typeof verifyClientAssertion>[1],
    options: Omit<Parameters<typeof verifyClientAssertion>[2],'replay'>) {
    return this.checked(replay => verifyClientAssertion(token,keys,{ ...options,replay }));
  }
}

export class PostgresRateLimitStore extends Store {
  async hit(bucket: string, start: number, window: number, amount = 1) {
    if (!Number.isSafeInteger(amount) || amount < 1 || !Number.isSafeInteger(window) || window < 1) throw invalid();
    return this.db.tx('rate_limit_unavailable', async db => pgInteger((await db.query(
      `INSERT INTO connect_ratelimit (bucket,window_start,count,expires_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (bucket,window_start) DO UPDATE SET count=connect_ratelimit.count+excluded.count RETURNING count`,
      [bucket,start,amount,start+2*window])).rows[0].count));
  }
  get(bucket: string, start: number) {
    return this.db.tx('rate_limit_unavailable', async db => pgInteger((await db.query(
      'SELECT count FROM connect_ratelimit WHERE bucket=$1 AND window_start=$2',[bucket,start])).rows[0]?.count ?? 0));
  }
}

export class PostgresSourcePolicyStore extends Store {
  put(policy: SourcePolicy, expected: number | null, id = 'default') {
    return this.db.tx(source, async db => {
      const params = [id,policy.version,JSON.stringify(policy),policy.digest(),this.now()];
      const result = expected === null
        ? await db.query(`INSERT INTO connect_source_policy (id,version,document,digest,updated_at)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,params)
        : await db.query(`UPDATE connect_source_policy SET version=$2,document=$3,digest=$4,updated_at=$5
            WHERE id=$1 AND version=$6 AND version<$2`,[...params,expected]);
      if (result.rowCount !== 1) throw conflict();
    });
  }
  get(id = 'default') {
    return this.db.tx(source, async db => {
      const [row] = (await db.query('SELECT version,document,digest FROM connect_source_policy WHERE id=$1',[id])).rows;
      try {
        const doc = JSON.parse(row.document);
        const p = new SourcePolicy(doc.version,doc.rules);
        if (pgInteger(row.version) === p.version && row.digest === p.digest()) return p;
      } catch { /* same refusal for missing or invalid policy */ }
      throw new ConnectError(source,'no valid policy',403);
    });
  }
}

export class PostgresDestinationStore extends Store {
  async put(d: ApprovedDestination, expected: number | null) {
    validateDestination(d);
    const params = [d.connection_id,d.version ?? 1,JSON.stringify(destinationRecord(d)),destinationDigest(d),this.now()];
    return this.db.tx(destination, async db => {
      const result = expected === null
        ? await db.query(`INSERT INTO connect_destination (connection_id,version,record,digest,updated_at)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT (connection_id) DO NOTHING`,params)
        : await db.query(`UPDATE connect_destination SET version=$2,record=$3,digest=$4,updated_at=$5
            WHERE connection_id=$1 AND version=$6 AND version<$2`,[...params,expected]);
      if (result.rowCount !== 1) throw conflict();
      return d;
    });
  }
  get(id: string) {
    return this.db.tx(destination, async db => {
      const [row] = (await db.query('SELECT version,record,digest FROM connect_destination WHERE connection_id=$1',[id])).rows;
      if (!row) throw destinationUnavailable('no approved destination');
      const d = loadCheckedDestination(JSON.parse(row.record),row.digest,id);
      if ((d.version ?? 1) !== pgInteger(row.version)) throw destinationUnavailable('inconsistent version');
      return d;
    });
  }
  async block(id: string, evidence: Record<string,unknown>) {
    const d = await this.get(id);
    if (d.state === 'security_blocked') return d;
    return this.put({ ...d, state:'security_blocked', evidence:sanitizeEvidence(evidence), version:(d.version ?? 1)+1 },d.version ?? 1);
  }
}

export class PostgresActionApprovalStore extends Store {
  create(r: ActionRequest) {
    return this.db.tx(approval, async db => {
      await db.query(`INSERT INTO connect_action_approval
        (id,connection_id,tenant,target,action_type,params_sha256,operator,required_scope,requested_at,expires_at,status,record)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11)`,
        [r.id,r.connection_id,r.tenant,r.target,r.action_type,r.params_sha256,r.operator,r.required_scope,
          r.requested_at,r.expires_at,JSON.stringify({ target:r.target,action_type:r.action_type })]);
    });
  }
  get(id: string) {
    return this.db.tx(approval, async db => {
      const [row] = (await db.query('SELECT * FROM connect_action_approval WHERE id=$1',[id])).rows;
      if (!row) return null;
      for (const k of ['requested_at','expires_at','decided_at','consumed_at']) if (row[k] !== null) row[k] = pgInteger(row[k]);
      return { ...row, operator: String(row.operator) };
    });
  }
  decide(id: string, approve: boolean, admin: string, now = this.now()) {
    if (!admin) return Promise.reject(invalid());
    return this.db.tx(approval, async db => (await db.query(
      `UPDATE connect_action_approval SET status=$1,decided_by=$2,decided_at=$3
       WHERE id=$4 AND status='pending' AND operator<>$2 AND expires_at>$3`,
      [approve ? 'approved' : 'denied',admin,now,id])).rowCount === 1);
  }
  consume(id: string, m: Pick<ActionRequest,'connection_id'|'tenant'|'target'|'action_type'|'params_sha256'>, now = this.now()) {
    return this.db.tx(approval, async db => (await db.query(
      `UPDATE connect_action_approval SET status='consumed',consumed_at=$1
       WHERE id=$2 AND status='approved' AND expires_at>$1 AND connection_id=$3 AND tenant=$4
       AND target=$5 AND action_type=$6 AND params_sha256=$7`,
      [now,id,m.connection_id,m.tenant,m.target,m.action_type,m.params_sha256])).rowCount === 1);
  }
}
