// St0r's Agit8or Connect installation (roadmap INTG-5): identity, discovery document, connection records and the
// helpers shared by the inbound (inbound.ts) and outbound (outbound.ts, lifecycle.ts) sides. It follows the
// upstream reference peer (python/agit8or_connect/reference_peer.py) with MariaDB persistence instead of memory.
import { randomUUID, type KeyObject } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import type { Pool } from 'mysql2/promise';
import {
  Catalog, ConnectError, PROTOCOL, PROTOCOL_ID, SUPPORTED_VERSIONS, type Extensions,
} from '../vendor/agit8or-connect/typescript/src/index.ts';
import { AsyncRateLimiter } from '../vendor/agit8or-connect/typescript/src/stores.ts';
import type { GuardedTransportOptions } from '../vendor/agit8or-connect/typescript/src/transport.ts';
import type { Catalog as ProfileCatalog } from '../vendor/agit8or-connect/typescript/src/catalog.ts';
import { normalizeAddress, parseProxyEntry } from '../utils/transport.js';
import { parseJson, queryOn, seconds, type Query } from './db.js';
import { auditOn, MariaDestinationStore, MariaRateLimitStore } from './stores.js';
import type { ConnectSecrets } from './keys.js';

export const API = '/connect/v1';
export const WELL_KNOWN = '/.well-known/agit8or-connect';
export const REAUTH_MAX_AGE = 300;

export interface Connection {
  id: string; name: string; role: 'initiator' | 'responder'; state: string;
  remoteInstallation: string; remoteAppType: string; remoteDisplayName: string; remoteVersion: string;
  remoteConnectionId: string; remoteBase: string; discoveryUrl: string;
  remoteEndpoints: Record<string, string>; negotiated: Record<string, number>;
  inboundScopes: string[]; outboundScopes: string[]; requestedScopes: string[]; peerRequestedScopes: string[];
  proposedTenants: { id: string; label: string }[];
  requestId: string | null; requestJti: string; requestJws: string | null; sas: string; resultJws: string | null;
  tokensNotBefore: number; remoteKeysExpireAt: number; remoteKeysFetchedAt: number;
  createdAt: number; updatedAt: number; approvedAt: number | null; revokedAt: number | null;
  lastTestAt: number | null; lastTestResult: unknown; lastError: string | null; lastErrorAt: number | null;
  lastSuccessAt: number | null; certificate: unknown;
}

function rowToConnection(r: Record<string, any>): Connection {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    id: r.id, name: r.name, role: r.role, state: r.state,
    remoteInstallation: r.remote_installation, remoteAppType: r.remote_app_type, remoteDisplayName: r.remote_display_name,
    remoteVersion: r.remote_version, remoteConnectionId: r.remote_connection_id, remoteBase: r.remote_base,
    discoveryUrl: r.discovery_url, remoteEndpoints: parseJson(r.remote_endpoints, {}), negotiated: parseJson(r.negotiated, {}),
    inboundScopes: parseJson(r.inbound_scopes, []), outboundScopes: parseJson(r.outbound_scopes, []),
    requestedScopes: parseJson(r.requested_scopes, []), peerRequestedScopes: parseJson(r.peer_requested_scopes, []),
    proposedTenants: parseJson(r.proposed_tenants, []),
    requestId: r.request_id, requestJti: r.request_jti, requestJws: r.request_jws, sas: r.sas, resultJws: r.result_jws,
    tokensNotBefore: Number(r.tokens_not_before), remoteKeysExpireAt: Number(r.remote_keys_expire_at),
    remoteKeysFetchedAt: Number(r.remote_keys_fetched_at), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
    approvedAt: num(r.approved_at), revokedAt: num(r.revoked_at), lastTestAt: num(r.last_test_at),
    lastTestResult: parseJson(r.last_test_result, null), lastError: r.last_error, lastErrorAt: num(r.last_error_at),
    lastSuccessAt: num(r.last_success_at), certificate: parseJson(r.certificate, null),
  };
}

/** Columns that hold JSON, written with JSON.stringify by updateConnection. */
const JSON_COLUMNS = new Set(['remote_endpoints', 'negotiated', 'inbound_scopes', 'outbound_scopes', 'requested_scopes',
  'peer_requested_scopes', 'proposed_tenants', 'last_test_result', 'certificate']);
const COLUMN_RE = /^[a-z_]+$/;

