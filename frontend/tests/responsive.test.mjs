// node tests/responsive.test.mjs   (needs: npm run build in backend/ and frontend/, MariaDB, a Chromium build)
//
// Phones and tablets (issue #107), in a real browser against the throwaway stack (tests/lib/stack.mjs):
//  - no page scrolls sideways at 390, 360 or 320 px wide (on main every page did: the 256 px sidebar
//    stayed fixed beside the content);
//  - below the lg breakpoint the sidebar is a drawer behind a menu button, and it closes on navigation,
//    Escape and a tap outside it;
//  - a tall dialog on a short screen can be scrolled to its last button;
//  - buttons that appear on hover are always shown on touch screens, which cannot hover;
//  - from lg up the sidebar is shown as before, without the menu button, and its logo keeps its
//    gradients (two logos on a page once shared gradient ids, so the sidebar's drew nothing).
//
// Skips when MariaDB, a build or Chromium is missing; CI sets ST0R_REQUIRE_E2E=1 so it cannot skip there.
/* global document, getComputedStyle -- page.evaluate callbacks run in the browser */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { missingStackParts, startStack } from './lib/stack.mjs';

const { chromium } = await import('playwright-core');
const chrome = process.env.CHROME_EXE || chromium.executablePath();
const missing = missingStackParts(chrome);
if (missing.length && process.env.ST0R_REQUIRE_E2E === '1') throw new Error(`ST0R_REQUIRE_E2E=1 but missing: ${missing.join(', ')}`);
const skip = missing.length ? `missing: ${missing.join(', ')}` : false;

const work = mkdtempSync(join(tmpdir(), 'stor-responsive-'));
let browser;
let stack;
after(async () => {
  await browser?.close().catch(() => {});
  await stack?.stop();
  rmSync(work, { recursive: true, force: true });
});

