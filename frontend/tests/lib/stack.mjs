// Throwaway St0r stack for browser tests: a private MariaDB with the installer's schema and every
// migration, the demo mock of UrBackup's API, and the real backend (backend/dist) serving the real
// frontend build (frontend/dist). Nothing here touches an installed St0r, real UrBackup or real storage.
//
//   const stack = await startStack({ work, mustChangePassword: true });
//   stack.base, stack.firstPassword, stack.sql(q, db), stack.backend.log; await stack.stop();
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { existsSync, readdirSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

export const repo = join(import.meta.dirname, '..', '..', '..');

/** What a stack needs that this machine lacks (empty when it can run). */
export function missingStackParts(chrome) {
  return [
    ['/usr/sbin/mariadbd', 'MariaDB server'], ['/usr/bin/mariadb-install-db', 'mariadb-install-db'], ['/usr/bin/mariadb', 'MariaDB client'],
    [join(repo, 'backend/dist/server.js'), 'backend build (npm run build in backend/)'],
    [join(repo, 'frontend/dist/index.html'), 'frontend build (npm run build in frontend/)'],
    [chrome, `Chromium at ${chrome} (npx playwright-core install chromium, or set CHROME_EXE)`],
  ].filter(([p]) => !existsSync(p)).map(([, what]) => what);
}

export const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

export const until = async (what, fn, timeoutMs = 30000) => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try { if (await fn()) return; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
};

export async function startStack({ work, mustChangePassword = true, env = {} }) {
  const procs = [];
  const start = (cmd, args, opts, name) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    p.log = '';
    p.stdout.on('data', (d) => { p.log += d; });
    p.stderr.on('data', (d) => { p.log += d; });
    p.name = name;
    procs.push(p);
    return p;
  };
  const stop = async () => {
    for (const p of procs.reverse()) {
      if (p.exitCode === null) { p.kill('SIGTERM'); await new Promise((r) => { p.once('exit', r); setTimeout(r, 5000); }); }
    }
  };

  // ── MariaDB with the installer's schema ──
  const dbPort = await freePort();
  const data = join(work, 'mariadb');
  mkdirSync(data);
  // --tmpdir: mariadbd deletes every #sql* file in its tmpdir when it starts, so with the default /tmp a test
  // starting its server would delete the temp tables of another test's mariadb-install-db mid-bootstrap.
  execFileSync('mariadb-install-db', ['--no-defaults', `--datadir=${data}`, `--tmpdir=${work}`, '--auth-root-authentication-method=normal', '--skip-test-db'], { stdio: 'pipe' });
  const sock = join(work, 'mariadb.sock');
  start('/usr/sbin/mariadbd', ['--no-defaults', `--datadir=${data}`, `--tmpdir=${work}`, `--socket=${sock}`, `--port=${dbPort}`,
    '--bind-address=127.0.0.1', `--pid-file=${join(work, 'mariadb.pid')}`, '--skip-log-bin'], {}, 'mariadbd');
  const sql = (q, db = '') => execFileSync('mariadb', ['--no-defaults', '-S', sock, '-uroot', ...(db ? [db] : []), '-e', q], { encoding: 'utf-8' });
  try {
    await until('MariaDB', () => existsSync(sock) && sql('SELECT 1'));
    const dbPassword = randomBytes(12).toString('hex');
    sql(`CREATE DATABASE st0r_e2e CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
         CREATE USER 'st0r'@'127.0.0.1' IDENTIFIED BY '${dbPassword}'; GRANT ALL ON st0r_e2e.* TO 'st0r'@'127.0.0.1';`);
    const load = (file) => execFileSync('bash', ['-c', `mariadb --no-defaults -S "${sock}" -uroot st0r_e2e < "${file}"`]);
    load(join(repo, 'database/init/01_schema.sql'));
    for (const m of readdirSync(join(repo, 'database/migrations')).filter((f) => f.endsWith('.sql')).sort()) load(join(repo, 'database/migrations', m));

    // The first administrator, as a fresh install leaves it: a one-time password that must be changed.
    const bcrypt = createRequire(join(repo, 'backend/package.json'))('bcrypt');
    const firstPassword = randomBytes(9).toString('base64url');
    sql(`INSERT INTO app_users (username, email, password_hash, is_admin, must_change_password)
         VALUES ('admin', 'admin@example.com', '${await bcrypt.hash(firstPassword, 10)}', 1, ${mustChangePassword ? 1 : 0})`, 'st0r_e2e');

    // ── UrBackup (the demo mock) and St0r ──
    const mockPort = await freePort();
    start(process.execPath, [join(repo, 'scripts/demo/mock-urbackup-api.mjs'), '--port', String(mockPort)], {}, 'mock UrBackup');
    const port = await freePort();
    const backendCwd = join(work, 'cwd'); // no .env here: nothing from a developer's backend/.env leaks in
    mkdirSync(backendCwd);
    const started = performance.now();
    const backend = start(process.execPath, [join(repo, 'backend/dist/server.js')], {
      cwd: backendCwd,
      env: {
        PATH: process.env.PATH, HOME: work, // Explicit local development mode (SEC-11): plain HTTP on loopback only.
        NODE_ENV: 'development', ST0R_DEV_HTTP: 'true', PORT: String(port),
        DB_HOST: '127.0.0.1', DB_PORT: String(dbPort), DB_USER: 'st0r', DB_PASSWORD: dbPassword, DB_NAME: 'st0r_e2e',
        JWT_SECRET: randomBytes(32).toString('hex'), APP_SECRET_KEY: randomBytes(32).toString('hex'),
        URBACKUP_API_URL: `http://127.0.0.1:${mockPort}/x`, URBACKUP_URL: `http://127.0.0.1:${mockPort}`,
        URBACKUP_USERNAME: 'admin', URBACKUP_PASSWORD: '', URBACKUP_DB_PATH: join(work, 'no-urbackup.db'),
        ST0R_DB_BACKUP_DIR: join(work, 'db-backups'), // never the installed St0r's
        // One browser loads dozens of pages a minute here, far past the 200-a-minute API limit for people.
        STOR_API_RATE_LIMIT: '100000',
        ...env,
      },
    }, 'backend');
    const base = `http://127.0.0.1:${port}`;
    try {
      await until('St0r', async () => (await fetch(`${base}/health`)).ok, 60000);
    } catch (err) {
      throw new Error(`${err.message}\n${backend.log.slice(-3000)}`, { cause: err });
    }
    // From starting the process to /health answering: migrations against an empty database included.
    const startupMs = Math.round(performance.now() - started);
    return { base, firstPassword, sql, backend, stop, startupMs };
  } catch (err) {
    await stop();
    throw err;
  }
}
