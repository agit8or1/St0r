// node tests/components.test.mjs
// Component tests (TST-4): real components and pages from src/, rendered by React into a happy-dom
// document (tests/lib/dom.mjs), against a fake API. They check what the user sees and which requests
// each action sends.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './lib/dom.mjs';

const h = await setupDom();
after(() => h.close());
const { createElement: el } = h.React;
const { MemoryRouter } = await import('react-router-dom');
const { ThemeProvider } = await h.load('/src/contexts/ThemeContext.tsx');
const { TooltipsProvider } = await h.load('/src/contexts/TooltipContext.tsx');
// Load every module before the first test is declared: the runner starts tests as they are declared.
const { TwoFactorSection } = await h.load('/src/components/TwoFactorSection.tsx');
const { Users } = await h.load('/src/pages/Users.tsx');
const { AuditLog } = await h.load('/src/pages/AuditLog.tsx');
const { SecurityCenter } = await h.load('/src/pages/SecurityCenter.tsx');
const { UrBackupAutoUpdatePanel } = await h.load('/src/components/UrBackupAutoUpdatePanel.tsx');
const { Layout } = await h.load('/src/components/Layout.tsx');
const { Reports } = await h.load('/src/pages/Reports.tsx');
const { SecurityQualityCard } = await h.load('/src/components/SecurityQualityCard.tsx');

/** A page as App renders it: providers, router, and a signed-in user. */
function page(Component, { path = '/', user = { id: 1, username: 'admin', isAdmin: true } } = {}) {
  localStorage.setItem('user', JSON.stringify(user));
  return el(ThemeProvider, null, el(TooltipsProvider, null,
    el(MemoryRouter, { initialEntries: [path] }, el(Component))));
}
const SESSION = { 'GET /api/auth/validate': { valid: true } };

// ── Two-factor authentication (SEC-3; issue #60: the old UI called a nonexistent API and never sent a code to disable) ──

test('2FA: setup shows the QR code and secret, and only a 6-digit code can be verified', async () => {
  const api = h.fakeApi({
    'GET /api/2fa/status': { enabled: false },
    'POST /api/2fa/setup': { qrCode: 'data:image/png;base64,QUJD', secret: 'JBSWY3DPEHPK3PXP' },
    'POST /api/2fa/verify': { success: true },
  });
  await h.render(el(TwoFactorSection));
  await h.click(h.button('Enable 2FA'));
  assert.equal(api.find('POST', '/api/2fa/setup').length, 1);
  assert.equal(document.querySelector('img[alt^="QR code"]').getAttribute('src'), 'data:image/png;base64,QUJD');
  assert.match(h.text(), /JBSWY3DPEHPK3PXP/);

  const input = document.querySelector('input[aria-label="Code from your authenticator app"]');
  const verify = h.button('Verify & Enable');
  await h.type(input, '12a3');
  assert.equal(input.value, '123', 'non-digits are dropped');
  assert.equal(verify.disabled, true, 'a short code cannot be submitted');
  await h.type(input, '1234567');
  assert.equal(input.value, '123456', 'at most six digits');
  assert.equal(verify.disabled, false);
  await h.click(verify);
  assert.deepEqual(api.find('POST', '/api/2fa/verify')[0].body, { token: '123456' });
  await h.waitFor(() => /2FA is on/.test(h.text()), '2FA on');
  assert.match(h.text(), /You will be asked for a code each time you sign in/);
});

test('2FA: turning it off sends a current code to /api/2fa/disable', async () => {
  const api = h.fakeApi({ 'GET /api/2fa/status': { enabled: true }, 'POST /api/2fa/disable': { success: true } });
  await h.render(el(TwoFactorSection));
  await h.click(h.button('Disable 2FA'));
  assert.equal(api.find('POST', '/api/2fa/disable').length, 0, 'nothing is sent before a code is entered');
  await h.type(document.querySelector('input[aria-label="Current code from your authenticator app"]'), '654321');
  await h.click(h.button('Turn off 2FA'));
  assert.deepEqual(api.find('POST', '/api/2fa/disable')[0].body, { token: '654321' });
  await h.waitFor(() => h.button('Enable 2FA'), 'the Enable button again');
  assert.match(h.text(), /Two-factor authentication is off/);
});

