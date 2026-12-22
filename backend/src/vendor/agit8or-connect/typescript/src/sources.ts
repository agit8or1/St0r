/** Inbound rules. Resolve the source through TrustedProxyResolver before evaluation. */
import { createHash } from 'node:crypto';
import { _ip, addressInNet, canonicalJson, ConnectError, networkCategory, normalizeAddress, normalizeNet,
  type SqliteDatabase } from './index.ts';

export interface SourceRule {
  net: string; layer?: 'installation' | 'connection'; action?: 'allow' | 'deny';
  connection_id?: string; private?: boolean; temporary?: boolean; purpose?: string; expires_at?: number; note?: string;
}
const named = new Set(['pairing_status','qc_exchange','token','jwks','events','capabilities','test','resource','qc_probe','remote_actions']);
const local = new Set(['private','loopback','link_local']);
const bad = () => new ConnectError('invalid_source_rule');
const unavailable = () => new ConnectError('source_policy_unavailable', '', 403);
const seconds = () => Math.floor(Date.now() / 1000);

function validate(r: SourceRule) {
  if (!r || typeof r.net !== 'string' || r.net.length > 50) throw bad();
  const { net, layer = 'connection', action = 'allow', private: priv = false, temporary = false,
    connection_id, purpose, expires_at, note } = r;
  if (!['connection','installation'].includes(layer) || !['allow','deny'].includes(action) ||
      typeof priv !== 'boolean' || typeof temporary !== 'boolean' ||
      [connection_id,purpose,note].some(v => v !== undefined && typeof v !== 'string') ||
      (note?.length ?? 0) > 100 || ((temporary || expires_at !== undefined) && !Number.isSafeInteger(expires_at))) throw bad();
  if (layer === 'installation' ? !!connection_id : !connection_id && !(temporary && purpose === 'pairing')) throw bad();
  if (!/^[a-f0-9.:]+\/\d{1,3}$/.test(net)) throw bad();
  try {
    const n = _ip.netOf(net);
    const canonical = (n.v === 4 ? _ip.formatV4(n.addr) : _ip.formatV6(n.addr)) + '/' + n.prefix;
    if (canonical !== net) throw bad();
    if (action === 'allow') {
      const cat = networkCategory(net);
      if (normalizeNet(net) !== net || n.prefix < (n.v === 4 ? 16 : 32) ||
          ['metadata','multicast','unspecified','broadcast','reserved'].includes(cat) || (local.has(cat) && !priv)) throw bad();
    }
  } catch { throw bad(); }
  return Object.freeze({ net, layer, action, private: priv, temporary,
    ...(connection_id ? { connection_id } : {}), ...(purpose ? { purpose } : {}),
    ...(expires_at === undefined ? {} : { expires_at }), ...(note ? { note } : {}) });
}
type Rule = ReturnType<typeof validate>;
export interface SourceDecision { allowed: boolean; reason: string; step: number; source: string; connectionId?: string }

export class SourcePolicy {
  readonly version: number;
  readonly rules: readonly Rule[];
  constructor(version: number, rules: SourceRule[] = []) {
    if (!Number.isSafeInteger(version) || !Array.isArray(rules) || rules.length > 2000) throw bad();
    this.version = version;
    this.rules = Object.freeze(Array.from(rules, validate));
    Object.freeze(this);
  }
  digest() {
    const rules = this.rules.map(canonicalJson).sort((a,b) => Buffer.compare(Buffer.from(a),Buffer.from(b)));
    return createHash('sha256').update('{"rules":[' + rules.join(',') + '],"version":' + this.version + '}').digest('hex');
  }
  evaluate(value: string, { route, connectionId, activeConnections = [], now = seconds() }: {
    route: string; connectionId?: string; activeConnections?: Iterable<string>; now?: number;
  }): SourceDecision {
    const source = normalizeAddress(value) ?? '';
    const result = (step: number, reason: string, id?: string, allowed = false) =>
      ({ step, reason, connectionId: id, source, allowed });
    if (!source || !Number.isFinite(now)) return result(1,'source unreadable');
    const live = this.rules.filter(r => r.expires_at === undefined || now < r.expires_at);
    const matches = (r: Rule) => addressInNet(source, r.net);
    const inst = live.filter(r => r.layer === 'installation' && matches(r));
    if (inst.some(r => r.action === 'deny')) return result(3,'installation deny');
    if (!inst.length) return result(4,'installation allowlist');
    const rules = live.filter(r => r.layer === 'connection');
    const pairing = (r: Rule) => r.temporary && r.purpose === 'pairing';
    let layer: Rule[], id: string | undefined;
    if (route === 'health' || route === 'discovery') {
      const active = new Set(activeConnections);
      layer = rules.filter(r => pairing(r) || (r.connection_id && active.has(r.connection_id)));
    } else if (route === 'pairing') layer = rules.filter(pairing);
    else if (named.has(route) && connectionId) {
      id = connectionId;
      layer = rules.filter(r => r.connection_id === id);
    } else return result(5, named.has(route) ? 'no connection named' : 'unknown route');
    if (!layer.length) return result(5,'no connection rules',id);
    const hits = layer.filter(matches);
    if (hits.some(r => r.action === 'deny')) return result(6,'connection deny',id);
    return hits.length ? result(7,'allowed',id,true) : result(7,'connection allowlist',id);
  }
}

