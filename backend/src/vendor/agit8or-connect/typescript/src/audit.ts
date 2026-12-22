/** Append-only storage and signed exports, interoperable with Python audit.py. */
import type { KeyObject } from 'node:crypto';
import { canonicalJson, ConnectError, entryHash, GENESIS, sha256Hex, signCompact, thumbprint,
  TYP_CHECKPOINT, verifyAuditExport, type AuditEntry, type SqliteDatabase } from './index.ts';

const sensitive = /secret|password|passwd|token|assertion|dpop|authorization|private|pepper|cookie|session|code|verifier|seed|api[_-]?key|credential|signature/i;
const identifier = /(^|_)(id|kid|jkt|thumbprint|hash|digest|fingerprint|sha256)$/i;
const safe = new Set(['code_sha256_prefix','error_code','status_code']);
const marker = (s: string) => 'redacted:' + sha256Hex(s).slice(0,12);
const seconds = () => Math.floor(Date.now()/1000);
const fail = () => new ConnectError('audit_invalid','invalid audit record or checkpoint');
const storageError = 'audit_unavailable';

function redact(value: unknown, depth: number, key: string): unknown {
  if (depth > 4) return '[nested]';
  if (typeof value === 'string') {
    if (/^[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}$/.test(value) || value.includes('-----BEGIN') ||
        /^\d{5}-\d{5}$/.test(value) || (!identifier.test(key) && /^[\w+/=-]{40,}$/.test(value))) return marker(value);
    return Array.from(value).slice(0,256).join('');
  }
  if (Array.isArray(value)) return value.slice(0,64).map(v => redact(v,depth+1,key));
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).slice(0,64).map(([name,v]) => {
      const k = Array.from(name).slice(0,64).join('');
      if (!safe.has(k) && sensitive.test(k) && !identifier.test(k)) {
        const text = canonicalJson(v);
        return [k, ['null','""','[]','{}'].includes(text) ? JSON.parse(text) : marker(text)];
      }
      return [k,redact(v,depth+1,k)];
    });
    return Object.fromEntries(entries);
  }
  if (typeof value === 'number' && Number.isSafeInteger(Math.trunc(value))) return Math.trunc(value);
  if (value === null || typeof value === 'boolean') return value;
  throw fail();
}

export function redactAudit(record: Record<string,unknown>): Record<string,unknown> {
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw fail();
  return redact(record,0,'') as Record<string,unknown>;
}

export interface AuditHead { seq: number; hash: string }
export interface AuditCheckpoint extends AuditHead { jws: string }

export function signCheckpoint(key: KeyObject, issuer: string, head: AuditHead, now = seconds()): string {
  if (!issuer || !Number.isSafeInteger(head.seq) || head.seq < 1 || !/^[a-f0-9]{64}$/.test(head.hash) ||
      !Number.isSafeInteger(now)) throw fail();
  return signCompact(key,{ alg:'EdDSA', typ:TYP_CHECKPOINT, kid:thumbprint(key) },
    { iss:issuer, seq:head.seq, hash:head.hash, iat:now });
}

/** Validate locally before releasing a bundle. Supply externally retained checkpoints when available. */
export function auditExport(entries: AuditEntry[], checkpoint: string, key: KeyObject, issuer: string,
  known: AuditHead[] = []) {
  if (!entries.length) throw fail();
  const bundle = { format:'agit8or-connect-audit-export/1', issuer, start_seq:entries[0].seq,
    start_prev:entries[0].prev_hash, entries, checkpoint };
  verifyAuditExport(bundle,key,issuer,known);
  return bundle;
}

export class SqliteAuditLog {
  private db: SqliteDatabase;
  private clock: () => number;
  constructor(db: SqliteDatabase, clock = seconds) { this.db = db; this.clock = clock; }

  head(): AuditHead | undefined {
    return this.db.tx(storageError, db => db.prepare('SELECT seq,hash FROM connect_audit ORDER BY seq DESC LIMIT 1').get());
  }

  append(input: Record<string,unknown>): AuditEntry {
    const record = redactAudit(input);
    return this.db.tx(storageError, db => {
      const head = db.prepare('SELECT seq,hash FROM connect_audit ORDER BY seq DESC LIMIT 1').get();
      const seq = head ? head.seq+1 : 1;
      const prev_hash = head ? head.hash : GENESIS;
      const hash = entryHash(prev_hash,record);
      db.prepare('INSERT INTO connect_audit (seq,record,prev_hash,hash,created_at) VALUES (?,?,?,?,?)')
        .run(seq,canonicalJson(record),prev_hash,hash,Math.floor(this.clock()));
      return { seq,record,prev_hash,hash };
    });
  }

  entries(after = 0, limit = 100000): AuditEntry[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100000) throw fail();
    return this.db.tx(storageError, db => db.prepare(
      'SELECT seq,record,prev_hash,hash FROM connect_audit WHERE seq>? ORDER BY seq LIMIT ?')
      .all(after,limit).map(r => ({ ...r,record:JSON.parse(r.record) })));
  }

  checkpoint(key: KeyObject, issuer: string): AuditCheckpoint {
    return this.db.tx(storageError, db => {
      const head = db.prepare('SELECT seq,hash FROM connect_audit ORDER BY seq DESC LIMIT 1').get();
      if (!head) throw fail();
      const now = Math.floor(this.clock());
      const jws = signCheckpoint(key,issuer,head,now);
      db.prepare('INSERT INTO connect_audit_checkpoint (seq,hash,jws,created_at) VALUES (?,?,?,?)')
        .run(head.seq,head.hash,jws,now);
      return { ...head,jws };
    });
  }

  checkpoints(): AuditCheckpoint[] {
    return this.db.tx(storageError, db => db.prepare(
      'SELECT seq,hash,jws FROM connect_audit_checkpoint ORDER BY seq').all().map(r => ({ ...r })));
  }
}
