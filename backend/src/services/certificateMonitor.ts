/**
 * Certificate expiry and configuration warnings (SEC-11).
 *
 * Looks at the certificate St0r is actually served with: nginx on this host
 * (127.0.0.1:443 with the public name as SNI) in mode "https", the public URL
 * in mode "proxy". Connecting instead of reading files means it needs no
 * access to private keys and also sees what Certbot or an admin swapped in.
 */
import { connect as tlsConnect, checkServerIdentity, PeerCertificate } from 'tls';
import { X509Certificate, createHash } from 'crypto';
import { isIP } from 'net';
import { logger } from '../utils/logger.js';
import { transportConfig, TransportConfig, TransportIssue } from '../utils/transport.js';

export interface CertificateInfo {
  target: string;
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  daysLeft: number;
  selfSigned: boolean;
  /** Chain verifies against Node's CA store (plus NODE_EXTRA_CA_CERTS / `ca`). */
  trusted: boolean;
  trustError: string | null;
  /** The certificate covers the name St0r is reached at. */
  hostnameMatches: boolean | null;
  fingerprint256: string;
  /** curl --pinnedpubkey value: sha256// + base64 SHA-256 of the SubjectPublicKeyInfo. */
  publicKeyPin: string;
}

export interface InspectOptions {
  host: string;
  port: number;
  /** SNI and the name checked against the certificate. */
  servername?: string;
  /** Extra trusted CA certificates (PEM). Node's defaults apply when omitted. */
  ca?: string | Buffer | Array<string | Buffer>;
  timeoutMs?: number;
}

export function publicKeyPin(der: Buffer): string {
  const spki = new X509Certificate(der).publicKey.export({ type: 'spki', format: 'der' });
  return `sha256//${createHash('sha256').update(spki).digest('base64')}`;
}

function name(n: PeerCertificate['subject'] | undefined): string {
  if (!n) return '';
  return Object.entries(n).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('+') : v}`).join(', ');
}

/**
 * Handshake without rejecting, so even an expired or untrusted certificate can
 * be reported; trust is judged from the handshake's own verification result.
 * Nothing is sent over the connection.
 */
export function inspectCertificate(opts: InspectOptions, now = new Date()): Promise<CertificateInfo> {
  const servername = opts.servername && !isIP(opts.servername) ? opts.servername : undefined;
  return new Promise((resolve, reject) => {
    const socket = tlsConnect({
      host: opts.host, port: opts.port, servername, rejectUnauthorized: false,
      ...(opts.ca ? { ca: opts.ca } : {}),
    });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error(`TLS handshake with ${opts.host}:${opts.port} timed out`)); }, opts.timeoutMs ?? 8000);
    socket.once('error', (e) => { clearTimeout(timer); reject(e); });
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate(false);
      const authError = socket.authorizationError ? String((socket.authorizationError as any).code || socket.authorizationError) : null;
      socket.end();
      if (!cert || !cert.raw) { reject(new Error('The server presented no certificate')); return; }
      const validTo = new Date(cert.valid_to);
      const checkName = opts.servername || null;
      const info: CertificateInfo = {
        target: `${opts.host}:${opts.port}${servername ? ` (${servername})` : ''}`,
        subject: name(cert.subject),
        issuer: name(cert.issuer),
        validFrom: new Date(cert.valid_from).toISOString(),
        validTo: validTo.toISOString(),
        daysLeft: Math.floor((validTo.getTime() - now.getTime()) / 86_400_000),
        selfSigned: authError === 'DEPTH_ZERO_SELF_SIGNED_CERT' || name(cert.subject) === name(cert.issuer),
        trusted: socket.authorized,
        trustError: authError,
        hostnameMatches: checkName ? checkServerIdentity(checkName, cert) === undefined : null,
        fingerprint256: cert.fingerprint256,
        publicKeyPin: publicKeyPin(cert.raw),
      };
      resolve(info);
    });
  });
}

export const EXPIRY_WARNING_DAYS = 30;
export const EXPIRY_CRITICAL_DAYS = 7;

export function assessCertificate(info: CertificateInfo, now = new Date()): TransportIssue[] {
  const issues: TransportIssue[] = [];
  const renew = 'Renew it: Let\'s Encrypt certificates renew with `sudo certbot renew`; for your own certificate run `sudo ./install.sh --cert <file> --key <file> [--ca <file>]`.';
  if (new Date(info.validFrom) > now) {
    issues.push({ level: 'critical', code: 'CERT_NOT_YET_VALID', message: `The certificate on ${info.target} is not valid until ${info.validFrom}.`, remediation: 'Check the system clock, or install a certificate that is already valid.' });
  } else if (info.daysLeft < 0) {
    issues.push({ level: 'critical', code: 'CERT_EXPIRED', message: `The certificate on ${info.target} expired on ${info.validTo}.`, remediation: renew });
  } else if (info.daysLeft <= EXPIRY_CRITICAL_DAYS) {
    issues.push({ level: 'critical', code: 'CERT_EXPIRING', message: `The certificate on ${info.target} expires in ${info.daysLeft} day(s) (${info.validTo}).`, remediation: renew });
  } else if (info.daysLeft <= EXPIRY_WARNING_DAYS) {
    issues.push({ level: 'warning', code: 'CERT_EXPIRING', message: `The certificate on ${info.target} expires in ${info.daysLeft} days (${info.validTo}).`, remediation: renew });
  }
  if (info.hostnameMatches === false) {
    issues.push({ level: 'warning', code: 'CERT_NAME_MISMATCH', message: `The certificate on ${info.target} does not cover the name St0r is reached at.`, remediation: 'Install a certificate whose subjectAltName includes that name, or correct ST0R_PUBLIC_URL.' });
  }
  if (!info.trusted && !['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID'].includes(info.trustError || '')) {
    if (info.selfSigned) {
      issues.push({ level: 'info', code: 'CERT_SELF_SIGNED', message: `${info.target} uses a self-signed certificate (SHA-256 ${info.fingerprint256}). Browsers warn until it is trusted; agent install commands pin its key.`, remediation: 'For a trusted certificate: sudo ./install.sh --domain <name>, or --cert/--key from your internal CA.' });
    } else {
      issues.push({ level: 'warning', code: 'CERT_UNTRUSTED', message: `The certificate on ${info.target} does not verify against this server's trusted CAs (${info.trustError}).`, remediation: 'If it comes from an internal CA, give St0r the CA: sudo ./install.sh --cert <file> --key <file> --ca <ca file> (sets NODE_EXTRA_CA_CERTS), or add the intermediate certificates to the certificate file.' });
    }
  }
  return issues;
}

