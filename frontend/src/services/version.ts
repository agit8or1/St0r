export interface VersionInfo {
  version: string;
  releaseDate: string;
  changelog: string[];
}

// Generate or retrieve the installation ID the version endpoint registers.
export const getInstallId = () => {
  let installId = localStorage.getItem('installId');
  if (!installId) {
    installId = `stor-${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;
    localStorage.setItem('installId', installId);
  }
  return installId;
};

let current: Promise<VersionInfo | null> | null = null;

/**
 * The installed version, fetched once per page load and shared: the sidebar (on every page) and the
 * update check used to request it separately, the sidebar again on every navigation.
 * `fresh` asks the server again (the periodic update check does, so an update shows up).
 */
export function fetchCurrentVersion({ fresh = false } = {}): Promise<VersionInfo | null> {
  if (!current || fresh) {
    const request = fetch(`/api/version?installId=${encodeURIComponent(getInstallId())}`)
      .then((r) => (r.ok ? (r.json() as Promise<VersionInfo>) : null))
      .catch(() => null);
    current = request;
    // A failed check is not remembered: the next caller asks again.
    request.then((v) => { if (!v && current === request) current = null; });
  }
  return current;
}
