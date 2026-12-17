// node tests/performance.test.mjs   (needs: npm run build in backend/ and frontend/, MariaDB, a Chromium build)
//
// Frontend performance check (PERF-1): the real backend serving the real frontend build on a throwaway
// stack (tests/lib/stack.mjs), measured in headless Chromium from a cold cache:
//   - JavaScript the browser downloads before the dashboard is usable, raw and gzip-compressed,
//   - time until the dashboard shows its figures and its charts,
//   - API requests made while the dashboard loads and settles (no endpoint fetched twice),
//   - JavaScript heap after load,
//   - that every page still opens (each route is a lazily loaded chunk) without page errors.
// Budgets come from frontend/bundle-budget.json, the same file scripts/bundle-size.mjs checks the build
// against. ST0R_PERF_OUT=<file> writes the measurements as JSON; ST0R_PERF_COLD_CLICKS=1 clicks sidebar links
// without first resting the pointer on them.
// ST0R_PERF_MBPS=<n> emulates a slower link; the budget assertions are the same either way.
//
// Skips when MariaDB, a build or Chromium is missing; CI sets ST0R_REQUIRE_E2E=1 so it cannot skip there.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { missingStackParts, repo, startStack } from './lib/stack.mjs';

const { chromium } = await import('playwright-core');
const chrome = process.env.CHROME_EXE || chromium.executablePath();
const missing = missingStackParts(chrome);
if (missing.length && process.env.ST0R_REQUIRE_E2E === '1') throw new Error(`ST0R_REQUIRE_E2E=1 but missing: ${missing.join(', ')}`);
const skip = missing.length ? `missing: ${missing.join(', ')}` : false;

const budget = JSON.parse(readFileSync(join(repo, 'frontend/bundle-budget.json'), 'utf8'));
const dist = join(repo, 'frontend/dist');
const kb = (n) => Math.round(n / 102.4) / 10;

const work = mkdtempSync(join(tmpdir(), 'stor-perf-'));
let browser;
let stack;
after(async () => {
  await browser?.close().catch(() => {});
  await stack?.stop();
  rmSync(work, { recursive: true, force: true });
});

