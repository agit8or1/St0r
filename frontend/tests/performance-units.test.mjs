// node tests/performance-units.test.mjs
// Unit and component tests for the frontend performance work (PERF-1), in a happy-dom document
// (tests/lib/dom.mjs) against a fake API: lazily loaded pages and their error page, one session check
// and one version request per page load, polling that pauses in a hidden tab, long lists rendered in
// steps, and the SVG pie chart that replaced the charting library.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './lib/dom.mjs';

const h = await setupDom();
after(() => h.close());
const { createElement: el, useState } = h.React;
// Load every module before the first test is declared: the runner starts tests as they are declared.
const { default: App } = await h.load('/src/App.tsx');
const { useAuth, resetSessionCheck } = await h.load('/src/hooks/useAuth.ts');
const { fetchCurrentVersion } = await h.load('/src/services/version.ts');
const { usePolling } = await h.load('/src/hooks/usePolling.ts');
const { useIncrementalList } = await h.load('/src/hooks/useIncrementalList.ts');
const { ShowMoreRows } = await h.load('/src/components/ShowMoreRows.tsx');
const { PieChart } = await h.load('/src/components/PieChart.tsx');
const { slicePath } = await h.load('/src/utils/pieGeometry.ts');
const { RouteErrorBoundary } = await h.load('/src/components/RouteErrorBoundary.tsx');
const { isChunkLoadError } = await h.load('/src/utils/chunkError.ts');
const pages = await h.load('/src/routes/pages.ts');
const { page } = await h.load('/src/utils/lazyPage.ts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ADMIN = { id: 1, username: 'admin', isAdmin: true };
const DASHBOARD_API = {
  'GET /api/auth/validate': { valid: true, user: ADMIN },
  'GET /api/version': { version: '9.9.9', releaseDate: '', changelog: [] },
  'GET /api/version/latest': { status: 404, body: {} },
  'GET /api/urbackup/clients': [
    { id: 1, name: 'pc-1', online: true, file_ok: true, image_ok: true, lastbackup: 1, lastbackup_image: 1 },
    { id: 2, name: 'pc-2', online: false, file_ok: true, image_ok: true, lastbackup: 1, lastbackup_image: 1 },
  ],
  'GET /api/urbackup/activities/current': [],
  'GET /api/urbackup/backup-stats': { successful: 3, failed: 1, total: 4, days: 7 },
  'GET /api/storage/total': { used: 300, available: 700 },
  'GET /api/replication/status': [],
  'GET /api/system-update/metrics': { cpu: { usage: 5, cores: 2 }, memory: { usagePercent: 10, used: 1, total: 10 }, network: { linkSpeedMbps: 1000, rxBytesPerSec: 0, txBytesPerSec: 0 } },
  'GET /api/system-update/transport-security': { issues: [] },
};

test('the app opens the dashboard as a lazily loaded page, checking the session and version once', async () => {
  localStorage.setItem('user', JSON.stringify(ADMIN));
  window.history.replaceState({}, '', '/');
  const api = h.fakeApi(DASHBOARD_API);
  await h.render(el(App));
  await h.waitFor(() => h.byText('Total Endpoints'), 'the dashboard');
  await h.waitFor(() => document.querySelectorAll('[data-testid="pie-chart"]').length === 2, 'both pie charts');
  await sleep(50); await h.flush();
  // Route guards, the update check, the sidebar and the page all use useAuth(); before, each asked.
  assert.equal(api.find('GET', '/api/auth/validate').length, 1, 'one session check');
  assert.equal(api.find('GET', '/api/version').length, 1, 'one version request (sidebar and update check share it)');
  assert.equal(api.find('GET', '/api/urbackup/clients').length, 1);
  assert.match(h.text(), /St0r v9\.9\.9/);
});

test('signing in or out starts a new session check; concurrent checks share one request', async () => {
  resetSessionCheck();
  const api = h.fakeApi({ 'GET /api/auth/validate': { valid: true } });
  localStorage.setItem('user', JSON.stringify(ADMIN));
  function Probe() { const { loading } = useAuth(); return el('span', null, loading ? 'checking' : 'checked'); }
  await h.render(el('div', null, el(Probe), el(Probe), el(Probe)));
  await h.waitFor(() => !h.text().includes('checking'), 'all three settled');
  assert.equal(api.find('GET', '/api/auth/validate').length, 1);
  resetSessionCheck();
  await h.render(el(Probe));
  await h.waitFor(() => h.text().includes('checked'));
  assert.equal(api.find('GET', '/api/auth/validate').length, 2, 'a reset asks again');
});

test('a "not signed in" answer is not reused, and does not sign out a session created meanwhile', async () => {
  resetSessionCheck();
  // A stale entry from an expired session: the check says invalid, slowly.
  localStorage.setItem('user', JSON.stringify({ id: 9, username: 'old', isAdmin: false }));
  let answer;
  const routes = { 'GET /api/auth/validate': () => new Promise((r) => { answer = r; }) };
  const api = h.fakeApi(routes);
  function Probe() { const { user, loading } = useAuth(); return el('span', null, loading ? 'checking' : `user:${user?.username ?? 'none'}`); }
  await h.render(el(Probe));
  await h.waitFor(() => answer, 'the check was sent');
  // The user signs in while that check is in flight (Login stores the user and resets the check).
  localStorage.setItem('user', JSON.stringify(ADMIN));
  resetSessionCheck();
  await h.act(async () => { answer({ status: 401, body: { valid: false } }); await sleep(10); });
  assert.equal(JSON.parse(localStorage.getItem('user')).username, 'admin', 'the new session is kept');
  // A later check asks the server again instead of reusing "invalid".
  routes['GET /api/auth/validate'] = { valid: true, user: ADMIN };
  await h.render(el(Probe));
  await h.waitFor(() => h.text().includes('user:admin'), 'signed in');
  assert.equal(api.find('GET', '/api/auth/validate').length, 2);
});

test('the installed version is fetched once, again when asked for fresh, and a failure is not remembered', async () => {
  let fail = true;
  const api = h.fakeApi({ 'GET /api/version': () => (fail ? { status: 503, body: {} } : { version: '1.2.3' }) });
  await fetchCurrentVersion({ fresh: true }); // start from a clean slate
  assert.equal(await fetchCurrentVersion(), null);
  fail = false;
  const [a, b] = await Promise.all([fetchCurrentVersion(), fetchCurrentVersion()]);
  assert.equal(a.version, '1.2.3');
  assert.equal(b.version, '1.2.3');
  const before = api.find('GET', '/api/version').length;
  await fetchCurrentVersion();
  assert.equal(api.find('GET', '/api/version').length, before, 'cached');
  await fetchCurrentVersion({ fresh: true });
  assert.equal(api.find('GET', '/api/version').length, before + 1, 'fresh asks the server');
  assert.match(api.find('GET', '/api/version')[0].query.installId, /^stor-/, 'the install id is still sent');
});

test('polling stops while the tab is hidden and catches up when it is shown again', async () => {
  let hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  let calls = 0;
  function Poller() { usePolling(() => { calls++; }, 20); return null; }
  await h.render(el(Poller));
  assert.equal(calls, 1, 'runs at once');
  await h.act(async () => { await sleep(70); });
  assert.ok(calls >= 3, `polls while visible (${calls})`);
  hidden = true;
  const atHide = calls;
  await h.act(async () => { await sleep(100); });
  assert.equal(calls, atHide, 'no polls while hidden');
  hidden = false;
  await h.act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); });
  assert.equal(calls, atHide + 1, 'one catch-up poll when shown');
  await h.render(el('div'));
  const atUnmount = calls;
  await h.act(async () => { await sleep(60); });
  assert.equal(calls, atUnmount, 'stops on unmount');
  delete document.hidden;
});