export interface HostOptions {
  pool: Pool;
  publicUrl: string;
  secrets: ConnectSecrets;
  appVersion: string;
  displayName?: string;
  /** host.json allowed_peers: the application types this installation may pair with. */
  allowedPeers: string[];
  /** Addresses or CIDR blocks peers may call from (config.allowedSources); empty or absent: any. */
  allowedSources?: string[];
  /** Extensions this installation implements and advertises (a subset of host.json candidate_extensions). */
  extensions?: Extensions;
  /** Inbound event types accepted under events:publish (from implemented profile handlers). */
  inboundEvents?: string[];
  transport?: GuardedTransportOptions;
  clock?: () => number;
  /** The pinned application catalog (integration profiles and their data schemas), from kit.ts profileCatalog(). */
  profiles?: ProfileCatalog;
}

export type ResourceHandler = (ctx: { host: ConnectHost; conn: Connection; scopes: string[]; tenant: string; method: string }) =>
  Promise<{ status: number; body: unknown; headers?: Record<string, string> }>;
export type EventHandler = (ctx: { host: ConnectHost; q: Query; conn: Connection; envelope: Record<string, any> }) => Promise<string>;

export class ConnectHost {
  pool: Pool;
  base: string;
  secrets: ConnectSecrets;
  appVersion: string;
  displayName: string;
  allowedPeers: string[];
  allowedSources: BlockList | null;
  extensions: Extensions;
  inboundEvents: string[];
  profiles: ProfileCatalog | null;
  transportOptions: GuardedTransportOptions;
  clock: () => number;
  installationId = '';
  limits: AsyncRateLimiter;
  destinations: MariaDestinationStore;
  resources = new Map<string, ResourceHandler>();
  eventHandlers = new Map<string, EventHandler>();
  /** Short-lived access tokens we obtained from peers, per connection (never persisted). */
  tokenCache = new Map<string, { token: string; kid: string; exp: number; scope: string }>();

  constructor(o: HostOptions) {
    this.pool = o.pool;
    this.base = o.publicUrl.replace(/\/+$/, '');
    this.secrets = o.secrets;
    this.appVersion = o.appVersion;
    this.displayName = o.displayName ?? 'St0r';
    this.allowedPeers = [...o.allowedPeers];
    this.allowedSources = sourceList(o.allowedSources ?? []);
    this.extensions = { ...(o.extensions ?? {}) };
    this.inboundEvents = [...(o.inboundEvents ?? [])];
    this.profiles = o.profiles ?? null;
    this.transportOptions = o.transport ?? {};
    this.clock = o.clock ?? seconds;
    this.limits = new AsyncRateLimiter(new MariaRateLimitStore(o.pool), undefined, () => this.clock());
    this.destinations = new MariaDestinationStore(o.pool);
  }

  now(): number { return Math.floor(this.clock()); }
  url(path: string): string { return this.base + path; }
  q(): Query { return queryOn(this.pool); }

  /** Creates this installation's identity on first use (one row; a concurrent start keeps the first id). */
  async init(): Promise<this> {
    await this.pool.query('INSERT IGNORE INTO connect_installation (id, installation_id, created_at) VALUES (1, ?, ?)', [randomUUID(), this.now()]);
    const [rows] = await this.pool.query('SELECT installation_id FROM connect_installation WHERE id = 1');
    this.installationId = String((rows as any[])[0].installation_id);
    return this;
  }

  app() {
    return { type: 'st0r', version: this.appVersion, display_name: this.displayName, installation_id: this.installationId };
  }

  endpoints(): Record<string, string> {
    return {
      pairing: this.url(`${API}/pairing/requests`), pairing_status: this.url(`${API}/pairing/requests/{request_id}/status`),
      token: this.url(`${API}/token`), jwks: this.url(`${API}/connections/{connection_id}/jwks`),
      health: this.url(`${API}/health`), capabilities: this.url(`${API}/capabilities`),
      events: this.url(`${API}/events`), test: this.url(`${API}/test`), api_base: this.url(API),
    };
  }

  /** What a peer may do at this installation. No high-risk or admin scope exists, so no second approval is needed. */
  catalog(): Catalog {
    const scopes = [
      { name: 'connection:read', description: 'See this connection: granted permissions and customers', risk: 'read' },
      { name: 'events:publish', description: 'Deliver events for granted customers', risk: 'write', events: [...this.inboundEvents].sort() },
    ];
    if (this.extensions['customer-directory']) {
      scopes.push({ name: 'customers:discover', description: 'Read the customer names this installation offers on this connection', risk: 'read' });
    }
    return new Catalog(scopes);
  }

