/**
 * Production transport security (SEC-11).
 *
 * St0r's backend speaks plain HTTP and is meant to sit behind a TLS terminator:
 * the nginx site install.sh writes (mode "https", the default) or a reverse
 * proxy you run yourself (mode "proxy"). This module decides, from the
 * environment, which of those the installation is, which peers may reach the
 * backend, whose forwarded headers are believed, and whether plain HTTP is
 * acceptable at all. It never falls back to plain HTTP by itself:
 *
 *   ST0R_TRANSPORT=https            nginx on this host terminates TLS (default)
 *   ST0R_TRANSPORT=proxy            a TLS-terminating reverse proxy; needs
 *   ST0R_TRUSTED_PROXIES=10.0.0.5,192.0.2.0/28   (addresses or CIDRs)
 *   ST0R_DEV_HTTP=true              local development over plain HTTP; refused
 *                                   with NODE_ENV=production, loopback only
 *   ST0R_ALLOW_INSECURE_HTTP=legacy set by the updater on installations that
 *                                   were already plain HTTP before 3.2.152, so
 *                                   they keep working until migrated; warned
 *                                   about on every start and in the UI
 *   BIND_HOST                       backend listen address (default 127.0.0.1)
 *   ST0R_PUBLIC_URL                 https://name the installation is reached at
 */
import { BlockList, isIP } from 'net';
import type { Request, Response, NextFunction } from 'express';

export type TransportMode = 'https' | 'proxy' | 'development';

export interface TransportIssue {
  level: 'critical' | 'warning' | 'info';
  code: string;
  message: string;
  remediation?: string;
}