test('polling can be switched off and on', async () => {
  let calls = 0;
  let setOn;
  function Poller() { const [on, s] = useState(false); setOn = s; usePolling(() => { calls++; }, 20, { enabled: on }); return null; }
  await h.render(el(Poller));
  await h.act(async () => { await sleep(60); });
  assert.equal(calls, 0);
  await h.act(async () => { setOn(true); });
  assert.equal(calls, 1);
});

test('a long list renders in steps; a short one renders whole', async () => {
  let setKey;
  function List({ items }) {
    const [key, s] = useState('a'); setKey = s;
    const rows = useIncrementalList(items, { step: 100, resetKey: key });
    return el('div', null,
      ...rows.visible.map((i) => el('p', { key: i, className: 'row' }, String(i))),
      el(ShowMoreRows, { hasMore: rows.hasMore, remaining: rows.remaining, onMore: rows.showMore, sentinelRef: rows.sentinelRef }));
  }
  const many = Array.from({ length: 250 }, (_, i) => i);
  await h.render(el(List, { items: many }));
  assert.equal(document.querySelectorAll('.row').length, 100);
  assert.match(h.text(), /Show more \(150 not shown yet\)/);
  await h.click(h.button(/Show more/));
  assert.equal(document.querySelectorAll('.row').length, 200);
  await h.click(h.button(/Show more/));
  assert.equal(document.querySelectorAll('.row').length, 250);
  assert.equal(h.button(/Show more/), null, 'no button once everything is shown');
  await h.act(async () => { setKey('b'); });
  assert.equal(document.querySelectorAll('.row').length, 100, 'another folder or filter starts over');

  await h.render(el(List, { items: many.slice(0, 40) }));
  assert.equal(document.querySelectorAll('.row').length, 40);
  assert.equal(h.button(/Show more/), null);
});

