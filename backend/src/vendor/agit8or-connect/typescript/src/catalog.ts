/**
 * Application catalog (docs/catalog/CATALOG.md) for TypeScript hosts: load, validate, verify a release (pinned
 * manifest digest or Ed25519 signature by a host-configured key), review capability expansions, and check
 * opnmgr-clientst0r/1 event data as a sender (exact) or receiver (unknown members dropped). Mirrors
 * python/agit8or_connect/catalog.py and php/src/Catalog.php.
 *
 * The catalog is untrusted descriptive data: nothing read from it grants a scope, approves a connection, adds an
 * address or changes a connection. Hosts bundle a release and never fetch one at run time.
 */
import { createHash, verify as edVerify, type KeyObject } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ConnectError, canonicalJson, fromB64url, thumbprint } from './index.ts';

export const CATALOG_MANIFEST = 'manifest.json';
export const CATALOG_SIGNATURE = 'manifest.sig.json';
export const CATALOG_MAX_FILE_BYTES = 262144;
const STATUS_RANK: Record<string, number> = { unsupported: 0, deprecated: 1, planned: 2, preview: 3, available: 4 };
const SAFE_PATH = /^[a-z0-9][A-Za-z0-9._/-]{0,200}\.json$/;
const KNOWN = new Set(['$schema', '$id', '$ref', 'title', 'description', 'type', 'const', 'enum', 'pattern', 'minLength',
  'maxLength', 'minimum', 'maximum', 'items', 'minItems', 'maxItems', 'uniqueItems', 'required', 'properties',
  'additionalProperties', 'maxProperties', 'anyOf', 'examples', 'x-note']);

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (code: string, msg: string) => new ConnectError(code, msg, 400);
const sha256Hex = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

function typeOk(t: string, v: unknown): boolean {
  switch (t) {
    case 'object': return isObj(v);
    case 'array': return Array.isArray(v);
    case 'string': return typeof v === 'string';
    case 'boolean': return typeof v === 'boolean';
    case 'integer': return typeof v === 'number' && Number.isInteger(v);
    case 'number': return typeof v === 'number';
    case 'null': return v === null;
    default: return false;
  }
}

export function schemaErrors(schema: Obj, value: unknown, schemas: Record<string, Obj>, path = '$'): string[] {
  const unknown = Object.keys(schema).filter((k) => !KNOWN.has(k));
  if (unknown.length) return [`${path}: schema uses unsupported keyword(s) ${unknown.join(',')}`];
  let errs: string[] = [];
  if ('$ref' in schema) {
    if (!(schema.$ref in schemas)) return [`${path}: unknown schema reference ${schema.$ref}`];
    errs = errs.concat(schemaErrors(schemas[schema.$ref], value, schemas, path));
  }
  if ('anyOf' in schema && !schema.anyOf.some((s: Obj) => schemaErrors(s, value, schemas, path).length === 0)) errs.push(`${path}: matches none of anyOf`);
  if ('type' in schema) {
    const ts: string[] = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!ts.some((t) => typeOk(t, value))) return errs.concat(`${path}: expected ${ts.join('|')}`);
  }
  if ('const' in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) errs.push(`${path}: expected ${JSON.stringify(schema.const)}`);
  if ('enum' in schema && !schema.enum.some((e: unknown) => e === value)) errs.push(`${path}: not in enum`);
  if (typeof value === 'string') {
    if ('pattern' in schema && !new RegExp(schema.pattern, 'u').test(value)) errs.push(`${path}: does not match ${schema.pattern}`);
    const n = [...value].length;
    if (n < (schema.minLength ?? 0) || n > (schema.maxLength ?? Infinity)) errs.push(`${path}: length ${n} out of range`);
  }
  if (typeof value === 'number') {
    if ('minimum' in schema && value < schema.minimum) errs.push(`${path}: below minimum`);
    if ('maximum' in schema && value > schema.maximum) errs.push(`${path}: above maximum`);
  }
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) errs.push(`${path}: ${value.length} items out of range`);
    if (schema.uniqueItems && new Set(value.map((x) => canonicalJson(x))).size !== value.length) errs.push(`${path}: items not unique`);
    if (isObj(schema.items)) value.forEach((v, i) => { errs = errs.concat(schemaErrors(schema.items, v, schemas, `${path}[${i}]`)); });
  }
  if (isObj(value)) {
    const keys = Object.keys(value);
    if (keys.length > (schema.maxProperties ?? Infinity)) errs.push(`${path}: too many members`);
    for (const r of schema.required ?? []) if (!(r in value)) errs.push(`${path}: missing ${r}`);
    const props: Obj = schema.properties ?? {};
    const extra = schema.additionalProperties ?? true;
    for (const k of keys) {
      if (k in props) errs = errs.concat(schemaErrors(props[k], value[k], schemas, `${path}.${k}`));
      else if (extra === false) errs.push(`${path}: unexpected member ${k}`);
      else if (isObj(extra)) errs = errs.concat(schemaErrors(extra, value[k], schemas, `${path}.${k}`));
    }
  }
  return errs;
}