  document(): Record<string, unknown> {
    const ext: Record<string, number> = {};
    for (const [name, versions] of Object.entries(this.extensions)) ext[name] = Math.max(...versions);
    return {
      protocol: PROTOCOL, versions: [...SUPPORTED_VERSIONS], app: this.app(), endpoints: this.endpoints(),
      capabilities: this.catalog().asList(), events: ['connect.test', 'connect.connection.revoked', ...this.inboundEvents],
      tenant_model: { name: 'customer', description: 'A company whose backup clients St0r manages' },
      security: { token_auth: ['private_key_jwt'], token_type: 'DPoP', alg: ['EdDSA'], access_token_max_lifetime: 300, webhook_signature: 'ed25519' },
      ...(Object.keys(ext).length ? { extensions: ext } : {}),
    };
  }

  health(): Record<string, unknown> {
    return { status: 'ok', protocol: PROTOCOL_ID, installation_id: this.installationId, time: this.now() };
  }

  async killSwitch(): Promise<boolean> {
    const [rows] = await this.pool.query('SELECT kill_switch FROM connect_installation WHERE id = 1');
    return Number((rows as any[])[0]?.kill_switch ?? 0) === 1;
  }

  async getConnection(id: string, q: Query = this.q(), lock = false): Promise<Connection | null> {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return null;
    const [row] = await q(`SELECT * FROM connect_connection WHERE id = ?${lock ? ' FOR UPDATE' : ''}`, [id]);
    return row ? rowToConnection(row) : null;
  }

  async requireConnection(id: string, q: Query = this.q(), lock = false): Promise<Connection> {
    const c = await this.getConnection(id, q, lock);
    if (!c) throw new ConnectError('not_found', 'connection not found', 404);
    return c;
  }

  async listConnections(): Promise<Connection[]> {
    const [rows] = await this.pool.query('SELECT * FROM connect_connection ORDER BY created_at DESC');
    return (rows as any[]).map(rowToConnection);
  }

  async updateConnection(q: Query, id: string, fields: Record<string, unknown>): Promise<void> {
    const cols = Object.keys(fields);
    if (!cols.every((c) => COLUMN_RE.test(c))) throw new Error('invalid column');
    const values = cols.map((c) => (JSON_COLUMNS.has(c) && fields[c] !== null ? JSON.stringify(fields[c]) : fields[c]));
    await q(`UPDATE connect_connection SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...values, this.now(), id]);
  }

  async remoteKeys(q: Query, connectionId: string): Promise<Map<string, KeyObject>> {
    const { publicKeyFromJwk } = await import('../vendor/agit8or-connect/typescript/src/index.ts');
    const rows = await q('SELECT kid, jwk FROM connect_remote_key WHERE connection_id = ?', [connectionId]);
    return new Map(rows.map((r) => [String(r.kid), publicKeyFromJwk(JSON.parse(r.jwk))]));
  }

  async audit(record: Record<string, unknown>): Promise<void> {
    await auditOn(this.pool, { installation: this.installationId, ...record });
  }

  async recordFailure(id: string, err: unknown): Promise<void> {
    const code = err instanceof ConnectError ? err.code : 'internal_error';
    await this.updateConnection(this.q(), id, { last_error: code.slice(0, 255), last_error_at: this.now() });
  }
}

/** The human part of a ConnectError (its message carries "code: text"). */
export function errorText(e: unknown): string {
  if (e instanceof ConnectError) return e.message.startsWith(`${e.code}: `) ? e.message.slice(e.code.length + 2) : e.message;
  return 'internal error';
}

export function requireReauth(reauthAt: number | null, now: number): void {
  if (!reauthAt || now - reauthAt > REAUTH_MAX_AGE) {
    throw new ConnectError('reauthentication_required', 'confirm your password (and 2FA code) before approving a connection', 403);
  }
}

function sourceList(entries: string[]): BlockList | null {
  if (!entries.length) return null;
  const list = new BlockList();
  for (const e of entries) {
    const p = parseProxyEntry(e);
    if (!p) throw new Error(`not an address or CIDR block: ${e}`);
    list.addSubnet(p.address, p.prefix, p.family);
  }
  return list;
}

/** Whether a peer may call from this address (always, without an allowlist). */
export function sourceAllowed(host: ConnectHost, source: string): boolean {
  if (!host.allowedSources) return true;
  const a = normalizeAddress(source);
  const v = isIP(a);
  return v !== 0 && host.allowedSources.check(a, v === 4 ? 'ipv4' : 'ipv6');
}
