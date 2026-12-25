// Agit8or Connect configuration (roadmap INTG-5). Off unless AGIT8OR_CONNECT_ENABLED=true, and even then nothing
// connects until an administrator approves a connection. Connect needs St0r's public HTTPS address
// (ST0R_PUBLIC_URL): peers reach its discovery document and protected routes there.
import { BlockList } from 'node:net';
import { parseProxyEntry } from '../utils/transport.js';
import { verifyKit, type HostKit } from './kit.js';

export interface ConnectConfig {
  /** Requested in the environment. */
  requested: boolean;
  /** Requested, and everything it needs is in place. */
  enabled: boolean;
  publicUrl: string | null;
  kit: HostKit | null;
  /** Why it is not enabled although requested. */
  problems: string[];
  /**
   * AGIT8OR_CONNECT_ALLOWED_SOURCES: addresses or CIDR blocks peers may call St0r's Connect API from (as St0r sees
   * them: behind a reverse proxy, the client address the trusted proxy reports). Empty: deny all.
   */
  allowedSources: string[];
}

// The installation source policy is explicit and cannot admit an entire address family or broad ranges.
// IPv4-mapped IPv6 rules are refused rather than letting a wide IPv6 prefix circumvent the IPv4 minimum.
export function parseConnectSource(entry: string): ReturnType<typeof parseProxyEntry> {
  const p = parseProxyEntry(entry);
  if (!p || p.address.includes('%') || p.prefix < (p.family === 'ipv4' ? 16 : 32)) return null;
  if (p.family === 'ipv6') {
    const mapped = new BlockList();
    mapped.addSubnet('::ffff:0:0', 96, 'ipv6');
    const rule = new BlockList();
    rule.addSubnet(p.address, p.prefix, 'ipv6');
    if (mapped.check(p.address, 'ipv6') || rule.check('::ffff:0:0', 'ipv6')) return null;
  }
  return p;
}

export function connectConfig(env: NodeJS.ProcessEnv, publicUrl: string | null, verify: () => HostKit = () => verifyKit()): ConnectConfig {
  const requested = String(env.AGIT8OR_CONNECT_ENABLED || '').trim().toLowerCase() === 'true';
  const problems: string[] = [];
  let kit: HostKit | null = null;
  if (requested) {
    if (!publicUrl || !publicUrl.startsWith('https://')) problems.push('ST0R_PUBLIC_URL must be St0r\'s public https:// address');
    try {
      kit = verify();
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  const allowedSources = String(env.AGIT8OR_CONNECT_ALLOWED_SOURCES || '').split(',').map((e) => e.trim()).filter(Boolean);
  const bad = allowedSources.filter((e) => !parseConnectSource(e));
  if (requested && !allowedSources.length) problems.push('AGIT8OR_CONNECT_ALLOWED_SOURCES must explicitly allow the approved peer egress addresses');
  if (requested && bad.length) problems.push(`AGIT8OR_CONNECT_ALLOWED_SOURCES has invalid or overly broad address/CIDR entries: ${bad.slice(0, 5).join(', ')}`);
  return { requested, enabled: requested && problems.length === 0, publicUrl, kit, problems, allowedSources: bad.length ? [] : allowedSources };
}