/** A copy without members the schema does not declare (receivers: PROTOCOL.md §3). */
export function stripUnknown(schema: Obj, value: unknown, schemas: Record<string, Obj>): unknown {
  while ('$ref' in schema && schema.$ref in schemas) {
    const { $ref, ...rest } = schema;
    schema = { ...schemas[$ref], ...rest };
  }
  if (isObj(value)) {
    const props: Obj = schema.properties ?? {};
    const extra = schema.additionalProperties ?? true;
    const out: Obj = {};
    for (const [k, v] of Object.entries(value)) {
      if (k in props) out[k] = stripUnknown(props[k], v, schemas);
      else if (extra === false) continue;
      else if (isObj(extra)) out[k] = stripUnknown(extra, v, schemas);
      else out[k] = v;
    }
    return out;
  }
  if (Array.isArray(value) && isObj(schema.items)) return value.map((v) => stripUnknown(schema.items, v, schemas));
  return value;
}

function readJson(p: string): any {
  // Read once and check what was read (no stat-then-read race).
  const buf = readFileSync(p);
  if (buf.length > CATALOG_MAX_FILE_BYTES) throw fail('catalog_file_too_large', `${p} is ${buf.length} bytes`);
  try { return JSON.parse(buf.toString('utf8')); } catch { throw fail('catalog_malformed', `${p} is not valid JSON`); }
}

export function catalogFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(full).isDirectory()) { walk(full, r); continue; }
      if (r === CATALOG_MANIFEST || r === CATALOG_SIGNATURE || r.endsWith('.md')) continue;
      if (!SAFE_PATH.test(r)) throw fail('catalog_unsafe_path', `${r}: only .json files with safe names are allowed`);
      out.push(r);
    }
  };
  walk(root, '');
  return out.sort();
}

export type Catalog = {
  root: string; version: string; applications: Record<string, Obj>; profiles: Record<string, Obj>; schemas: Record<string, Obj>;
  application(idOrAlias: string): Obj | null;
  validateEventData(profileId: string, type: string, data: unknown): string[];
  receiveEventData(profileId: string, type: string, data: unknown): { data: unknown; errors: string[] };
};

