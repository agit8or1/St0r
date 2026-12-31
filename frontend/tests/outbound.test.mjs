// npm run build (backend, frontend) && node tests/outbound.test.mjs
// Skips when MariaDB, a build or Chromium is missing; CI sets ST0R_REQUIRE_E2E=1 so it cannot skip there.
// What a fresh St0r with made-up data tries to reach (docs/security/outbound.md). Every connection of the backend and
// every request of the browser is recorded while an administrator opens the main pages; nothing leaves this machine.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { missingStackParts, startStack } from './lib/stack.mjs';

const { chromium } = await import('playwright-core');
const chrome = process.env.CHROME_EXE || chromium.executablePath();
const missing = missingStackParts(chrome);
if (missing.length && process.env.ST0R_REQUIRE_E2E === '1') throw new Error(`ST0R_REQUIRE_E2E=1 but missing: ${missing.join(', ')}`);
const skip = missing.length ? `missing: ${missing.join(', ')}` : false;

const LOCAL = /^(localhost|127\.|::1$|::ffff:127\.)/;

test('with default settings only the update check leaves the server, and the browser stays on St0r', { skip, timeout: 120_000 }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'st0r-outbound-'));
  const log = join(work, 'outbound.log');
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const recorder = new URL('./lib/record-outbound.mjs', import.meta.url).pathname;
  const stack = await startStack({ work, mustChangePassword: false, env: { NODE_OPTIONS: `--import=${recorder}`, OUTBOUND_LOG: log } });
  t.after(() => stack.stop());
  const browser = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ baseURL: stack.base })).newPage();
  const browserHosts = new Set();
  page.on('request', (r) => { if (/^(https?|wss?):/.test(r.url())) browserHosts.add(new URL(r.url()).host); });

  await page.goto('/login');
  await page.fill('#username', 'admin');
  await page.fill('#password', stack.firstPassword);
  await page.click('button[type=submit]');
  await page.waitForURL((u) => u.pathname === '/');
  await page.goto('/security');
  await page.locator('details').first().waitFor();
  const version = page.waitForResponse((r) => r.url().includes('/api/system-update/urbackup-version'));
  await page.goto('/about');
  await version;

  assert.deepEqual([...browserHosts], [new URL(stack.base).host]);
  const seen = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(seen.some((c) => LOCAL.test(c.host)), 'the recorder saw the local connections');
  assert.deepEqual([...new Set(seen.filter((c) => !LOCAL.test(c.host)).map((c) => `${c.host}:${c.port}`))], ['api.github.com:443']);
});
