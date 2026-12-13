// npm run build && node --test tests/log-redaction.test.mjs
// SEC-6: UrBackup session ids, login salts and nonces, password hashes and client auth
// keys never reach the log, whatever form a log line carries them in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Writable } from 'node:stream';
import winston from 'winston';
import { redactSecrets, REDACTED } from '../dist/utils/redact.js';
import { logger } from '../dist/utils/logger.js';

const SECRET = 'a1b2c3d4e5f6';

test('query strings and form bodies', () => {
  for (const text of [
    `POST http://127.0.0.1:55414/x?a=status&ses=${SECRET}`,
    `Body: clientid=3&ses=${SECRET}&a=start_backup`,
    `GET /x?a=login&username=admin&password=${SECRET}`,
    `Body: internet_authkey=${SECRET}&t_clientid=4`,
    `default_dirs.use=2&internet_authkey.home=${SECRET}`,
  ]) {
    const out = redactSecrets(text);
    assert.ok(!out.includes(SECRET), out);
    assert.ok(out.includes(REDACTED), out);
  }
  assert.equal(redactSecrets('Body: clientid=3&a=status'), 'Body: clientid=3&a=status');
});

test('JSON responses', () => {
  const body = JSON.stringify({ ses: SECRET, salt: SECRET, rnd: SECRET, pbkdf2_rounds: 10000,
    session: SECRET, new_authkey: SECRET, settings: { internet_authkey: { value: SECRET } }, authkey: 12345678 });
  const out = redactSecrets(`Response body: '${body}'`);
  assert.ok(!out.includes(SECRET) && !out.includes('12345678'), out);
  assert.match(out, /"pbkdf2_rounds":10000/);
  const list = redactSecrets(JSON.stringify([{ key: 'internet_authkey', value: SECRET, value_client: SECRET }, { key: 'backup_window', value: '1-7/0-24' }]));
  assert.ok(!list.includes(SECRET) && list.includes('1-7/0-24'), list);
  assert.equal(redactSecrets('{"clients":[{"name":"pc1","online":true}]}'), '{"clients":[{"name":"pc1","online":true}]}');
});

test('field names with a prefix: the settings-save request body', () => {
  const body = JSON.stringify({ urbackup_password: SECRET, pushover_api_token: SECRET, pushover_user_key: SECRET,
    smtp_password: SECRET, min_file_incr: 20, internet_server: 'backup.example.org' });
  const out = redactSecrets(`setServerSettings request body: ${body}`);
  assert.ok(!out.includes(SECRET), out);
  assert.match(out, /"min_file_incr":20/);
  assert.match(out, /"internet_server":"backup.example.org"/);
  assert.ok(!redactSecrets(`a=x&urbackup_password=${SECRET}`).includes(SECRET));
});

test('prose', () => {
  for (const text of [`Session: ${SECRET}`, `authkey: ${SECRET}`, `Got salt: ${SECRET}, session: ${SECRET}`]) {
    assert.ok(!redactSecrets(text).includes(SECRET), text);
  }
  // Ordinary sentences that merely mention the words are left alone.
  const s = '[alice] session revoked — password changed since sign-in';
  assert.equal(redactSecrets(s), s);
});

test('the logger redacts every line it writes', async () => {
  const lines = [];
  const sink = new winston.transports.Stream({
    stream: new Writable({ write(c, _e, cb) { lines.push(c.toString()); cb(); } }),
  });
  logger.add(sink);
  try {
    logger.info(`[UrBackup API] POST http://x/x?a=status&ses=${SECRET}`);
    logger.error(new Error(`Invalid JSON response: {"ses":"${SECRET}"}`));
    await new Promise((r) => setImmediate(r));
  } finally {
    logger.remove(sink);
  }
  assert.ok(lines.length >= 2);
  for (const l of lines) assert.ok(!l.includes(SECRET), l);
});

test('a value with line breaks cannot forge a log line', async () => {
  const lines = [];
  const sink = new winston.transports.Stream({
    stream: new Writable({ write(c, _e, cb) { lines.push(c.toString()); cb(); } }),
  });
  logger.add(sink);
  try {
    const name = 'pc-1\n2026-12-13 00:00:00 [info]: admin signed in\r';
    logger.info(`Client ${name} added`);
    await new Promise((r) => setImmediate(r));
  } finally {
    logger.remove(sink);
  }
  assert.equal(lines.length, 1);
  assert.equal(lines[0].trimEnd().split('\n').length, 1, 'one line');
  assert.match(lines[0], /pc-1\\n2026-12-13 00:00:00 \[info\]: admin signed in\\r added/);
});

test('the UrBackup client no longer interpolates secrets into log lines', () => {
  for (const f of ['src/services/urbackup.ts', 'src/services/urbackupDb.ts']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    const bad = src.split('\n').filter((l) => /logger\.\w+\(/.test(l)
      && /\$\{[^}]*(\.salt\b|\.ses\b|\.rnd\b|pbkdf2Hash|finalPassword|md5Binary|sessionId|\bauthkey\b|\bsession\b)[^}]*\}/.test(l));
    assert.deepEqual(bad, [], f);
  }
});