export interface TransportConfig {
  mode: TransportMode;
  /** Plain HTTP accepted: explicit development mode or the legacy upgrade allowance. */
  insecureHttpAllowed: boolean;
  legacyHttp: boolean;
  trustedProxies: string[];
  bindHost: string;
  publicUrl: string | null;
  /** Configuration that must stop the server from starting. */
  errors: TransportIssue[];
  warnings: TransportIssue[];
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const MIGRATE_HINT = 'See docs/installation.md#migrating-an-http-installation-to-https';

/** Strip the IPv4-mapped prefix Node reports for IPv4 peers on a dual-stack socket. */
export function normalizeAddress(addr: string | undefined | null): string {
  if (!addr) return '';
  const a = addr.trim().replace(/^\[|\]$/g, '');
  return /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(a) ? a.slice(7) : a;
}

export function isLoopback(addr: string | undefined | null): boolean {
  const a = normalizeAddress(addr);
  return a === '::1' || /^127\./.test(a);
}

/** An IP address or CIDR block, or null when the entry is not one. */
export function parseProxyEntry(entry: string): { address: string; prefix: number; family: 'ipv4' | 'ipv6' } | null {
  const [addr, prefixText, ...rest] = entry.trim().split('/');
  if (rest.length) return null;
  const v = isIP(addr);
  if (!v) return null;
  const max = v === 4 ? 32 : 128;
  let prefix = max;
  if (prefixText !== undefined) {
    if (!/^\d{1,3}$/.test(prefixText)) return null;
    prefix = Number(prefixText);
    if (prefix > max) return null;
  }
  return { address: addr, prefix, family: v === 4 ? 'ipv4' : 'ipv6' };
}

function splitList(value: string | undefined): string[] {
  return (value || '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

export function transportConfig(env: NodeJS.ProcessEnv = process.env): TransportConfig {
  const errors: TransportIssue[] = [];
  const warnings: TransportIssue[] = [];
  const production = env.NODE_ENV === 'production';
  const devHttp = (env.ST0R_DEV_HTTP || '').toLowerCase() === 'true';
  const legacyHttp = (env.ST0R_ALLOW_INSECURE_HTTP || '').toLowerCase() === 'legacy';
  const requested = (env.ST0R_TRANSPORT || 'https').trim().toLowerCase();

  let mode: TransportMode = 'https';
  if (devHttp) {
    if (production) {
      errors.push({
        level: 'critical', code: 'DEV_HTTP_IN_PRODUCTION',
        message: 'ST0R_DEV_HTTP=true cannot be used with NODE_ENV=production.',
        remediation: 'Remove ST0R_DEV_HTTP from the production .env; production is served over HTTPS (install.sh sets it up).',
      });
    } else {
      mode = 'development';
    }
  } else if (requested === 'proxy') {
    mode = 'proxy';
  } else if (requested !== 'https') {
    errors.push({
      level: 'critical', code: 'UNKNOWN_TRANSPORT',
      message: `ST0R_TRANSPORT=${requested} is not a transport mode.`,
      remediation: 'Use ST0R_TRANSPORT=https (nginx on this host terminates TLS) or ST0R_TRANSPORT=proxy (a TLS-terminating reverse proxy, with ST0R_TRUSTED_PROXIES).',
    });
  }

  const trustedProxies: string[] = [];
  for (const entry of splitList(env.ST0R_TRUSTED_PROXIES)) {
    if (parseProxyEntry(entry)) trustedProxies.push(entry);
    else errors.push({
      level: 'critical', code: 'INVALID_TRUSTED_PROXY',
      message: `ST0R_TRUSTED_PROXIES entry "${entry}" is not an IP address or CIDR block.`,
      remediation: 'List the reverse proxy addresses, for example ST0R_TRUSTED_PROXIES=10.0.0.5,192.0.2.0/28.',
    });
  }
  if (mode === 'proxy' && trustedProxies.length === 0 && !errors.some((e) => e.code === 'INVALID_TRUSTED_PROXY')) {
    errors.push({
      level: 'critical', code: 'PROXY_WITHOUT_TRUSTED_PROXIES',
      message: 'ST0R_TRANSPORT=proxy needs ST0R_TRUSTED_PROXIES: without it no forwarded header can be believed and every request would count as plain HTTP.',
      remediation: 'Set ST0R_TRUSTED_PROXIES to the reverse proxy address(es), or re-run: sudo ./install.sh --behind-proxy --trusted-proxy <proxy address>',
    });
  }
  if (mode === 'development' && trustedProxies.length) {
    warnings.push({ level: 'info', code: 'DEV_IGNORES_PROXIES', message: 'ST0R_TRUSTED_PROXIES is ignored in development mode.' });
  }

  // Bind address. Legacy installations keep their old listen-on-every-interface
  // behaviour (some put a proxy straight in front of the backend port) until migrated.
  const bindHost = (env.BIND_HOST || '').trim() || (legacyHttp && mode === 'https' ? '::' : '127.0.0.1');
  const bindLoopback = LOOPBACK_HOSTS.has(bindHost) || isLoopback(bindHost);
  if (!bindLoopback) {
    if (mode === 'development') {
      errors.push({
        level: 'critical', code: 'DEV_HTTP_EXPOSED',
        message: `Development mode serves plain HTTP and must listen on loopback only, not ${bindHost}.`,
        remediation: 'Unset BIND_HOST (it defaults to 127.0.0.1) or set BIND_HOST=127.0.0.1.',
      });
    } else if (!trustedProxies.length && !legacyHttp) {
      errors.push({
        level: 'critical', code: 'BACKEND_EXPOSED',
        message: `BIND_HOST=${bindHost} exposes the plain-HTTP backend, but no ST0R_TRUSTED_PROXIES are configured to limit who may connect.`,
        remediation: 'Unset BIND_HOST so the backend listens on 127.0.0.1 behind nginx, or set ST0R_TRANSPORT=proxy and ST0R_TRUSTED_PROXIES to the proxy address(es).',
      });
    }
  }

  let publicUrl: string | null = null;
  const rawUrl = (env.ST0R_PUBLIC_URL || '').trim();
  if (rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'https:' && mode !== 'development') {
        errors.push({
          level: 'critical', code: 'PUBLIC_URL_NOT_HTTPS',
          message: `ST0R_PUBLIC_URL=${rawUrl} is not an https:// address.`,
          remediation: 'St0r is reached over HTTPS in production; set ST0R_PUBLIC_URL=https://<name>.',
        });
      }
      publicUrl = u.origin;
    } catch {
      errors.push({ level: 'critical', code: 'PUBLIC_URL_INVALID', message: `ST0R_PUBLIC_URL=${rawUrl} is not a URL.` });
    }
  } else if (env.URBACKUP_SERVER_FQDN && /^[a-zA-Z0-9.-]+$/.test(env.URBACKUP_SERVER_FQDN)) {
    publicUrl = `https://${env.URBACKUP_SERVER_FQDN}`;
  }

  if (production && env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    errors.push({
      level: 'critical', code: 'TLS_VERIFICATION_DISABLED',
      message: 'NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate verification for every outbound connection.',
      remediation: 'Remove it. To trust an internal certificate authority, set NODE_EXTRA_CA_CERTS=/etc/ssl/st0r/ca.pem (install.sh --ca does this).',
    });
  }

  const insecureHttpAllowed = mode === 'development' || legacyHttp;
  if (legacyHttp) {
    warnings.push({
      level: 'critical', code: 'LEGACY_PLAIN_HTTP',
      message: 'This installation still accepts plain HTTP (ST0R_ALLOW_INSECURE_HTTP=legacy, kept from an older version). Passwords and backup data can cross the network unencrypted.',
      remediation: `Migrate to HTTPS: sudo ./install.sh --self-signed (or --domain, --cert/--key, or --behind-proxy --trusted-proxy). ${MIGRATE_HINT}`,
    });
  }
  if (mode === 'development') {
    warnings.push({ level: 'warning', code: 'DEVELOPMENT_HTTP', message: 'Development mode: plain HTTP on loopback only. Never use this for a real installation.' });
  }
  if ((env.COOKIE_SECURE || '').trim().toLowerCase() === 'false' && !insecureHttpAllowed) {
    warnings.push({
      level: 'warning', code: 'COOKIE_SECURE_IGNORED',
      message: 'COOKIE_SECURE=false is ignored: production session cookies always carry the Secure flag.',
      remediation: 'Remove COOKIE_SECURE=false from .env.',
    });
  }
  if (mode === 'proxy' && !publicUrl) {
    warnings.push({
      level: 'warning', code: 'PUBLIC_URL_MISSING',
      message: 'ST0R_PUBLIC_URL is not set, so the reverse proxy certificate cannot be checked and agent install commands have no address.',
      remediation: 'Set ST0R_PUBLIC_URL=https://<the name users open>.',
    });
  }

  return { mode, insecureHttpAllowed, legacyHttp, trustedProxies, bindHost, publicUrl, errors, warnings };
}

/** Express `trust proxy`: nginx on loopback, plus the configured reverse proxies. */
export function trustProxyValue(cfg: TransportConfig): string[] {
  return cfg.mode === 'development' ? ['loopback'] : ['loopback', ...cfg.trustedProxies];
}

export function trustedPeerList(cfg: TransportConfig): BlockList {
  const list = new BlockList();
  list.addSubnet('127.0.0.0', 8, 'ipv4');
  list.addAddress('::1', 'ipv6');
  if (cfg.mode !== 'development') {
    for (const entry of cfg.trustedProxies) {
      const p = parseProxyEntry(entry)!;
      list.addSubnet(p.address, p.prefix, p.family);
    }
  }
  return list;
}

export function isTrustedPeer(list: BlockList, addr: string | undefined | null): boolean {
  const a = normalizeAddress(addr);
  const v = isIP(a);
  if (!v) return false;
  return list.check(a, v === 4 ? 'ipv4' : 'ipv6');
}

/** Whether this request arrived over HTTPS or may be served over plain HTTP. */
export function httpsRequired(cfg: TransportConfig): boolean {
  return !cfg.insecureHttpAllowed;
}

/**
 * Refuse direct connections from anyone but loopback (nginx) and the trusted
 * proxies, and refuse plain-HTTP requests unless plain HTTP is explicitly
 * allowed. /health stays reachable over loopback for the updater's checks.
 */
export function transportGuard(cfg: TransportConfig) {
  const peers = trustedPeerList(cfg);
  return (req: Request, res: Response, next: NextFunction): void => {
    const peer = req.socket?.remoteAddress;
    if (!cfg.legacyHttp && !isTrustedPeer(peers, peer)) {
      res.status(403).type('text/plain').send(
        'Direct access to the St0r backend is not allowed. Open St0r through its HTTPS address.\n');
      return;
    }
    if (req.path === '/health' || req.secure || cfg.insecureHttpAllowed) { next(); return; }
    const body = {
      error: 'St0r requires HTTPS. This request arrived over plain HTTP.',
      code: 'HTTPS_REQUIRED',
      remediation: cfg.mode === 'proxy'
        ? 'The reverse proxy must terminate TLS and send X-Forwarded-Proto: https, and its address must be in ST0R_TRUSTED_PROXIES.'
        : `Open St0r at https://. If the nginx site has no HTTPS server block, run: sudo ./install.sh --self-signed. ${MIGRATE_HINT}`,
    };
    if (req.path.startsWith('/api/')) { res.status(403).json(body); return; }
    res.status(403).type('text/plain').send(`${body.error}\n${body.remediation}\n`);
  };
}

/**
 * One-time upgrade step for installations from before SEC-11, whose .env says
 * nothing about transport. Recorded in .env (and logged) instead of guessed on
 * every start:
 *   - nginx on this host answers TLS on 443 → ST0R_TRANSPORT=https
 *   - otherwise the installation was plain HTTP → it keeps working, explicitly
 *     marked ST0R_ALLOW_INSECURE_HTTP=legacy, and warns until migrated.
 * New installations always write ST0R_TRANSPORT, so this never applies to them.
 */
export async function migrateLegacyTransportEnv(
  env: NodeJS.ProcessEnv,
  envFile: string,
  probeHttps: () => Promise<boolean>,
  fs: { readFileSync: (p: string, e: 'utf-8') => string; appendFileSync: (p: string, d: string) => void },
): Promise<'none' | 'https' | 'legacy'> {
  if (env.NODE_ENV !== 'production') return 'none';
  if (env.ST0R_TRANSPORT !== undefined || env.ST0R_DEV_HTTP !== undefined || env.ST0R_ALLOW_INSECURE_HTTP !== undefined) return 'none';
  const https = await probeHttps();
  const lines = https
    ? ['', '# Added by St0r 3.2.152 (SEC-11): nginx on this host serves HTTPS.', 'ST0R_TRANSPORT=https']
    : ['', '# Added by St0r 3.2.152 (SEC-11): this installation served plain HTTP before the upgrade.',
      '# It keeps working, with a warning, until it is moved to HTTPS:',
      '#   docs/installation.md#migrating-an-http-installation-to-https',
      'ST0R_TRANSPORT=https', 'ST0R_ALLOW_INSECURE_HTTP=legacy'];
  env.ST0R_TRANSPORT = 'https';
  if (!https) env.ST0R_ALLOW_INSECURE_HTTP = 'legacy';
  try {
    const current = fs.readFileSync(envFile, 'utf-8');
    fs.appendFileSync(envFile, `${current.endsWith('\n') || current === '' ? '' : '\n'}${lines.join('\n')}\n`);
  } catch { /* not writable: applies to this run, and is retried on the next start */ }
  return https ? 'https' : 'legacy';
}

/** True if something completes a TLS handshake on host:port. */
export function probeTls(host = '127.0.0.1', port = 443, timeoutMs = 3000): Promise<boolean> {
  return import('tls').then(({ connect }) => new Promise<boolean>((resolve) => {
    const socket = connect({ host, port, rejectUnauthorized: false });
    const done = (ok: boolean) => { clearTimeout(timer); socket.destroy(); resolve(ok); };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once('secureConnect', () => done(true));
    socket.once('error', () => done(false));
  }));
}