test('pie chart: one slice per non-zero value, full circles and rings drawn correctly, hover shows the value', async () => {
  assert.match(slicePath(50, 40, 0, 0, 360), /^M 10 50 A 40 40 0 1 0 90 50 A 40 40 0 1 0 10 50 Z$/);
  assert.equal((slicePath(50, 40, 20, 0, 360).match(/ A /g) || []).length, 4, 'a full ring has an outer and an inner circle');
  // Quarter slice from 3 o'clock, counter-clockwise (upwards on screen): ends at 12 o'clock.
  const quarter = slicePath(50, 40, 0, 0, 90);
  assert.match(quarter, /^M 50 50 L 90 50 A 40 40 0 0 0 50(\.0+\d*)? 10 Z$/);
  assert.match(slicePath(50, 40, 0, 0, 270), / A 40 40 0 1 0 /, 'large-arc flag over 180 degrees');

  await h.render(el(PieChart, {
    size: 100, outerRadius: 40, innerRadius: 20, paddingAngle: 3, label: 'Storage',
    data: [{ name: 'Used', value: 2048, color: '#000' }, { name: 'Free', value: 0, color: '#fff' }, { name: 'Other', value: 1024, color: '#888' }],
    formatValue: (v) => `${v / 1024} KB`,
  }));
  const paths = document.querySelectorAll('[data-testid="pie-chart"] path');
  assert.equal(paths.length, 2, 'empty slices are left out');
  assert.equal(paths[0].getAttribute('aria-label'), 'Used: 2 KB');
  await h.act(async () => { paths[0].dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 10, clientY: 10 })); });
  assert.match(h.text(), /Used : 2 KB/);
});

test('a page that cannot be loaded shows a reload prompt instead of a blank app', async () => {
  assert.equal(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/Reports-x.js')), true);
  assert.equal(isChunkLoadError(new Error('Cannot read properties of undefined')), false);
  const original = console.error;
  console.error = () => {}; // React reports the caught error
  try {
    function Broken() { throw new TypeError('Failed to fetch dynamically imported module: /assets/Reports-x.js'); }
    await h.render(el(RouteErrorBoundary, { resetKey: '/reports' }, el(Broken)));
    assert.match(h.text(), /This page could not be loaded/);
    assert.ok(h.button(/Reload/));
    function Crash() { throw new Error('boom'); }
    await h.render(el(RouteErrorBoundary, { resetKey: '/x' }, el(Crash)));
    assert.match(h.text(), /Something went wrong on this page.*boom/);
  } finally {
    console.error = original;
  }
});

test('a page opened before its chunk arrived suspends once, then renders and re-renders without errors', async () => {
  const errors = [];
  const original = console.error;
  console.error = (...a) => { errors.push(a.map(String).join(' ')); };
  try {
    let resolve;
    const Lazy = page(() => new Promise((r) => { resolve = r; }));
    function Content({ n }) { return el('h1', null, `loaded ${n}`); }
    let open, bump;
    function Host() {
      const [shown, setShown] = useState(false);
      const [n, setN] = useState(0);
      open = () => h.React.startTransition(() => setShown(true)); // as a router navigation does
      bump = () => setN((x) => x + 1);
      return el(h.React.Suspense, { fallback: el('p', null, 'loading') }, shown ? el(Lazy, { n }) : el('p', null, 'home'));
    }
    await h.render(el(Host));
    await h.act(async () => { open(); });
    assert.ok(resolve, 'the page asked for its chunk');
    await h.act(async () => { resolve((props) => el(Content, props)); await sleep(20); });
    await h.waitFor(() => /loaded 0/.test(h.text()), 'the page after its chunk arrived');
    await h.act(async () => { bump(); });
    await h.waitFor(() => /loaded 1/.test(h.text()), 'the page re-rendered');
    // Preloaded first: renders without a fallback.
    const Ready = page(async () => () => el('h2', null, 'ready'));
    await Ready.preload();
    await h.render(el(h.React.Suspense, { fallback: el('p', null, 'loading') }, el(Ready)));
    assert.match(h.text(), /ready/);
    assert.doesNotMatch(h.text(), /loading/);
  } finally {
    console.error = original;
  }
  assert.deepEqual(errors.filter((e) => /use\(\)|Error/.test(e)), [], 'React reported no error');
});

test('every page is a lazily loaded chunk that can be preloaded', async () => {
  const names = ['Dashboard', 'Clients', 'ClientDetail', 'FileBrowser', 'BareMetalRestore', 'ClientSettings', 'Activities', 'Logs',
    'AuditLog', 'Settings', 'Customers', 'Groups', 'Alerts', 'Reports', 'Users', 'About', 'Documentation', 'Profile',
    'ServerSettings', 'Replication', 'ReplicationTargetDetail', 'Servers', 'RecoveryVerification', 'RecoveryReport'];
  for (const name of names) {
    assert.equal(typeof pages[name].preload, 'function', name);
    const component = await pages[name].preload();
    assert.equal(typeof component, 'function', `${name} resolves to a component`);
  }
  pages.preloadRoute('/no-such-page'); // ignored
});