test('2FA: a rejected code is shown on the page and 2FA stays on', async () => {
  h.fakeApi({ 'GET /api/2fa/status': { enabled: true }, 'POST /api/2fa/disable': { status: 401, body: { error: 'Invalid 2FA code' } } });
  await h.render(el(TwoFactorSection));
  await h.click(h.button('Disable 2FA'));
  await h.type(document.querySelector('input[aria-label="Current code from your authenticator app"]'), '000000');
  await h.click(h.button('Turn off 2FA'));
  await h.waitFor(() => document.querySelector('[role="status"]'), 'the error');
  assert.equal(document.querySelector('[role="status"]').textContent, 'Invalid 2FA code');
  assert.match(h.text(), /2FA is on/);
});

// ── UrBackup's package source on Debian (URB-5) ──
const UPDATES = { enabled: true, hour: 4, windowHours: 3, lastRunAt: null, lastResult: null, installedVersion: '2.5.34' };
test('UrBackup updates: the package source is offered where it can be added, and asks on the page first', async () => {
  const api = h.fakeApi({ 'GET /api/system-update/urbackup-auto-update': { ...UPDATES, packageSource: 'available' }, 'POST /api/system-update/urbackup-package-source': { packageSource: 'configured' } });
  await h.render(el(UrBackupAutoUpdatePanel));
  await h.waitFor(() => h.button("Add UrBackup's package source"), 'the offer');
  await h.click(h.button("Add UrBackup's package source"));
  assert.equal(api.find('POST', '/api/system-update/urbackup-package-source').length, 0, 'nothing is sent before it is confirmed');
  await h.click(h.button('Add it'));
  await h.waitFor(() => /Package source added/.test(h.text()), 'the result');
  assert.equal(api.find('POST', '/api/system-update/urbackup-package-source').length, 1);
  assert.equal(h.button("Add UrBackup's package source"), null);
});

test('UrBackup updates: a failure is shown and the offer stays; other servers get no offer', async () => {
  h.fakeApi({ 'GET /api/system-update/urbackup-auto-update': { ...UPDATES, packageSource: 'available' }, 'POST /api/system-update/urbackup-package-source': { status: 500, body: { error: 'could not be added: offline' } } });
  await h.render(el(UrBackupAutoUpdatePanel));
  await h.waitFor(() => h.button("Add UrBackup's package source"), 'the offer');
  await h.click(h.button("Add UrBackup's package source"));
  await h.click(h.button('Add it'));
  await h.waitFor(() => /could not be added: offline/.test(h.text()), 'the error');
  assert.ok(h.button("Add UrBackup's package source"));
  for (const packageSource of ['configured', 'none', 'unknown']) {
    h.fakeApi({ 'GET /api/system-update/urbackup-auto-update': { ...UPDATES, packageSource } });
    await h.render(el(UrBackupAutoUpdatePanel));
    await h.waitFor(() => /Install UrBackup server updates automatically/.test(h.text()), 'the panel');
    assert.equal(h.button("Add UrBackup's package source"), null, packageSource);
  }
});

// ── Users: inline delete confirmation (UX-4) ──
const USERS = [
  { id: 1, username: 'admin', email: 'admin@example.com', is_admin: true, is_active: true, last_login: null, created_at: '2026-11-01T00:00:00Z' },
  { id: 7, username: 'operator', email: 'op@example.com', is_admin: false, is_active: true, last_login: null, created_at: '2026-11-02T00:00:00Z' },
];

test('Users: deleting asks on the page first; Cancel sends nothing', async () => {
  const api = h.fakeApi({ ...SESSION, 'GET /api/users': USERS, 'GET /api/customers': [] });
  await h.render(page(Users, { path: '/users' }));
  await h.waitFor(() => /operator/.test(h.text()), 'the user list');
  const row = [...document.querySelectorAll('tr')].find((r) => /operator/.test(r.textContent));
  await h.click(row.querySelector('button[aria-label^="Delete"], button[title^="Delete"]') ?? [...row.querySelectorAll('button')].at(-1));
  assert.match(h.text(), /Delete operator\?/);
  await h.click(h.button('Cancel'));
  assert.doesNotMatch(h.text(), /Delete operator\?/);
  assert.equal(api.calls.filter((c) => c.method === 'DELETE').length, 0);
});

