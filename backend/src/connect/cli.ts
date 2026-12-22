// Agit8or Connect kill switch from the server's shell, for when the web interface is unavailable or not trusted:
//   node dist/connect/cli.js kill-switch status|on|off
// Run as the service user (it reads the backend's .env for the database). Engaging suspends every
// active connection at once; releasing resumes nothing (each connection is resumed in the web interface). Both are
// written to the Connect audit log with the actor "cli".
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'mysql2/promise';
import { setKillSwitch } from './lifecycle.js';
import type { ConnectHost } from './host.js';

export async function runCli(args: string[], pool: Pool, out: (s: string) => void = console.log): Promise<number> {
  const [cmd, arg] = args;
  if (cmd !== 'kill-switch' || !['status', 'on', 'off'].includes(arg)) {
    out('usage: node dist/connect/cli.js kill-switch status|on|off');
    return 2;
  }
  const [rows] = await pool.query('SELECT kill_switch FROM connect_installation WHERE id = 1');
  const current = (rows as { kill_switch: number }[])[0];
  if (!current) { out('Agit8or Connect has never been started on this installation: there is nothing to switch.'); return 1; }
  if (arg !== 'status') {
    // setKillSwitch needs only the pool, the clock and the outbound token cache of a host.
    const host = { pool, now: () => Math.floor(Date.now() / 1000), tokenCache: new Map() } as unknown as ConnectHost;
    await setKillSwitch(host, arg === 'on', 'cli');
  }
  const [after] = await pool.query("SELECT kill_switch, (SELECT COUNT(*) FROM connect_connection WHERE state = 'active') AS active FROM connect_installation WHERE id = 1");
  const r = (after as { kill_switch: number; active: number }[])[0];
  out(`kill switch: ${Number(r.kill_switch) === 1 ? 'ENGAGED' : 'released'}; active connections: ${Number(r.active)}`);
  return 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (invokedDirectly) {
  // backend/.env, found from this file (dist/connect/cli.js), not from the working directory.
  const { config } = await import('dotenv');
  config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env') });
  const { pool } = await import('../config/database.js');
  const code = await runCli(process.argv.slice(2), pool).catch((e) => { console.error(e instanceof Error ? e.message : e); return 1; });
  await pool.end();
  process.exit(code);
}
