// Agit8or Connect configuration (roadmap INTG-5). Off unless AGIT8OR_CONNECT_ENABLED=true, and even then nothing
// connects until an administrator approves a connection. Connect needs St0r's public HTTPS address
// (ST0R_PUBLIC_URL): peers reach its discovery document and protected routes there.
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
  return { requested, enabled: requested && problems.length === 0, publicUrl, kit, problems };
}