test('St0r on phones, tablets and desktops', { skip, timeout: 600_000 }, async (t) => {
  stack = await startStack({ work, mustChangePassword: false });
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });

  // Sign in once; every viewport below reuses the session cookie and the stored user.
  const login = await browser.newContext({ baseURL: stack.base });
  const lp = await login.newPage();
  await lp.goto('/login');
  const { status, user } = await lp.evaluate(async (pw) => {
    const r = await fetch('/api/auth/login', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: pw }) });
    return { status: r.status, user: (await r.json()).user };
  }, stack.firstPassword);
  assert.equal(status, 200, 'sign-in');
  const clients = await lp.evaluate(async () => (await fetch('/api/urbackup/clients', { credentials: 'include' })).json());
  const cookies = await login.cookies();
  await login.close();

  const open = async (width, height) => {
    const mobile = width < 1024;
    const context = await browser.newContext({ baseURL: stack.base, viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
    await context.addCookies(cookies);
    await context.addInitScript((u) => { localStorage.setItem('user', JSON.stringify(u)); }, user);
    const page = await context.newPage();
    page.problems = [];
    page.on('pageerror', (e) => page.problems.push(`uncaught page error: ${e.message}`));
    page.on('dialog', async (d) => { page.problems.push(`browser dialog: ${d.message()}`); await d.dismiss(); });
    return page;
  };
  const ready = async (page, path) => {
    await page.goto(path);
    await page.locator('main').first().waitFor({ timeout: 15000 }).catch(async (e) => {
      const body = await page.locator('body').innerText().catch(() => '');
      throw new Error(`${path}: St0r's page frame never appeared at ${page.url()}: ${e.message.split('\n')[0]}\n${body.slice(0, 600)}`);
    });
    await page.waitForLoadState('networkidle').catch(() => {});
  };

  const client = encodeURIComponent(clients[0]?.name ?? '');
  assert.ok(client, 'the UrBackup mock lists endpoints');
  const pages = ['/', '/clients', `/clients/${client}`, `/clients/${client}/settings`, `/clients/${client}/browse`,
    '/activities', '/alerts', '/audit', '/security', '/bare-metal-restore', '/customers', '/docs', '/groups', '/logs', '/profile',
    '/recovery', `/recovery/report/${client}`, '/replication', '/reports', '/server-settings', '/servers', '/settings', '/settings/integrations',
    '/users', '/about'];

  for (const width of [390, 360, 320]) {
    await t.test(`no page scrolls sideways at ${width} px`, async () => {
      const page = await open(width, 844);
      const wide = [];
      for (const path of pages) {
        await ready(page, path);
        const sw = await page.evaluate(() => document.documentElement.scrollWidth);
        if (sw > width + 1) wide.push(`${path} is ${sw} px wide`);
        if (path === '/about') {
          // A long build identifier must wrap without pushing the update controls off screen.
          const expanded = await page.getByTestId('st0r-version').evaluate((el) => {
            const original = el.textContent;
            try {
              el.textContent = '3.2.157-development-0123456789abcdef0123456789abcdef';
              return document.documentElement.scrollWidth;
            } finally { el.textContent = original; }
          });
          if (expanded > width + 1) wide.push(`/about with a long version is ${expanded} px wide`);
        }
      }
      assert.deepEqual(wide, []);
      assert.deepEqual(page.problems, []);
      await page.context().close();
    });
  }

  await t.test('below lg the sidebar is a drawer behind the menu button', async () => {
    const page = await open(390, 844);
    await ready(page, '/');
    const menu = page.getByRole('button', { name: 'Open menu' });
    const sidebar = page.locator('#st0r-sidebar');
    const closed = (what) => sidebar.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => assert.fail(what));
    await menu.waitFor();
    assert.equal(await sidebar.isVisible(), false, 'the drawer starts closed');

    await menu.click();
    assert.equal(await sidebar.isVisible(), true, 'the menu button opens it');
    assert.equal(await page.locator('header').getByRole('button', { name: 'Close menu' }).getAttribute('aria-expanded'), 'true');
    await sidebar.getByRole('link', { name: 'Endpoints' }).click();
    await page.waitForURL('**/clients');
    // The router switches pages in a transition (the old page stays until the new one has loaded),
    // so wait for the drawer to go rather than checking it at once.
    await closed('following a link closes it');

    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.keyboard.press('Escape');
    await closed('Escape closes it');

    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.mouse.click(380, 400); // the dimmed page beside the 256 px drawer
    await closed('a tap outside closes it');

    // The top bar's button is under the open drawer, so the drawer has its own close button.
    await page.getByRole('button', { name: 'Open menu' }).click();
    await sidebar.getByRole('button', { name: 'Close menu' }).click();
    await closed("the drawer's close button closes it");
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });

  await t.test('a dialog taller than the screen scrolls to its last button', async () => {
    const page = await open(390, 480);
    await ready(page, '/users');
    await page.getByRole('button', { name: 'Add User' }).click();
    const save = page.getByRole('button', { name: 'Save' });
    await save.scrollIntoViewIfNeeded();
    const box = await save.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 480, `Save is reachable (at ${JSON.stringify(box)})`);
    await page.context().close();
  });

  await t.test('buttons shown on hover are always visible on touch screens', async () => {
    const page = await open(390, 844);
    await ready(page, '/clients');
    const pencils = page.getByRole('cell').locator('button.opacity-0');
    await pencils.first().waitFor({ state: 'attached', timeout: 15000 });
    assert.equal(await pencils.first().evaluate((el) => getComputedStyle(el).opacity), '1');
    await page.context().close();
  });

  await t.test('from lg up the sidebar is shown as before, with its logo intact', async () => {
    for (const width of [1024, 1440]) {
      const page = await open(width, 900);
      await ready(page, '/');
      assert.equal(await page.locator('#st0r-sidebar').isVisible(), true, `sidebar shown at ${width} px`);
      assert.equal(await page.getByRole('button', { name: 'Open menu' }).isVisible(), false, `no menu button at ${width} px`);
      assert.equal(await page.locator('main').evaluate((m) => m.getBoundingClientRect().left), 256, 'content starts beside the sidebar');
      // Every gradient the sidebar logo uses is defined inside that same logo.
      const missingGradients = await page.locator('#st0r-sidebar svg').first().evaluate((svg) =>
        [...svg.querySelectorAll('[fill^="url(#"]')].map((el) => el.getAttribute('fill').slice(5, -1))
          .filter((id) => !svg.contains(document.getElementById(id))));
      assert.deepEqual(missingGradients, []);
      assert.deepEqual(page.problems, []);
      await page.context().close();
    }
  });
});
