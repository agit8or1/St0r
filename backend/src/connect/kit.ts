// The Agit8or Connect host kit St0r ships (roadmap INTG-5). It is the upstream kit generated for St0r, unchanged,
// in src/vendor/agit8or-connect:
//
//   git clone https://github.com/agit8or1/agit8or-connect && git -C agit8or-connect checkout <KIT_SOURCE_COMMIT>
//   python3 tools/host_kit.py --app st0r --output <new directory>
//
// HOST_SYNC.md asks the host to keep the source commit and catalog digest under version control and to use the
// reviewed catalog digest as a separate trust anchor at startup: the constants below are that anchor, and
// verifyKit() checks the vendored files against them. A changed file, a missing file or another catalog refuses to
// enable Connect. The checksums detect local edits; they cannot make an unknown download trustworthy.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyCatalogRelease, type Catalog } from '../vendor/agit8or-connect/typescript/src/catalog.ts';

export const KIT_SOURCE_COMMIT = '34da9982e3990275e0b738a4558086252b5474b1';
export const KIT_SDK_VERSION = '1.3.0-rc.1';
export const CATALOG_VERSION = '0.4.0';
export const CATALOG_SHA256 = 'c7f8ad36c7ebc59426510bfde6363726652437d0fd813211220a951fdbaa1332';

/**
 * The kit directory. The compiled backend runs from dist/, but the kit's data files (catalog, host.json, checksums)
 * are only in src/, which every install keeps (the updater builds from source).
 */
export function kitRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [resolve(here, '../vendor/agit8or-connect'), resolve(here, '../../src/vendor/agit8or-connect')]) {
    if (existsSync(join(candidate, 'SHA256SUMS.json'))) return candidate;
  }
  throw new Error('Agit8or Connect kit not found (expected backend/src/vendor/agit8or-connect)');
}

export interface HostKit {
  app: string;
  role: string;
  hub: string;
  allowed_peers: string[];
  candidate_extensions: Record<string, number[]>;
  candidate_routes: Record<string, { direction: 'in' | 'out'; profile: string; type: string }[]>;
  catalog_sha256: string;
  directory: { enabled: boolean; scope: string; shared_ids: string[] };
  enabled: boolean;
}

function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out.push(relative(root, path).split(sep).join('/'));
    }
  };
  walk(root);
  return out;
}

/**
 * Checks every vendored file against the kit's SHA256SUMS.json (no file changed, missing or added), the catalog
 * against the pinned digest, and host.json against what St0r is: a spoke whose only peer is ClientSt0r.
 * Returns the parsed host.json. Throws on any mismatch.
 */
export function verifyKit(root = kitRoot()): HostKit {
  const sums = JSON.parse(readFileSync(join(root, 'SHA256SUMS.json'), 'utf8')) as Record<string, string>;
  const expected = Object.keys(sums).sort();
  const actual = listFiles(root).filter((f) => f !== 'SHA256SUMS.json');
  const missing = expected.filter((f) => !actual.includes(f));
  const extra = actual.filter((f) => !(f in sums));
  if (missing.length || extra.length) {
    throw new Error(`Agit8or Connect kit does not match its checksums (missing: ${missing.join(', ') || 'none'}; unexpected: ${extra.join(', ') || 'none'})`);
  }
  const changed = expected.filter((f) => createHash('sha256').update(readFileSync(join(root, f))).digest('hex') !== sums[f]);
  if (changed.length) throw new Error(`Agit8or Connect kit files changed: ${changed.join(', ')}`);

  verifyCatalogRelease(join(root, 'catalog'), { pinnedManifestSha256: CATALOG_SHA256 });

  const host = JSON.parse(readFileSync(join(root, 'host.json'), 'utf8')) as HostKit;
  if (host.app !== 'st0r' || host.role !== 'spoke' || host.hub !== 'clientst0r'
    || JSON.stringify(host.allowed_peers) !== '["clientst0r"]' || host.catalog_sha256 !== CATALOG_SHA256) {
    throw new Error('Agit8or Connect host.json is not the St0r spoke kit for the pinned catalog');
  }
  return host;
}

/** The pinned catalog with its integration profiles and data schemas (checked against CATALOG_SHA256). */
export function profileCatalog(root = kitRoot()): Catalog {
  return verifyCatalogRelease(join(root, 'catalog'), { pinnedManifestSha256: CATALOG_SHA256 });
}
