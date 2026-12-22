// Creates St0r's Connect installation at startup when Connect is enabled (config.ts). A failure (missing
// migration, no APP_SECRET_KEY) leaves Connect off with the reason in the status API, without stopping St0r.
import type { Pool } from 'mysql2/promise';
import { logger } from '../utils/logger.js';
import type { ConnectConfig } from './config.js';
import { ConnectHost } from './host.js';
import { connectSecrets } from './keys.js';
import type { ConnectRuntime } from './routes.js';
import { enableFeatures, startScheduler } from './scheduler.js';

export interface RuntimeOptions { pool: Pool; appVersion: string; env: NodeJS.ProcessEnv }

/** Extensions St0r implements, intersected with the kit's candidates: nothing is advertised before it works. */
export const IMPLEMENTED_EXTENSIONS: Record<string, number[]> = { 'customer-directory': [1] };

export function createRuntime(config: ConnectConfig): ConnectRuntime & { start(o: RuntimeOptions): Promise<void> } {
  let host: ConnectHost | null = null;
  return {
    config,
    host: () => host,
    async start(o: RuntimeOptions) {
      if (!config.enabled || !config.publicUrl || !config.kit) return;
      try {
        const candidates = config.kit.candidate_extensions;
        const extensions = Object.fromEntries(Object.entries(IMPLEMENTED_EXTENSIONS)
          .map(([name, versions]) => [name, versions.filter((v) => (candidates[name] ?? []).includes(v))])
          .filter(([, versions]) => (versions as number[]).length));
        host = await new ConnectHost({
          pool: o.pool, publicUrl: config.publicUrl, secrets: connectSecrets(o.env.APP_SECRET_KEY), appVersion: o.appVersion,
          allowedPeers: config.kit.allowed_peers, extensions,
        }).init();
        enableFeatures(host);
        startScheduler(host);
        logger.info(`[Connect] Installation ${host.installationId} ready; no connection is active until an administrator approves one`);
      } catch (err) {
        config.enabled = false;
        config.problems.push(err instanceof Error ? err.message : String(err));
        logger.error(`[Connect] Not enabled: ${config.problems.at(-1)}`);
      }
    },
  };
}