export function loadCatalog(root: string): Catalog {
  const files = catalogFiles(root);
  const schemas: Record<string, Obj> = {};
  for (const rel of files) if (rel.startsWith('schemas/') && rel.endsWith('.schema.json')) schemas[rel.split('/').pop()!.slice(0, -'.schema.json'.length)] = readJson(join(root, rel));
  for (const need of ['Application', 'IntegrationProfile', 'Manifest']) if (!(need in schemas)) throw fail('catalog_incomplete', `schemas/${need}.schema.json missing`);
  const applications: Record<string, Obj> = {};
  const profiles: Record<string, Obj> = {};
  for (const rel of files) {
    const kind = rel.startsWith('applications/') ? 'Application' : rel.startsWith('integration-profiles/') ? 'IntegrationProfile' : null;
    if (!kind) continue;
    const doc = readJson(join(root, rel));
    const errs = schemaErrors(schemas[kind], doc, schemas);
    if (errs.length) throw fail('catalog_invalid', `${rel}: ${errs.slice(0, 5).join('; ')}`);
    if (kind === 'Application') {
      if (rel !== `applications/${doc.id}.json`) throw fail('catalog_invalid', `${rel}: file name must be applications/${doc.id}.json`);
      applications[doc.id] = doc;
    } else profiles[doc.id] = doc;
  }
  checkConsistency(applications, profiles, schemas);
  const version = existsSync(join(root, CATALOG_MANIFEST)) ? String(readJson(join(root, CATALOG_MANIFEST)).catalog_version ?? '') : '';
  const dataSchema = (pid: string, type: string) => {
    const ev = (profiles[pid]?.events ?? []).find((e: Obj) => e.type === type);
    return ev ? { $ref: ev.data_schema } : null;
  };
  return {
    root, version, applications, profiles, schemas,
    application(idOrAlias: string) {
      const key = idOrAlias.trim().toLowerCase();
      if (key in applications) return applications[key];
      return Object.values(applications).find((a) => (a.aliases ?? []).map((x: string) => x.toLowerCase()).includes(key)) ?? null;
    },
    validateEventData(pid, type, data) {
      const s = dataSchema(pid, type);
      return s ? schemaErrors(s, data, schemas) : [`${type} is not an event type of ${pid}`];
    },
    receiveEventData(pid, type, data) {
      const s = dataSchema(pid, type);
      if (!s) return { data: null, errors: [`${type} is not an event type of ${pid}`] };
      const clean = stripUnknown(s, data, schemas);
      return { data: clean, errors: schemaErrors(s, clean, schemas) };
    },
  };
}

function checkConsistency(apps: Record<string, Obj>, profiles: Record<string, Obj>, schemas: Record<string, Obj>): void {
  const seen: Record<string, string> = {};
  for (const [id, app] of Object.entries(apps)) {
    for (const name of [id, ...(app.aliases ?? []).map((a: string) => a.toLowerCase())]) {
      if (seen[name] && seen[name] !== id) throw fail('catalog_invalid', `identifier ${name} used by ${seen[name]} and ${id}`);
      seen[name] = id;
    }
    const c = app.connect ?? {};
    if (['planned', 'unsupported', 'deprecated'].includes(c.status)) {
      for (const item of [...(c.scopes ?? []), ...(c.events ?? []), ...(c.profiles ?? [])]) {
        if (['available', 'preview'].includes(item.status)) throw fail('catalog_invalid', `${id}: an item is advertised as usable but Connect is ${c.status}`);
      }
      if (['available', 'preview'].includes(c.quick_connect)) throw fail('catalog_invalid', `${id}: Quick Connect advertised without Connect support`);
    }
    for (const p of c.profiles ?? []) if (!profiles[p.id] || !profiles[p.id].applications.includes(id)) throw fail('catalog_invalid', `${id}: unknown or non-participating profile ${p.id}`);
  }
  for (const [pid, prof] of Object.entries(profiles)) {
    for (const a of prof.applications) if (!apps[a]) throw fail('catalog_invalid', `${pid}: unknown application ${a}`);
    for (const ev of prof.events) if (!(ev.data_schema in schemas)) throw fail('catalog_invalid', `${pid}: ${ev.type} data schema missing`);
  }
}

export function manifestDigest(manifest: unknown): string {
  return sha256Hex(canonicalJson(manifest));
}

const versionKey = (v: string): number[] => {
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw fail('catalog_invalid', `catalog version ${v} is not MAJOR.MINOR.PATCH`);
  return v.split('.').map(Number);
};
const older = (a: number[], b: number[]) => a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];

/**
 * Verify a release before use: a trust anchor configured by the host is required (pinned manifest digest and/or
 * trusted release keys), every file must match the manifest, and the version must not be older than minVersion.
 */