export interface TransportReport {
  checkedAt: string;
  mode: TransportConfig['mode'];
  publicUrl: string | null;
  httpsRequired: boolean;
  trustedProxies: string[];
  certificate: CertificateInfo | null;
  issues: TransportIssue[];
}

/** Where the served certificate can be looked at, or null if nowhere. */
export function certificateTarget(cfg: TransportConfig, env: NodeJS.ProcessEnv = process.env): InspectOptions | null {
  const publicHost = cfg.publicUrl ? new URL(cfg.publicUrl).hostname : undefined;
  if (cfg.mode === 'development') return null;
  if (cfg.mode === 'proxy') {
    if (!cfg.publicUrl) return null;
    const u = new URL(cfg.publicUrl);
    return { host: u.hostname, port: Number(u.port) || 443, servername: u.hostname };
  }
  if (cfg.legacyHttp) return null;
  return { host: env.ST0R_TLS_CHECK_HOST || '127.0.0.1', port: Number(env.ST0R_TLS_CHECK_PORT) || 443, servername: publicHost };
}

export async function buildTransportReport(env: NodeJS.ProcessEnv = process.env, now = new Date()): Promise<TransportReport> {
  const cfg = transportConfig(env);
  const issues: TransportIssue[] = [...cfg.errors, ...cfg.warnings];
  let certificate: CertificateInfo | null = null;
  const target = certificateTarget(cfg, env);
  if (target) {
    try {
      certificate = await inspectCertificate(target, now);
      issues.push(...assessCertificate(certificate, now));
    } catch (e: any) {
      issues.push({
        level: 'critical', code: 'CERT_UNREACHABLE',
        message: `Could not check the HTTPS certificate on ${target.host}:${target.port}: ${e.message}`,
        remediation: cfg.mode === 'proxy'
          ? 'Check that ST0R_PUBLIC_URL is reachable from this server.'
          : 'nginx must serve the St0r site on port 443. Run: sudo ./install.sh --self-signed (or --domain / --cert) to configure it.',
      });
    }
  }
  return {
    checkedAt: now.toISOString(), mode: cfg.mode, publicUrl: cfg.publicUrl,
    httpsRequired: !cfg.insecureHttpAllowed, trustedProxies: cfg.trustedProxies, certificate, issues,
  };
}

let latest: TransportReport | null = null;
let timer: NodeJS.Timeout | null = null;

export async function refreshTransportReport(): Promise<TransportReport> {
  const report = await buildTransportReport();
  const before = new Set((latest?.issues || []).map((i) => `${i.code}:${i.message}`));
  for (const i of report.issues) {
    if (i.level === 'info' || before.has(`${i.code}:${i.message}`)) continue;
    const line = `[Transport] ${i.message}${i.remediation ? ` — ${i.remediation}` : ''}`;
    if (i.level === 'critical') logger.error(line); else logger.warn(line);
  }
  latest = report;
  return report;
}

export function latestTransportReport(): TransportReport | null { return latest; }

/** Check at start and twice a day after. */
export function startCertificateMonitor(intervalMs = 12 * 60 * 60 * 1000): void {
  if (timer) return;
  const run = () => { refreshTransportReport().catch((e) => logger.warn(`[Transport] certificate check failed: ${e.message}`)); };
  setTimeout(run, 5000).unref();
  timer = setInterval(run, intervalMs);
  timer.unref();
}
