// A throwaway MariaDB for tests: its own datadir, port and socket under `dir`,
// with St0r's schema and every migration applied. Callers skip their tests when
// `mariadbMissing` is set; with ST0R_REQUIRE_MARIADB=1 (CI) importing this
// throws instead, so those tests can never silently stop running (TST-3).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { freePort } from './throwaway-sshd.mjs';

const repo = join(import.meta.dirname, '..', '..', '..');

export const mariadbMissing = !existsSync('/usr/sbin/mariadbd') || !existsSync('/usr/bin/mariadb-install-db') || !existsSync('/usr/bin/mariadb') ? 'MariaDB server not installed' : false;
if (mariadbMissing && process.env.ST0R_REQUIRE_MARIADB === '1') throw new Error('ST0R_REQUIRE_MARIADB=1 but MariaDB is not installed');

/**
 * Start MariaDB in `dir` with database urbackup_gui (schema + migrations).
 * Returns { port, env (DB_* variables for config/database.js), sql(stmt) -> tab-separated text, stop() }.
 */
export async function startMariaDb(dir) {
  // --tmpdir: mariadbd deletes every #sql* file in its tmpdir when it starts, so with the default /tmp a test
  // starting its server would delete the temp tables of another test's mariadb-install-db mid-bootstrap.
  execFileSync('mariadb-install-db', ['--no-defaults', `--datadir=${join(dir, 'data')}`, `--tmpdir=${dir}`, '--auth-root-authentication-method=normal', '--skip-test-db'], { stdio: 'pipe' });
  const port = await freePort();
  const d = spawn('mariadbd', ['--no-defaults', `--datadir=${join(dir, 'data')}`, `--tmpdir=${dir}`, `--socket=${join(dir, 'sock')}`, '--bind-address=127.0.0.1',
    `--port=${port}`, '--skip-grant-tables', `--pid-file=${join(dir, 'pid')}`, '--skip-log-bin'], { stdio: 'ignore' });
  const cli = (args, opts = {}) => execFileSync('mariadb', ['--no-defaults', '-h127.0.0.1', `-P${port}`, '-utest', '-ptest', ...args], { encoding: 'utf-8', ...opts });
  for (let i = 0; i < 150; i++) {
    try { cli(['-e', 'SELECT 1'], { stdio: 'ignore' }); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  cli(['-e', 'CREATE DATABASE urbackup_gui']);
  const sqlFile = (file) => cli(['urbackup_gui'], { input: readFileSync(file) });
  sqlFile(join(repo, 'database/init/01_schema.sql'));
  for (const f of readdirSync(join(repo, 'database/migrations')).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort()) sqlFile(join(repo, 'database/migrations', f));
  return {
    port,
    env: { DB_HOST: '127.0.0.1', DB_PORT: String(port), DB_USER: 'test', DB_PASSWORD: 'test', DB_NAME: 'urbackup_gui' },
    sql: (stmt) => cli(['-N', '-B', 'urbackup_gui', '-e', stmt]),
    sqlFile,
    // Stop exactly this mariadbd (by its PID) and wait for it to exit.
    stop: async () => {
      if (d.exitCode !== null || d.signalCode !== null) return;
      const gone = new Promise((r) => d.once('exit', r));
      try { process.kill(d.pid, 'SIGTERM'); } catch { return; }
      await gone;
    },
  };
}