test('Users: confirming deletes that user and reloads the list; a failure is shown, not thrown', async () => {
  let users = USERS;
  const api = h.fakeApi({
    ...SESSION, 'GET /api/customers': [],
    'GET /api/users': () => users,
    'DELETE /api/users/7': () => { users = USERS.slice(0, 1); return { success: true }; },
    'DELETE /api/users/1': { status: 400, body: { error: 'Cannot delete yourself' } },
  });
  await h.render(page(Users, { path: '/users' }));
  await h.waitFor(() => /operator/.test(h.text()), 'the user list');
  const lastButton = (name) => [...[...document.querySelectorAll('tr')].find((r) => r.textContent.includes(name)).querySelectorAll('button')].at(-1);

  await h.click(lastButton('operator'));
  await h.click(h.button('Delete'));
  assert.equal(api.find('DELETE', '/api/users/7').length, 1);
  await h.waitFor(() => /User deleted successfully/.test(h.text()), 'the success message');
  await h.waitFor(() => !/operator/.test(h.text()), 'the list without the user');

  await h.click(lastButton('admin@example.com'));
  await h.click(h.button('Delete'));
  await h.waitFor(() => /Failed to delete user/.test(h.text()), 'the failure message');
});

// ── Audit log page (SEC-9) ──
const entry = (id, action, extra = {}) => ({ id, created_at: '2026-12-01T10:00:00Z', user_id: 1, username: 'admin', action, entity_type: null, entity_id: null, details: null, ip_address: '192.0.2.10', ...extra });

test('Audit log: lists entries, applies filters, pages back with the cursor and exports the same filters', async () => {
  const api = h.fakeApi({
    ...SESSION,
    'GET /api/audit': (req) => (req.query.before
      ? { entries: [entry(1, 'auth.login')], nextBefore: null }
      : { entries: [entry(3, 'backup.start', { entity_type: 'client', entity_id: '4', details: { clientId: 4, type: 'incremental' } }), entry(2, 'api.post', { entity_type: 'api', entity_id: '/api/users' })], nextBefore: 2 }),
  });
  await h.render(page(AuditLog, { path: '/audit' }));
  await h.waitFor(() => /backup\.start/.test(h.text()), 'the entries');
  assert.match(h.text(), /client 4/);
  assert.match(h.text(), /clientId: 4 · type: incremental/);
  assert.match(h.text(), /\/api\/users/);
  assert.match(h.text(), /2 entries shown/);

  await h.click(h.button('Load older entries'));
  assert.equal(api.find('GET', '/api/audit').at(-1).query.before, '2');
  await h.waitFor(() => /3 entries shown/.test(h.text()), 'three entries');
  assert.equal(h.button('Load older entries'), null, 'no more pages');

  await h.type(document.querySelector('input[placeholder="username"]'), 'admin');
  await h.type(document.querySelector('input[placeholder="auth., access., api."]'), 'backup.');
  await h.submit(document.querySelector('form'));
  const q = api.find('GET', '/api/audit').at(-1).query;
  assert.equal(q.user, 'admin');
  assert.equal(q.action, 'backup.');
  assert.equal(q.before, undefined, 'a new filter starts from the newest entry');
  const exportHref = h.byText('Export CSV').closest('a').getAttribute('href');
  assert.equal(exportHref, '/api/audit/export.csv?user=admin&action=backup.');
});

// ── Security Center (SEC-19) ──
const CHECK = { area: 'access', severity: 'high', scope: 'Administrator accounts', reason: 'One password is not enough.', steps: ['Open Profile.', 'Enable 2FA.'],
  verify: 'Recheck afterwards.', rollback: 'Disable 2FA.', affected: [], checked_at: '2026-12-01T10:00:00.000Z', exception: null };
const REPORT = { schema: 'st0r-security-report/1', generated_at: '2026-12-01T10:00:00.000Z', checked_at: '2026-12-01T10:00:00.000Z', st0r_version: '3.2.170', scope: 'x', redacted: false,
  summary: { ok: 1, attention: 1, unknown: 0, manual: 1, not_applicable: 0, accepted: 0 },
  checks: [{ ...CHECK, id: 'admin-mfa', title: 'Two-factor for administrators', state: 'attention', observed: '1 of 2 administrators', affected: ['boss'] },
    { ...CHECK, id: 'storage-protection', area: 'backups', title: 'Protection against deletion', state: 'manual', observed: 'St0r cannot see it' },
    { ...CHECK, id: 'cors', area: 'exposure', title: 'Other websites', state: 'ok', observed: 'Locked' }],
  customers: [{ name: 'Alpha', endpoints: 3, overdue: 1, failing: 0, recovered: 2 }], exceptions: [], limitations: ['It is not an audit.'] };
const cards = () => [...document.querySelectorAll('details')].map((d) => d.querySelector('summary').textContent);

