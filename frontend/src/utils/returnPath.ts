/** Where to go after signing in: a page of St0r itself (St0r Desktop opens backups by address), or the dashboard. */
export function returnPath(search: string): string {
  const next = new URLSearchParams(search).get('next') ?? '';
  return /^\/(?![/\\])/.test(next) && !next.startsWith('/login') ? next : '/';
}

/** The sign-in page's address, remembering the page that needed it. */
export function loginPath(page: string): string {
  return page === '/' || page.startsWith('/login') ? '/login' : `/login?next=${encodeURIComponent(page)}`;
}