test('frontend performance: cold dashboard load and lazy routes', { skip, timeout: 240_000 }, async (t) => {
  stack = await startStack({ work, mustChangePassword: false });
  const { base, firstPassword } = stack;
  browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });

  // Sign in once, then measure from a fresh context (cold HTTP cache) that carries only the session cookie.
  const login = await browser.newContext({ baseURL: base });
  const lp = await login.newPage();
  await lp.goto('/login');
  const status = await lp.evaluate(async (pw) => (await fetch('/api/auth/login', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: pw }),
  })).status, firstPassword);
  assert.equal(status, 200, 'sign-in');
  const user = await lp.evaluate(async () => (await (await fetch('/api/auth/validate', { credentials: 'include' })).json()).user);
  const cookies = await login.cookies();
  await login.close();

  const context = await browser.newContext({ baseURL: base, viewport: { width: 1400, height: 1000 } });
  await context.addCookies(cookies);
  await context.addInitScript((u) => { localStorage.setItem('user', JSON.stringify(u)); }, user ?? { id: 1, username: 'admin', isAdmin: true });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`uncaught page error: ${e.message}`));
  page.on('dialog', async (d) => { problems.push(`browser dialog: ${d.message()}`); await d.dismiss(); });

  const scripts = [];
  const api = [];
  let phase = 'load';
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/')) api.push({ phase, path: u.pathname });
    else if (r.resourceType() === 'script' || u.pathname.endsWith('.js')) scripts.push({ phase, path: u.pathname });
  });
  // Bytes actually on the wire per script (compressed when the server sent a compressed copy).
  const wire = new Map();
  page.on('requestfinished', async (r) => {
    const u = new URL(r.url());
    if (!u.pathname.endsWith('.js')) return;
    try { wire.set(u.pathname, (await r.sizes()).responseBodySize); } catch { /* page closed */ }
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  // ST0R_PERF_MBPS=<n>: emulate an n Mbit/s link with 40 ms round trips (a remote office or VPN) instead of loopback.
  const mbps = Number(process.env.ST0R_PERF_MBPS || 0);
  if (mbps > 0) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 40, downloadThroughput: (mbps * 1e6) / 8, uploadThroughput: (mbps * 1e6) / 8,
    });
  }

  const t0 = Date.now();
  await page.goto('/');
  await page.getByText('Total Endpoints').waitFor();
  const dashboardMs = Date.now() - t0;
  await page.locator('[data-testid="pie-chart"], svg.recharts-surface').first().waitFor();
  const chartsMs = Date.now() - t0;
  phase = 'settle';
  await page.waitForTimeout(5000); // background requests and the first poll window
  const { metrics } = await cdp.send('Performance.getMetrics');
  const heap = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0;

  const size = (path) => {
    const file = join(dist, path);
    const bytes = readFileSync(file);
    return { raw: statSync(file).size, gzip: gzipSync(bytes, { level: 9 }).length };
  };
  const uniq = (list) => [...new Set(list.map((s) => s.path))];
  const sum = (paths) => paths.reduce((a, p) => { const s = size(p); return { raw: a.raw + s.raw, gzip: a.gzip + s.gzip }; }, { raw: 0, gzip: 0 });
  const jsLoad = uniq(scripts.filter((s) => s.phase === 'load'));
  const jsAll = uniq(scripts);
  const loadJs = sum(jsLoad);
  const totalJs = sum(jsAll);
  await page.waitForTimeout(200);
  const wireInitial = jsLoad.reduce((a, p) => a + (wire.get(p) || 0), 0);
  const counts = {};
  for (const r of api) counts[r.path] = (counts[r.path] || 0) + 1;

  // Every page still opens: click its sidebar link in the same session, each page fetching its chunk on
  // demand. Timed in the page, from the click to the page's heading appearing (Playwright's own polling
  // is too coarse for this).
  phase = 'navigate';
  const routes = [
    ['Endpoints', 'Endpoints'], ['Activities', 'Backup Jobs'], ['Reports', 'Report'], ['Replication', 'Replication'],
    ['Recovery Drills', 'Recovery Verification'], ['Servers', 'Servers'], ['Settings', 'Settings'], ['Users', 'User Management'],
    ['Audit Log', 'Audit log'], ['Documentation', 'Documentation'], [/^St0r v/, 'About St0r'],
  ];
  const navMs = {};
  const coldClicks = process.env.ST0R_PERF_COLD_CLICKS === '1';
  for (const [link, heading] of routes) {
    await page.evaluate((text) => {
      const doc = globalThis.document;
      const found = () => [...doc.querySelectorAll('h1')].some((h) => h.textContent.toLowerCase().includes(text.toLowerCase()));
      globalThis.__nav = new Promise((resolve) => {
        doc.addEventListener('click', () => {
          const start = globalThis.performance.now();
          const obs = new globalThis.MutationObserver(() => { if (found()) { obs.disconnect(); resolve(globalThis.performance.now() - start); } });
          obs.observe(doc.body, { childList: true, subtree: true, characterData: true });
        }, { once: true, capture: true });
      });
    }, heading);
    // Pointer on the link for 100 ms before the click, as a person's would be: sidebar links start
    // loading their page on hover (src/routes/pages.ts). navigation_cold_ms clicks without the pause.
    const target = page.getByRole('link', { name: link }).first();
    if (!coldClicks) { await target.hover(); await page.waitForTimeout(100); }
    await target.click();
    navMs[heading] = Math.round(await page.evaluate(() => Promise.race([globalThis.__nav,
      new Promise((_, reject) => setTimeout(() => reject(new Error('page did not open')), 15000))])));
  }
  const chunksAfterNav = uniq(scripts).length;

  const result = {
    js_requests_initial: jsLoad.length,
    js_initial_files: jsLoad.map((p) => p.replace(/^\/assets\//, '')),
    js_initial_raw_kb: kb(loadJs.raw), js_initial_gzip_kb: kb(loadJs.gzip), js_initial_transferred_kb: kb(wireInitial),
    js_after_settle_raw_kb: kb(totalJs.raw), js_after_settle_gzip_kb: kb(totalJs.gzip),
    js_chunks_after_visiting_all_routes: chunksAfterNav,
    link_mbps: mbps || 'loopback',
    // Process start to /health answering, polled every 250 ms (tests/lib/stack.mjs), on an empty database.
    backend_startup_ms: stack.startupMs,
    dashboard_ms: dashboardMs, charts_ms: chartsMs,
    api_requests_load_and_settle: api.filter((r) => r.phase !== 'navigate').length,
    api_counts: counts,
    js_heap_mb: Math.round(heap / 1024 / 102.4) / 10,
    [coldClicks ? 'navigation_cold_ms' : 'navigation_ms']: navMs,
  };
  t.diagnostic(JSON.stringify(result));
  if (process.env.ST0R_PERF_OUT) writeFileSync(process.env.ST0R_PERF_OUT, JSON.stringify(result, null, 2));

  assert.deepEqual(problems, [], 'no page errors or browser dialogs');
  assert.equal((await fetch(`${base}/assets/no-such-chunk-123.js`)).status, 404, 'a missing chunk is a 404, not index.html');
  assert.ok(loadJs.gzip <= budget.initialJsGzipBytes,
    `JavaScript loaded before the dashboard is usable: ${kb(loadJs.gzip)} KB gzip, budget ${kb(budget.initialJsGzipBytes)} KB`);
  const repeated = Object.entries(counts).filter(([p, n]) => n > 1 && !budget.pollingEndpoints.includes(p));
  assert.deepEqual(repeated, [], 'no API endpoint is requested more than once while the dashboard loads');
  assert.ok((counts['/api/auth/validate'] || 0) <= 1, 'the session is validated once per page load');
  // Each page renders its own sidebar; moving between pages must not fetch its once-per-load data again.
  const navApi = api.filter((r) => r.phase === 'navigate').map((r) => r.path);
  for (const once of ['/api/version', '/api/version/latest', '/api/system-update/transport-security']) {
    assert.equal(navApi.filter((p) => p === once).length, 0, `${once} is not requested again on navigation`);
  }
});