export function checkSourceBinding(d: SourceDecision, authenticatedId: string) {
  if (!d.allowed || !d.connectionId || d.connectionId !== authenticatedId)
    throw new ConnectError('source_not_authorised', '', 403);
}

// Conservative containment: extending an allow or dropping a deny also widens access.
function covers(a: Rule, b: Rule) {
  if (a.layer !== b.layer || a.connection_id !== b.connection_id || a.purpose !== b.purpose ||
      a.temporary !== b.temporary || a.action !== b.action || (a.expires_at ?? Infinity) < (b.expires_at ?? Infinity)) return false;
  const outer = _ip.netOf(a.net), inner = _ip.netOf(b.net);
  return outer.prefix <= inner.prefix && _ip.overlaps(outer, inner);
}
export function previewSourceChange(old: SourcePolicy, next: SourcePolicy,
  observed: Record<string, Iterable<string>> = {}, now = seconds()) {
  const lockedOut: [string,string][] = [];
  for (const [connectionId, sources] of Object.entries(observed)) {
    const opts = { route: 'token', connectionId, now };
    for (const s of sources) if (old.evaluate(s,opts).allowed && !next.evaluate(s,opts).allowed)
      lockedOut.push([connectionId,normalizeAddress(s) ?? s]);
  }
  const additions = next.rules.filter(r => r.action === 'allow' && !old.rules.some(o => covers(o,r)));
  const widens = additions.length > 0 || old.rules.some(r => r.action === 'deny' && !next.rules.some(n => covers(n,r)));
  const addsPrivate = next.rules.some(r => r.action === 'allow' && local.has(networkCategory(r.net)) &&
    !old.rules.some(o => o.net === r.net && covers(o,r)));
  const removed = old.rules.filter(r => r.action === 'allow' && !next.rules.some(n => n.net === r.net && covers(n,r)));
  return { lockedOut, newlyAllowed: additions.map(r => r.net).sort(), removed: [...new Set(removed.map(r => r.net))].sort(),
    widens, addsPrivate, needsSecondAdmin: widens || addsPrivate };
}
export function checkSourceRollback(current: SourcePolicy, target: SourcePolicy) {
  if (previewSourceChange(current,target).widens) throw new ConnectError('invalid_request','rollback must narrow');
}

export class SqliteSourcePolicyStore {
  db: SqliteDatabase;
  id: string;
  constructor(db: SqliteDatabase, id = 'default') { this.db = db; this.id = id; }
  put(policy: SourcePolicy, expectedVersion: number | null) {
    this.db.tx('source_policy_unavailable', db => {
      const row = db.prepare('SELECT version FROM connect_source_policy WHERE id=?').get(this.id);
      if ((row?.version ?? null) !== expectedVersion || (row && policy.version <= row.version))
        throw new ConnectError('conflict','source policy changed',409);
      db.prepare(`INSERT INTO connect_source_policy (id,version,document,digest,updated_at) VALUES (?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET version=excluded.version,document=excluded.document,
        digest=excluded.digest,updated_at=excluded.updated_at`)
        .run(this.id,policy.version,JSON.stringify(policy),policy.digest(),seconds());
    });
  }
  get(): SourcePolicy {
    return this.db.tx('source_policy_unavailable', db => {
      const row = db.prepare('SELECT version,document,digest FROM connect_source_policy WHERE id=?').get(this.id);
      try {
        const doc = JSON.parse(row.document);
        const policy = new SourcePolicy(doc.version,doc.rules);
        if (row.version !== policy.version || row.digest !== policy.digest()) throw unavailable();
        return policy;
      } catch { throw unavailable(); }
    });
  }
}
