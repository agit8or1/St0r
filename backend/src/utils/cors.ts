/**
 * Which cross-origin callers may use the St0r API from a browser (SEC-8).
 *
 * Locked by default: only St0r's own FQDN over HTTPS, the local development servers, and any
 * origins listed in CORS_ALLOWED_ORIGINS (comma-separated, exact matches). CORS_LOCK=false
 * turns the lock off. Same-origin requests (St0r's own pages) need no CORS headers and are
 * never affected; requests without an Origin header (curl, the agent) neither.
 */
export function corsOriginAllowed(origin: string | undefined, env: NodeJS.ProcessEnv): boolean {
  if (!origin) return true;
  if (env.CORS_LOCK === 'false') return true;
  const allowed = new Set(['http://localhost:5173', 'http://localhost:3000']);
  const fqdn = env.URBACKUP_SERVER_FQDN?.trim();
  if (fqdn) allowed.add(`https://${fqdn}`);
  for (const o of (env.CORS_ALLOWED_ORIGINS ?? '').split(',')) {
    const t = o.trim().replace(/\/+$/, '');
    if (t) allowed.add(t);
  }
  return allowed.has(origin);
}