test('Security Center: results in words, with the reason and steps, filtered by result', async () => {
  h.fakeApi({ ...SESSION, 'GET /api/security-center': REPORT });
  await h.render(page(SecurityCenter, { path: '/security' }));
  await h.waitFor(() => cards().length === 3, 'the checks');
  assert.match(cards()[0], /Two-factor for administrators.*Severity: high.*Needs attention/, 'the result is text, not only a colour');
  assert.match(h.text(), /Affected.*boss/);
  assert.match(h.text(), /Open Profile\..*Enable 2FA\./);
  assert.match(h.text(), /Alpha3102 of 3/);
  assert.match(h.text(), /It is not an audit/);
  await h.click(h.button('Check yourself: 1'));
  assert.doesNotMatch(cards()[0], /Severity/, 'something to look at is not shown as a finding');
  assert.ok(h.button('Record that you checked this'));
  assert.equal(h.button('Check yourself: 1').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(cards().length, 1);
  assert.match(h.text(), /1 of 3 checks/);
  const hrefs = [...document.querySelectorAll('a[href^="/api/security-center"]')].map((a) => a.getAttribute('href'));
  assert.deepEqual(hrefs, ['/api/security-center/export.json', '/api/security-center/export.json?details=1']);
});

test('Security Center: every control has a name, headings are in order, and printing unfolds everything', async () => {
  h.fakeApi({ ...SESSION, 'GET /api/security-center': REPORT });
  await h.render(page(SecurityCenter, { path: '/security' }));
  await h.waitFor(() => cards().length === 3, 'the checks');
  const main = document.querySelector('main');
  for (const b of main.querySelectorAll('button, a, summary')) assert.ok(b.textContent.trim() || b.getAttribute('aria-label'), b.outerHTML);
  assert.deepEqual([...main.querySelectorAll('h1, h2, h3')].map((x) => x.tagName).slice(0, 2), ['H1', 'H2']);
  assert.equal(main.querySelectorAll('h1').length, 1);
  for (const s of main.querySelectorAll('section')) assert.ok(document.getElementById(s.getAttribute('aria-labelledby')), 'each section is named by its heading');
  await h.click(h.button('OK: 1'));
  assert.equal(cards().length, 1);
  await h.act(async () => { window.dispatchEvent(new window.Event('beforeprint')); });
  assert.equal(document.querySelectorAll('details[open]').length, 3, 'the printed report has every check, whatever the filter');
  await h.act(async () => { window.dispatchEvent(new window.Event('afterprint')); });
  assert.equal(cards().length, 1);
});

test('Security Center: an exception needs all fields and keeps the finding on the page', async () => {
  let saved = null;
  const api = h.fakeApi({ ...SESSION,
    'GET /api/security-center': () => (saved ? { ...REPORT, summary: { ...REPORT.summary, attention: 0, accepted: 1 },
      checks: REPORT.checks.map((c) => (c.id === 'admin-mfa' ? { ...c, exception: saved } : c)), exceptions: [{ ...saved, in_force: true }] } : REPORT),
    'POST /api/security-center/exceptions': (req) => { saved = { ...req.body, id: 'e1', created_by: 'admin', created_at: '2026-12-01T10:00:00.000Z', revoked_at: null, revoked_by: null }; return { id: 'e1' }; },
    'DELETE /api/security-center/exceptions/e1': { success: true } });
  await h.render(page(SecurityCenter, { path: '/security' }));
  await h.waitFor(() => cards().length === 3, 'the checks');
  await h.click(h.button('Accept this finding for a limited time'));
  const form = document.querySelector('form');
  const inputs = [...form.querySelectorAll('input')];
  assert.ok(inputs.every((i) => i.required && i.closest('label').textContent.trim()), 'every field is required and labelled');
  for (const [i, v] of ['office', 'hardware tokens arrive in March', 'ops'].entries()) await h.type(inputs[i], v);
  await h.submit(form);
  await h.waitFor(() => /Accepted: 1/.test(h.text()), 'the accepted finding');
  assert.equal(api.find('POST', '/api/security-center/exceptions')[0].body.check_id, 'admin-mfa');
  assert.match(cards()[0], /1 of 2 administrators.*Accepted/, 'the finding itself is still shown');
  await h.click(h.button('End now'));
  assert.equal(api.find('DELETE', '/api/security-center/exceptions/e1').length, 1);
});

test('Security Center: an API error is shown, and the page is not in the menu of read-only accounts', async () => {
  h.fakeApi({ ...SESSION, 'GET /api/security-center': { status: 403, body: { error: 'Admin access required' } } });
  await h.render(page(SecurityCenter, { path: '/security', user: { id: 2, username: 'ann', isAdmin: false } }));
  await h.waitFor(() => document.querySelector('[role="alert"]'), 'the error');
  assert.match(document.querySelector('[role="alert"]').textContent, /Admin access required/);
  assert.equal(document.querySelector('nav a[href="/security"]'), null);
});

test('Audit log: an API error is shown on the page', async () => {
  h.fakeApi({ ...SESSION, 'GET /api/audit': { status: 403, body: { error: 'Admin access required' } } });
  await h.render(page(AuditLog, { path: '/audit' }));
  await h.waitFor(() => /Admin access required/.test(h.text()), 'the error');
});

// ── Layout: administrator-only navigation (SEC-7, SEC-9) ──

test('Navigation: administrators see Audit Log and Users; other accounts do not', async () => {
  h.fakeApi({ ...SESSION });
  const Page = () => el(Layout, null, el('p', null, 'content'));
  await h.render(page(Page, { user: { id: 1, username: 'admin', isAdmin: true } }));
  const links = () => [...document.querySelectorAll('nav a, a')].map((a) => a.textContent.trim());
  await h.waitFor(() => links().includes('Audit Log'), 'the admin navigation');
  assert.ok(links().includes('Users'));

  await h.render(page(Page, { user: { id: 7, username: 'operator', isAdmin: false } }));
  await h.waitFor(() => /content/.test(h.text()), 'the page');
  assert.ok(!links().includes('Audit Log'), 'no Audit Log link');
  assert.ok(!links().includes('Users'), 'no Users link');
});

// ── Reports print view (RPT-1): endpoint data is text, not markup, in the same-origin print window ──

test('report print view escapes endpoint names, addresses and ids', async () => {
  const hostile = '<img src=x onerror="alert(1)">';
  h.fakeApi({
    ...SESSION,
    'GET /api/urbackup/clients': [{ id: 1, name: hostile, online: true, file_ok: true, image_ok: false, lastbackup: 0, ip: '<b>ip</b>', uid: '"><script>x()</script>' }],
    'GET /api/storage/total': { used: 0, available: 1 },
  });
  let written = '';
  const original = window.open;
  window.open = () => ({ document: { write: (html) => { written += html; }, close() {} }, print() {} });
  try {
    await h.render(page(Reports, { path: '/reports' }));
    await h.waitFor(() => h.button(/Export PDF/), 'the report');
    await h.click(h.button(/Export PDF/));
    await h.waitFor(() => written, 'the print view');
  } finally {
    window.open = original;
  }
  assert.ok(!written.includes('<img'), 'no element from the endpoint name');
  assert.ok(!written.includes('<script>'), 'no script from the endpoint id');
  assert.ok(!written.includes('<b>ip'), 'no markup from the address');
  assert.match(written, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
});

// ── About: Security & Code Quality (SEC-17): practices only, no scores, statuses or unverified claims ──

test('About: the Security & Code Quality card lists the practices and links, and claims nothing it cannot back', async () => {
  await h.render(el(SecurityQualityCard));
  const section = document.querySelector('section[aria-labelledby="security-quality-heading"]');
  assert.equal(section.querySelector('h3').textContent.trim(), 'Security & Code Quality');
  assert.deepEqual([...section.querySelectorAll('li')].map((li) => li.textContent.trim()), [
    'Automated Security Analysis', 'CVE & Dependency Monitoring', 'Code Quality Reviews', 'Credential Protection',
    'Regression Testing', 'Performance Reviews', 'Routine Security Audits', 'AI-Assisted Code Review']);
  const links = [...section.querySelectorAll('a')].map((a) => [a.textContent.trim(), a.getAttribute('href'), a.getAttribute('rel')]);
  assert.deepEqual(links, [
    ['Security Policy', 'https://github.com/agit8or1/St0r/blob/main/SECURITY.md', 'noopener noreferrer'],
    ['Report a Vulnerability', 'https://github.com/agit8or1/St0r/security/advisories/new', 'noopener noreferrer'],
    ['GitHub Repository', 'https://github.com/agit8or1/St0r', 'noopener noreferrer'],
    ['View Automated Checks', 'https://github.com/agit8or1/St0r/actions', 'noopener noreferrer'],
  ]);
  const text = section.textContent;
  // ExploitHound only once it is verified as configured; never a certification, a score or a pass mark.
  assert.doesNotMatch(text, /ExploitHound/);
  assert.doesNotMatch(text, /SOC ?2|ISO ?27001|certif|penetration|passing|score|vulnerability-free|\d+ ?%/i);
  assert.match(text, /No software can be guaranteed free of vulnerabilities/);
});
