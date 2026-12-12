// npm run build && node --experimental-test-module-mocks --test tests/pushover-alerts.test.mjs
// ALR-3: alert delivery by Pushover, against a fake Pushover server on 127.0.0.1
// (ST0R_PUSHOVER_API_URL). Checks the request the service sends, that "Enable Pushover
// Alerts" and missing keys send nothing, that HTTP and network failures are reported
// without throwing, and that the token and user key never reach the log.
import { test, mock, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Writable } from 'node:stream';
import winston from 'winston';

const TOKEN = 'azGDORePK8gMaC0QOYAMyEEuzJnyUi';
const USER = 'uQiRzpo4DXghDmr9QzzfQu27cmVRsG';

// ── Fake Pushover API ──
const received = [];
let reply = { status: 200, body: { status: 1, request: 'abc' } };
const server = createServer((req, res) => {
  let data = '';
  req.on('data', (c) => { data += c; });
  req.on('end', () => {
    received.push({ method: req.method, url: req.url, headers: req.headers, form: Object.fromEntries(new URLSearchParams(data)) });
    res.writeHead(reply.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply.body));
  });
});
let baseUrl;
before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

// ── Database and UrBackup stand-ins ──
const rules = new Map();
const alertState = new Map();
async function query(sql, params = []) {
  const s = sql.replace(/\s+/g, ' ').trim();
  if (s === 'SELECT * FROM alert_rules') return [...rules.values()];
  if (s === 'SELECT alert_key FROM alert_state') return [...alertState.keys()].map((alert_key) => ({ alert_key }));
  if (s.startsWith('INSERT IGNORE INTO alert_state')) { alertState.set(params[0], params[1]); return []; }
  if (s.startsWith('DELETE FROM alert_state WHERE alert_key')) { alertState.delete(params[0]); return []; }
  throw new Error(`unexpected SQL: ${s}`);
}
let clients = [];
mock.module('../dist/config/database.js', { namedExports: { query, pool: {} } });
mock.module('../dist/services/urbackup.js', {
  namedExports: {
    UrBackupService: class {
      async getClients() { return clients; }
      async getSettings() { return {}; }
    },
  },
});
mock.module('../dist/services/diskGuard.js', { namedExports: { diskGuard: { getUsage: async () => ({ usedPct: 10 }) } } });

// The real logger (with its redaction), writing into an array instead of the console.
const { logger } = await import('../dist/utils/logger.js');
const lines = [];
for (const t of logger.transports) t.silent = true;
logger.add(new winston.transports.Stream({
  stream: new Writable({ write(c, _e, cb) { lines.push(c.toString()); cb(); } }),
}));
const { redactSecrets } = await import('../dist/utils/redact.js');
const svc = await import('../dist/services/alertRules.js');

const RULE = {
  type: 'backup_failure', name: 'Backup Failure Alert', enabled: true, threshold: null,
  notifyEmail: false, notifyPushover: true, emailTo: '',
};
// Unset (undefined) is a case of its own, so defaults come from a spread, not parameter defaults.
function configure(opts = {}) {
  const { enabled, token, user, url } = { enabled: '1', token: TOKEN, user: USER, url: `${baseUrl}/1/messages.json`, ...opts };
  for (const [k, v] of Object.entries({
    ST0R_PUSHOVER_ENABLED: enabled, ST0R_PUSHOVER_API_TOKEN: token, ST0R_PUSHOVER_USER_KEY: user, ST0R_PUSHOVER_API_URL: url,
  })) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}
const noSecrets = (text) => !text.includes(TOKEN) && !text.includes(USER);

beforeEach(() => {
  received.length = 0;
  lines.length = 0;
  reply = { status: 200, body: { status: 1, request: 'abc' } };
  configure();
});

test('a critical alert is POSTed as a form with token, user, title, message and priority 1', async () => {
  const errors = await svc.notify(RULE, { severity: 'critical', message: 'Backups are failing for client pc1' });
  assert.deepEqual(errors, []);
  assert.equal(received.length, 1);
  const r = received[0];
  assert.equal(r.method, 'POST');
  assert.equal(r.url, '/1/messages.json');
  assert.equal(r.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.deepEqual(r.form, {
    token: TOKEN,
    user: USER,
    title: '[St0r] CRITICAL: Backup Failure Alert',
    message: 'Backups are failing for client pc1',
    priority: '1',
  });
});

test('a warning goes out at normal priority, and special characters survive the form encoding', async () => {
  const message = 'Client Jen & Co = "pc 2" is offline: 50% of 100+ hours';
  assert.deepEqual(await svc.notify({ ...RULE, name: 'Offline & away' }, { severity: 'warning', message }), []);
  assert.equal(received.length, 1);
  assert.equal(received[0].form.priority, '0');
  assert.equal(received[0].form.title, '[St0r] WARNING: Offline & away');
  assert.equal(received[0].form.message, message);
});

test('"Enable Pushover Alerts" turned off sends nothing', async () => {
  for (const enabled of ['0', 'false', '', undefined]) {
    configure({ enabled });
    const errors = await svc.notify(RULE, { severity: 'critical', message: 'x' });
    assert.equal(received.length, 0, `ST0R_PUSHOVER_ENABLED=${enabled}`);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^Pushover: Pushover is turned off/);
  }
  configure({ enabled: 'true' });
  assert.deepEqual(await svc.notify(RULE, { severity: 'critical', message: 'x' }), []);
  assert.equal(received.length, 1, '"true" (as well as "1") turns it on');
});

