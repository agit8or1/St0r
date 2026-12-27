// Keep demo SQL on stdin, never in shell source or the process argument list.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

export function demoDatabase(name, env, run = execFileSync) {
  if (!/^st0r_demo(?:_[a-z0-9_]{1,54})?$/.test(name) || name === env.DB_NAME?.trim().toLowerCase()) {
    throw new Error('Use a separate st0r_demo or st0r_demo_<suffix> database');
  }
  if (!env.DB_USER || !/^[a-zA-Z0-9_.-]{1,80}$/.test(env.DB_USER) ||
      !env.DB_PASSWORD || /[\r\n]/.test(env.DB_PASSWORD) || env.DB_PASSWORD.includes('\0')) {
    throw new Error('Invalid demo database credentials');
  }
  const user = env.DB_USER;
  const password = env.DB_PASSWORD.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  function query(input) {
    const dir = mkdtempSync(join(tmpdir(), 'st0r-demo-client-'));
    const file = join(dir, 'client.cnf');
    try {
      writeFileSync(file, `[client]\nuser="${user}"\npassword="${password}"\n`, { flag: 'wx', mode: 0o600 });
      run('mysql', [`--defaults-file=${file}`, name], { input, stdio: ['pipe', 'ignore', 'ignore'] });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
  function initialize(databaseDir) {
    const schema = readFileSync(join(databaseDir, 'init', '01_schema.sql'));
    const directory = join(databaseDir, 'migrations');
    const migrations = readdirSync(directory).filter((f) => f.endsWith('.sql')).sort();
    if (!migrations.length) throw new Error('No demo migrations found');
    // In a database-level GRANT, an unescaped underscore matches any single character.
    const grant = name.replaceAll('_', '\\_');
    const input = `DROP DATABASE IF EXISTS ${name}; CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
      GRANT ALL PRIVILEGES ON \`${grant}\`.* TO '${user}'@'localhost'; FLUSH PRIVILEGES;`;
    run('sudo', ['-n', 'mysql'], { input, stdio: ['pipe', 'ignore', 'ignore'] });
    query(schema);
    for (const file of migrations) query(readFileSync(join(directory, file)));
  }
  return { initialize, query };
}

// The capture instructions source demo.env with a POSIX shell. Quote even paths and passwords.
export function environmentLine(line) {
  if (!line) return '';
  const equal = line.indexOf('=');
  const key = line.slice(0, equal);
  if (equal < 1 || !/^[A-Z_][A-Z0-9_]*$/.test(key)) throw new Error('Invalid demo environment key');
  return `${key}='${line.slice(equal + 1).replaceAll("'", "'\\''")}'`;
}
