/** Host-side discovery (§4) and request-scoped tenant resolution. */
import { Catalog, ConnectError, PROTOCOL, SUPPORTED_VERSIONS, type Scope, type GuardedTransport } from './index.ts';

const wellKnown = '/.well-known/agit8or-connect';
const required = ['pairing', 'pairing_status', 'token', 'jwks', 'events'];
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const strings = (x: unknown, max: number) => Array.isArray(x)
  ? x.filter((v): v is string => typeof v === 'string').slice(0, max) : [];

function origin(value: string): string {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new ConnectError('invalid_request', 'invalid discovery URL'); }
  if (!/^https:\/\//i.test(value) || /[\s\\#]/.test(value) || url.username || url.password)
    throw new ConnectError('invalid_request', 'expected HTTPS without credentials or fragment');
  return url.origin;
}

export function discoveryUrl(base: string) {
  const root = base.trim().replace(/\/+$/, '');
  origin(root);
  if (root.includes('?')) throw new ConnectError('invalid_request', 'unexpected discovery query');
  return root.endsWith(wellKnown) ? root : root + wellKnown;
}

export function parseDiscoveryDocument(doc: unknown, url: string) {
  if (!object(doc) || doc.protocol !== PROTOCOL) throw new ConnectError('invalid_request', 'invalid discovery');
  const versions = Array.isArray(doc.versions) ? doc.versions.filter(v =>
    typeof v === 'string' || Number.isInteger(v)).map(String) : [];
  const version = SUPPORTED_VERSIONS.filter(v => versions.includes(v)).sort((a,b) => +b - +a)[0];
  if (!version) throw new ConnectError('unsupported_version');
  const app = object(doc.app) ? doc.app : {};
  function identity(key: string) {
    const v = app[key];
    if (typeof v !== 'string' || !v || v.length > 128) throw new ConnectError('invalid_request', 'invalid app identity');
    return v;
  }
  const expected = origin(url);
  const endpoints: Record<string, string> = {};
  for (const name of [...required, 'health', 'capabilities', 'test', 'api_base']) {
    const value = object(doc.endpoints) && doc.endpoints[name];
    if (typeof value !== 'string' || !value) {
      if (required.includes(name)) throw new ConnectError('invalid_request', 'missing endpoint ' + name);
      continue;
    }
    if (origin(value) !== expected) throw new ConnectError('invalid_request', 'cross-origin endpoint');
    endpoints[name] = value;
  }
  const scopes: Scope[] = [];
  for (const item of Array.isArray(doc.capabilities) ? doc.capabilities : []) {
    if (!object(item) || typeof item.scope !== 'string' || typeof item.risk !== 'string') continue;
    const scope = { name: item.scope, risk: item.risk, available: item.available === undefined || item.available === true,
      description: typeof item.description === 'string' ? item.description.slice(0,300) : '', events: strings(item.events,32) };
    try { new Catalog([scope]); } catch { continue; } // unknown risk or malformed scope
    scopes.push(scope);
    if (scopes.length === 200) break;
  }
  return { url, version, endpoints, appType: identity('type'), installationId: identity('installation_id'),
    appVersion: typeof app.version === 'string' ? app.version.slice(0,64) : '',
    displayName: typeof app.display_name === 'string' ? app.display_name.slice(0,200) : '',
    catalog: new Catalog(scopes), events: strings(doc.events,200),
    tenantModel: object(doc.tenant_model) ? doc.tenant_model : {}, raw: doc };
}

export async function discover(transport: Pick<GuardedTransport, 'request'>, base: string) {
  const url = discoveryUrl(base);
  const { status, body } = await transport.request('GET', url, { Accept: 'application/json' });
  if (status !== 200 || body.length > 256 * 1024) throw new ConnectError('invalid_request', 'discovery failed', 502);
  let doc: unknown;
  try { doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); }
  catch { throw new ConnectError('invalid_request', 'invalid discovery JSON', 502); }
  return parseDiscoveryDocument(doc, url);
}

export interface TenantGrant<T> {
  connectionId: string; remoteTenantId: string; localTenant: T; scopes: readonly string[]; active: boolean;
}
export interface TenantResolver<T> {
  resolve(connectionId: string, remoteTenantId: string): TenantGrant<T> | undefined;
}
export function authorizeTenant<T>(resolver: TenantResolver<T>, connectionId: string, remoteTenantId: string,
  scope: string, tokenScopes: readonly string[]): TenantGrant<T> {
  const denied = () => new ConnectError('tenant_not_granted', 'tenant not granted', 403);
  if (!connectionId || typeof remoteTenantId !== 'string' || !/^[A-Za-z0-9._:@-]{1,128}$/.test(remoteTenantId)) throw denied();
  if (!Array.isArray(tokenScopes) || !tokenScopes.includes(scope)) throw new ConnectError('insufficient_scope', '', 403);
  const grant = resolver.resolve(connectionId, remoteTenantId);
  if (grant?.active !== true || grant.connectionId !== connectionId || grant.remoteTenantId !== remoteTenantId ||
      grant.localTenant == null) throw denied();
  if (!Array.isArray(grant.scopes) || !grant.scopes.includes(scope)) throw new ConnectError('insufficient_scope', '', 403);
  return grant;
}
