/** UrBackup's newest server release, and how it compares with an installed package version. */
const LATEST = 'https://api.github.com/repos/uroni/urbackup_backend/releases/latest';

/** The version, or null when it cannot be read (no internet access, a rate limit, an unexpected answer). */
export async function latestUrBackupRelease(): Promise<string | null> {
  try {
    const resp = await fetch(LATEST, { headers: { 'User-Agent': 'st0r', Accept: 'application/vnd.github.v3+json' }, signal: AbortSignal.timeout(10_000) });
    if (!resp.ok) return null;
    const { tag_name } = await resp.json() as { tag_name?: unknown };
    return /^v?(\d+(?:\.\d+){1,3})$/.exec(String(tag_name))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** The upstream part of a package version: 2.5.39.0 in 2.5.39.0-1ubuntu1~noble. */
const upstream = (version: string): number[] => (/^\d+(?:\.\d+)*/.exec(version)?.[0] ?? '').split('.').map(Number);

export function isNewer(latest: string, installed: string): boolean {
  const a = upstream(latest);
  const b = upstream(installed);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}