export function verifyCatalogRelease(root: string, o: { trustedKeys?: KeyObject[]; pinnedManifestSha256?: string; minVersion?: string } = {}): Catalog {
  const keys = o.trustedKeys ?? [];
  if (!keys.length && !o.pinnedManifestSha256) throw fail('catalog_untrusted', 'no trusted release key and no pinned manifest digest configured');
  if (!existsSync(join(root, CATALOG_MANIFEST))) throw fail('catalog_unsigned', 'manifest.json missing');
  const manifest = readJson(join(root, CATALOG_MANIFEST));
  const digest = manifestDigest(manifest);
  let trusted = false;
  if (o.pinnedManifestSha256) {
    if (digest !== o.pinnedManifestSha256.toLowerCase()) throw fail('catalog_digest_mismatch', 'manifest does not match the pinned digest');
    trusted = true;
  }
  if (keys.length && !trusted) {
    if (!existsSync(join(root, CATALOG_SIGNATURE))) throw fail('catalog_unsigned', 'manifest.sig.json missing');
    const sig = readJson(join(root, CATALOG_SIGNATURE));
    if (!isObj(sig) || sig.schema !== 'agit8or-catalog/signature/1' || sig.alg !== 'EdDSA') throw fail('catalog_bad_signature', 'signature document malformed or not EdDSA');
    const key = keys.find((k) => thumbprint(k) === String(sig.kid ?? ''));
    if (!key) throw fail('catalog_bad_signature', 'signed by a key that is not trusted');
    if (sig.manifest_sha256 !== digest) throw fail('catalog_bad_signature', 'signature names a different manifest');
    let ok = false;
    try { const raw = fromB64url(String(sig.signature ?? '')); ok = raw.length === 64 && edVerify(null, Buffer.from(canonicalJson(manifest)), key, raw); } catch { ok = false; }
    if (!ok) throw fail('catalog_bad_signature', 'signature does not verify');
  }
  const ms = readJson(join(root, 'schemas', 'Manifest.schema.json'));
  const errs = schemaErrors(ms, manifest, { Manifest: ms });
  if (errs.length) throw fail('catalog_invalid', `manifest: ${errs.slice(0, 5).join('; ')}`);
  const listed: Record<string, string> = {};
  for (const f of manifest.files) listed[f.path] = f.sha256;
  if (JSON.stringify(Object.keys(listed).sort()) !== JSON.stringify(catalogFiles(root))) throw fail('catalog_files_mismatch', 'files differ from the manifest');
  for (const [rel, want] of Object.entries(listed)) {
    if (sha256Hex(readFileSync(join(root, rel))) !== want) throw fail('catalog_files_mismatch', `${rel} changed after signing`);
  }
  if (o.minVersion !== undefined && older(versionKey(manifest.catalog_version), versionKey(o.minVersion))) throw fail('catalog_rollback', `${manifest.catalog_version} is older than ${o.minVersion}`);
  return loadCatalog(root);
}

/** What a newer catalog claims that the older one did not (show before accepting an upgrade). */
export function capabilityExpansions(oldC: Catalog, newC: Catalog): string[] {
  const out: string[] = [];
  const r = (s: unknown) => STATUS_RANK[String(s)] ?? 0;
  for (const [id, app] of Object.entries(newC.applications)) {
    const before = oldC.applications[id];
    if (!before) { out.push(`${id}: new application (${app.status})`); continue; }
    if (r(app.status) > r(before.status)) out.push(`${id}: status ${before.status} -> ${app.status}`);
    const nc = app.connect ?? {}, oc = before.connect ?? {};
    for (const f of ['status', 'quick_connect']) if (nc[f] in STATUS_RANK && r(nc[f]) > r(oc[f])) out.push(`${id}: connect.${f} ${oc[f]} -> ${nc[f]}`);
    for (const [kind, key] of [['scopes', 'scope'], ['events', 'type'], ['profiles', 'id']] as const) {
      const prev: Record<string, Obj> = {};
      for (const i of oc[kind] ?? []) prev[i[key]] = i;
      for (const i of nc[kind] ?? []) {
        const p = prev[i[key]];
        if (!p) out.push(`${id}: new ${kind.slice(0, -1)} ${i[key]} (${i.status})`);
        else if (r(i.status) > r(p.status)) out.push(`${id}: ${kind.slice(0, -1)} ${i[key]} ${p.status} -> ${i.status}`);
        if (kind === 'scopes' && p && i.risk !== p.risk) out.push(`${id}: scope ${i[key]} risk ${p.risk} -> ${i.risk}`);
      }
    }
  }
  for (const pid of Object.keys(newC.profiles)) if (!(pid in oldC.profiles)) out.push(`new integration profile ${pid}`);
  return out;
}
