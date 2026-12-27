import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { demoDatabase, environmentLine } from './demo/database.mjs';

const env = { DB_NAME: 'live', DB_USER: 'demo_user', DB_PASSWORD: `fixture ' " # $HOME \\ spaces` };

test('only a separate demo schema and safe account name can be used', () => {
  const never = () => assert.fail('unexpected database command');
  for (const name of ['live', 'st0r_demo;', '--other', 'st0r_demo_ ']) {
    assert.throws(() => demoDatabase(name, env, never), /separate/);
  }
  assert.throws(() => demoDatabase('st0r_demo', { ...env, DB_NAME: 'ST0R_DEMO' }, never), /separate/);
  assert.throws(() => demoDatabase('st0r_demo', { ...env, DB_USER: "name'" }, never), /credentials/);
  assert.throws(() => demoDatabase('st0r_demo', { ...env, DB_PASSWORD: 'line\nbreak' }, never), /credentials/);
});

test('schema and migrations use stdin in order and credentials stay private', (t) => {
  const dir = mkdtempSync(join(tmpdir(), "demo ' $HOME "));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  mkdirSync(join(dir, 'init'));
  mkdirSync(join(dir, 'migrations'));
  writeFileSync(join(dir, 'init', '01_schema.sql'), 'schema');
  writeFileSync(join(dir, 'migrations', '02.sql'), 'second');
  writeFileSync(join(dir, 'migrations', '01.sql'), 'first');
  const files = [];
  const inputs = [];
  const db = demoDatabase('st0r_demo_test', env, (cmd, args, options) => {
    assert.ok(!options.shell);
    assert.equal(options.stdio[0], 'pipe');
    assert.ok(!args.join(' ').includes(env.DB_PASSWORD));
    if (cmd === 'sudo') {
      assert.deepEqual(args, ['-n', 'mysql']);
      assert.ok(options.input.includes('GRANT ALL PRIVILEGES ON `st0r\\_demo\\_test`.*'));
      return;
    }
    assert.equal(cmd, 'mysql');
    assert.equal(args[1], 'st0r_demo_test');
    assert.match(args[0], /^--defaults-file=/);
    const file = args[0].slice('--defaults-file='.length);
    files.push(file);
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      assert.equal(fstatSync(fd).mode & 0o777, 0o600);
      const line = readFileSync(fd, 'utf8').split('\n')[2];
      assert.equal(line.slice(10, -1).replaceAll('\\"', '"').replaceAll('\\\\', '\\'), env.DB_PASSWORD);
    } finally {
      closeSync(fd);
    }
    inputs.push(String(options.input));
  });
  db.initialize(dir);
  db.query('seed');
  assert.deepEqual(inputs, ['schema', 'first', 'second', 'seed']);
  for (const file of files) assert.ok(!existsSync(file));
});

test('a failed client does not leave the credential file behind', () => {
  let file;
  const db = demoDatabase('st0r_demo', env, (_, args) => {
    file = args[0].slice('--defaults-file='.length);
    assert.ok(existsSync(file));
    throw new Error('client failed');
  });
  assert.throws(() => db.query('seed'), /client failed/);
  assert.ok(!existsSync(file));
});

test('sourcing the demo environment round trips literal values', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-env-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, 'demo.env');
  writeFileSync(file, environmentLine('DB_PASSWORD=' + env.DB_PASSWORD), { mode: 0o600 });
  const value = execFileSync('sh', ['-c', '. "$1"; printf "%s" "$DB_PASSWORD"', 'fixture', file], { encoding: 'utf8' });
  assert.equal(value, env.DB_PASSWORD);
});