test('a missing API token or user key sends nothing and says Pushover is not configured', async () => {
  for (const cfg of [{ token: undefined }, { user: undefined }, { token: '' }, { user: '' }]) {
    configure(cfg);
    const errors = await svc.notify(RULE, { severity: 'critical', message: 'x' });
    assert.equal(received.length, 0, JSON.stringify(cfg));
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^Pushover: Pushover is not configured/);
  }
});

test('a rule without the Pushover channel sends nothing', async () => {
  assert.deepEqual(await svc.notify({ ...RULE, notifyPushover: false }, { severity: 'critical', message: 'x' }), []);
  assert.equal(received.length, 0);
});

test('a non-2xx answer is reported as an error, not thrown', async () => {
  for (const status of [400, 429, 500]) {
    received.length = 0;
    reply = { status, body: { status: 0, token: 'invalid', errors: ['application token is invalid'] } };
    const errors = await svc.notify(RULE, { severity: 'critical', message: 'x' });
    assert.equal(received.length, 1);
    assert.deepEqual(errors, [`Pushover: Pushover returned HTTP ${status}`]);
    assert.ok(noSecrets(errors[0]));
  }
});

test('a network error is reported as an error, not thrown', async () => {
  // A port nobody listens on: bind one, then close it.
  const dead = createServer();
  await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const port = dead.address().port;
  await new Promise((r) => dead.close(r));
  configure({ url: `http://127.0.0.1:${port}/1/messages.json` });
  const errors = await svc.notify(RULE, { severity: 'critical', message: 'x' });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^Pushover: /);
  assert.ok(noSecrets(errors[0]));
});

test('the monitor delivers a new alert once, and logs failures without the token or user key', async () => {
  rules.clear();
  alertState.clear();
  rules.set('backup_failure', {
    type: 'backup_failure', name: 'Backup Failure Alert', enabled: 1, threshold: null,
    notify_email: 0, notify_pushover: 1, email_to: '',
  });
  clients = [{ name: 'pc1', file_ok: false, image_ok: false }];

  await svc.alertMonitor.check();
  assert.equal(received.length, 1, 'the new alert was pushed');
  assert.equal(received[0].form.message, 'Backups are failing for client pc1');
  await svc.alertMonitor.check();
  assert.equal(received.length, 1, 'a still-failing client is not pushed again');

  // Pushover rejects the next one; the failure is logged once, without secrets.
  clients = [{ name: 'pc1', file_ok: false, image_ok: false }, { name: 'pc2', file_ok: false, image_ok: false }];
  reply = { status: 400, body: { status: 0, token: 'invalid' } };
  lines.length = 0;
  await svc.alertMonitor.check();
  await new Promise((r) => setImmediate(r));
  assert.equal(received.length, 2);
  const log = lines.join('');
  assert.match(log, /backup_failure:pc2: Pushover: Pushover returned HTTP 400/);
  assert.ok(noSecrets(log), log);
  assert.ok(alertState.has('backup_failure:pc2'), 'recorded even though delivery failed');
});

test('the Pushover token and user key are redacted wherever St0r would log them', async () => {
  const forms = [
    `ST0R_PUSHOVER_API_TOKEN=${TOKEN}`,
    `ST0R_PUSHOVER_USER_KEY=${USER}`,
    JSON.stringify({ pushover_api_token: TOKEN, pushover_user_key: USER, pushover_enabled: true }),
    `pushover_api_token=${TOKEN}&pushover_user_key=${USER}`,
    `token=${TOKEN}&title=x`,
  ];
  for (const f of forms) assert.ok(noSecrets(redactSecrets(f)), f);

  lines.length = 0;
  logger.info(`settings body: ${forms[2]}`);
  logger.warn(`env: ${forms[0]} ${forms[1]}`);
  await new Promise((r) => setImmediate(r));
  assert.equal(lines.length, 2);
  assert.ok(noSecrets(lines.join('')), lines.join(''));
});
