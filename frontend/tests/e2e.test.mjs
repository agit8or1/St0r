// node tests/e2e.test.mjs   (needs: npm run build in backend/ and frontend/, MariaDB, a Chromium build)
//
// End-to-end test (TST-4): the real backend (backend/dist) serving the real frontend build
// (frontend/dist), on a throwaway MariaDB with the installer's schema and migrations, against the
// demo mock of UrBackup's API, driven by headless Chromium. Nothing here touches an installed St0r.
//
// It walks the flows that broke before or protect accounts: the forced first password change, turning
// on two-factor authentication and signing in with a code, creating a non-admin account that cannot
// reach administrator pages or APIs, deleting it with the inline confirmation, and finding all of it in
// the audit log. Browser dialogs and uncaught page errors fail the test.
//
// Skips when MariaDB, a build or Chromium is missing; CI sets ST0R_REQUIRE_E2E=1 so it cannot skip there.
// Chromium: CHROME_EXE, or the build playwright-core expects (npx playwright-core install chromium).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { missingStackParts, startStack, until } from './lib/stack.mjs';

const { chromium } = await import('playwright-core');
const chrome = process.env.CHROME_EXE || chromium.executablePath();

const missing = missingStackParts(chrome);
if (missing.length && process.env.ST0R_REQUIRE_E2E === '1') throw new Error(`ST0R_REQUIRE_E2E=1 but missing: ${missing.join(', ')}`);
const skip = missing.length ? `missing: ${missing.join(', ')}` : false;

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits), what backend/src/utils/totp.ts and authenticator apps compute. */
function totp(base32, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of base32.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const o = mac[mac.length - 1] & 0xf;
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

const work = mkdtempSync(join(tmpdir(), 'stor-e2e-'));
let browser;
let stack;
after(async () => {
  await browser?.close().catch(() => {});
  await stack?.stop();
  rmSync(work, { recursive: true, force: true });
});

test('St0r end to end in a real browser', { skip, timeout: 240_000 }, async (t) => {
  // ── MariaDB, the UrBackup mock and St0r (tests/lib/stack.mjs) ──
  stack = await startStack({ work, mustChangePassword: true });
  const { base, firstPassword, backend } = stack;

  // ── Browser ──
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1400, height: 1000 } });
  const page = await context.newPage();
  const problems = [];
  page.on('dialog', async (d) => { problems.push(`browser ${d.type()} dialog: ${d.message()}`); await d.dismiss(); });
  page.on('pageerror', (e) => problems.push(`uncaught page error: ${e.message}`));
  // On a failure, show what the page displayed: CI runs headless and keeps no screenshots.
  const recent = [];
  page.on('console', (m) => { if (m.type() === 'error') recent.push(`console: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) recent.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  const step = (name, fn) => t.test(name, async () => {
    recent.length = 0;
    try {
      await fn();
    } catch (e) {
      const body = await page.locator('body').innerText({ timeout: 2000 }).catch(() => '(unavailable)');
      console.log(`--- ${name} failed at ${page.url()}\n${body.slice(0, 1500)}\n--- recent errors\n${recent.slice(-20).join('\n')}\n${problems.join('\n')}`);
      throw e;
    }
  });
  const apiStatus = (path) => page.evaluate(async (p) => (await fetch(p, { credentials: 'include' })).status, path);
  const signIn = async (username, password) => {
    await page.goto('/login');
    await page.fill('#username', username);
    await page.fill('#password', password);
    await page.click('button[type="submit"]');
  };
  const signOut = async () => {
    await page.click('button:has(svg.lucide-log-out)');
    await page.waitForURL('**/login');
  };
  const adminPassword = `e2e-${randomBytes(9).toString('base64url')}`;
  let secret;

  await step('the first sign-in requires a new password, and the old one stops working', async () => {
    await signIn('admin', firstPassword);
    await page.getByText('Change Default Password').waitFor();
    assert.equal(await apiStatus('/api/settings'), 403, 'everything else is refused until the password is changed');
    await page.fill('input[placeholder="Current password"]', firstPassword);
    await page.fill('input[placeholder^="Enter new password"]', adminPassword);
    await page.fill('input[placeholder="Confirm new password"]', adminPassword);
    await page.getByRole('button', { name: 'Change Password' }).click();
    await page.waitForURL((u) => u.pathname === '/');
    await page.getByRole('link', { name: 'Audit Log' }).waitFor();
    assert.equal(await apiStatus('/api/settings'), 200);
    await signOut();
    await signIn('admin', firstPassword);
    await page.getByText(/Invalid credentials|Invalid username or password|Login failed/i).waitFor();
  });

  await step('two-factor authentication: turned on from the profile, then required at sign-in', async () => {
    await signIn('admin', adminPassword);
    await page.waitForURL((u) => u.pathname === '/');
    await page.goto('/profile');
    await page.getByRole('button', { name: 'Enable 2FA' }).click();
    secret = (await page.locator('code').first().textContent()).trim();
    assert.match(secret, /^[A-Z2-7]{16,}$/);
    await page.fill('input[aria-label="Code from your authenticator app"]', totp(secret));
    await page.getByRole('button', { name: 'Verify & Enable' }).click();
    await page.getByText('2FA is on').waitFor();
    await signOut();

    await signIn('admin', adminPassword);
    await page.locator('#totpToken').waitFor();
    await page.fill('#totpToken', '000000' === totp(secret) ? '111111' : '000000');
    await page.click('button[type="submit"]');
    await page.getByText(/Invalid 2FA code/).waitFor();
    assert.equal(new URL(page.url()).pathname, '/login', 'a wrong code does not sign in');
    await page.fill('#totpToken', totp(secret));
    await page.click('button[type="submit"]');
    await page.waitForURL((u) => u.pathname === '/');
  });

  let operatorPassword;
  await step('a non-admin account cannot see or call administrator pages and APIs', async () => {
    await page.goto('/users');
    await page.getByRole('button', { name: 'Add User' }).click();
    const modal = page.locator('div.fixed').filter({ hasText: 'Add New User' });
    operatorPassword = `op-${randomBytes(9).toString('base64url')}`;
    await modal.locator('input[type="text"]').first().fill('operator');
    await modal.locator('input[type="email"]').fill('operator@example.com');
    await modal.locator('input[type="password"]').fill(operatorPassword);
    await modal.getByRole('button', { name: 'Save' }).click();
    await page.getByText('User created successfully').waitFor();
    await page.locator('tr', { hasText: 'operator@example.com' }).waitFor();
    await signOut();

    await signIn('operator', operatorPassword);
    if (await page.getByText('Change Default Password').isVisible().catch(() => false)) throw new Error('unexpected password change prompt');
    await page.waitForURL((u) => u.pathname === '/');
    await page.getByRole('link', { name: 'Dashboard' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Audit Log' }).count(), 0);
    assert.equal(await page.getByRole('link', { name: 'Users' }).count(), 0);
    for (const path of ['/api/audit', '/api/settings', '/api/alerts/rules', '/api/system-update/metrics', '/api/users', '/api/security-center', '/api/security-center/export.json']) {
      assert.equal(await apiStatus(path), 403, `${path} is administrator-only`);
    }
    await signOut();
  });

  await step('deleting an account confirms on the page, and the audit log has all of it', async () => {
    await signIn('admin', adminPassword);
    await page.locator('#totpToken').waitFor();
    await page.fill('#totpToken', totp(secret));
    await page.click('button[type="submit"]');
    await page.waitForURL((u) => u.pathname === '/');
    await page.goto('/users');
    const row = page.locator('tr', { hasText: 'operator@example.com' });
    await row.locator('button').last().click();
    await page.getByText('Delete operator?').waitFor();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByText('User deleted successfully').waitFor();
    await row.waitFor({ state: 'detached' });

    await page.goto('/audit');
    await page.getByText(/entries shown/).waitFor();
    const table = await page.locator('table').textContent();
    for (const expected of ['auth.login', 'auth.login-failed', 'operator', '/api/users', '/api/2fa/verify', 'api.delete']) {
      assert.ok(table.includes(expected), `the audit log shows ${expected}`);
    }
    await page.fill('input[placeholder="username"]', 'operator');
    await page.getByRole('button', { name: 'Apply' }).click();
    await until('the filtered log', async () => !(await page.locator('table').textContent()).includes('api.delete'), 10000);
    assert.ok((await page.locator('table').textContent()).includes('auth.login'), 'the operator\'s own sign-in remains');
  });

  assert.deepEqual(problems, [], 'no browser dialogs and no uncaught page errors');
  assert.doesNotMatch(backend.log, /Unhandled|uncaughtException/i);
});
