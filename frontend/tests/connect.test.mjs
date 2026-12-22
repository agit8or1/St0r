// node tests/connect.test.mjs
// Connected Applications page (Agit8or Connect, INTG-4..6): rendered by React in happy-dom against a fake API.
// Checks what the administrator sees and which requests each action sends; the server side is tested in
// backend/tests/connect-*.test.mjs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from './lib/dom.mjs';

const h = await setupDom();
after(() => h.close());
const { createElement: el } = h.React;
const { MemoryRouter } = await import('react-router-dom');
const { ThemeProvider } = await h.load('/src/contexts/ThemeContext.tsx');
const { TooltipsProvider } = await h.load('/src/contexts/TooltipContext.tsx');
const { ConnectedApplications } = await h.load('/src/pages/ConnectedApplications.tsx');

function page() {
  localStorage.setItem('user', JSON.stringify({ id: 1, username: 'admin', isAdmin: true }));
  return el(ThemeProvider, null, el(TooltipsProvider, null,
    el(MemoryRouter, { initialEntries: ['/settings/integrations'] }, el(ConnectedApplications))));
}
const SESSION = { 'GET /api/auth/validate': { valid: true } };
const STATUS = {
  requested: true, enabled: true, problems: [], installationId: 'i-1', killSwitch: false, publicUrl: 'https://st0r.example.test',
  extensions: { 'customer-directory': [1], 'st0r-clientst0r': [1] },
  kit: { sourceCommit: 'x', sdkVersion: '1.3.0-rc.1', catalogVersion: '0.4.0', role: 'st0r', allowedPeers: ['clientst0r'] },
};
const CONN = {
  id: 'c-1', name: 'Main office', role: 'responder', state: 'awaiting_local_approval', remoteInstallation: 'r-1', remoteApp: 'clientst0r',
  remoteDisplayName: 'ClientSt0r', remoteVersion: '2.0', remoteBase: 'https://hub.example.test', negotiated: { 'customer-directory': 1, 'st0r-clientst0r': 1 },
  inboundScopes: [], outboundScopes: [], requestedScopes: [], peerRequestedScopes: ['connection:read', 'customers:discover'],
  proposedTenants: [{ id: 'cs-1', name: 'Birch Ltd' }], sas: '123 456', createdAt: 1_800_000_000, approvedAt: null, lastTestAt: null,
  lastError: null, lastErrorAt: null, lastSuccessAt: null,
};
const DETAIL = { ...CONN, grants: [], keys: [], receivedEvents: 0, lastEventAt: null };
const DEST = { host: 'hub.example.test', port: 443, discoveryUrl: 'https://hub.example.test/.well-known/agit8or-connect',
  addresses: [{ address: '203.0.113.5', net: '203.0.113.5/32', category: 'public', private: false, refused: false }] };

test('Connect off: the page says so with the reason, and asks for nothing else', async () => {
  const api = h.fakeApi({ ...SESSION, 'GET /api/connect/status': { ...STATUS, enabled: false, problems: ['APP_SECRET_KEY is not set'] } });
  await h.render(page());
  await h.waitFor(() => /Agit8or Connect is off/.test(h.text()), 'the off notice');
  assert.match(h.text(), /APP_SECRET_KEY is not set/);
  assert.equal(api.find('GET', '/api/connect/connections').length, 0);
});

test('approval: needs the security code ticked, asks for the password when the server wants it, then approves with what was chosen', async () => {
  let reauthed = false;
  const api = h.fakeApi({
    ...SESSION, 'GET /api/connect/status': STATUS, 'GET /api/connect/connections': { connections: [CONN] },
    'GET /api/connect/connections/c-1': DETAIL, 'POST /api/connect/destination-preview': DEST,
    'GET /api/customers': [{ id: 3, name: 'Birch' }],
    'POST /api/connect/reauth': (req) => (req.body.password === 'pw' ? (reauthed = true, { ok: true }) : { status: 403, body: { error: 'reauthentication_failed' } }),
    'POST /api/connect/connections/c-1/approve': () => (reauthed ? { ...CONN, state: 'active' } : { status: 403, body: { error: 'reauthentication_required', message: 'confirm' } }),
  });
  await h.render(page());
  await h.waitFor(() => /Main office/.test(h.text()), 'the list');
  await h.click(h.byText(/^Main office/));
  await h.waitFor(() => /Approve this connection/.test(h.text()), 'the approval');
  assert.match(h.text(), /123 456/);
  assert.equal(h.button('Approve').disabled, true, 'not before the security code is confirmed');
  await h.click([...document.querySelectorAll('label')].find((l) => /security code matches/.test(l.textContent)).querySelector('input'));
  await h.click([...document.querySelectorAll('label')].find((l) => /customers:discover/.test(l.textContent) && /directory/.test(l.textContent)).querySelector('input'));
  await h.click(h.button('Add customer'));
  await h.type(document.querySelector('input[aria-label="Their company id"]'), 'cs-1');
  await h.waitFor(() => document.querySelector('select[aria-label="St0r customer"] option[value="3"]'), 'customers');
  await h.type(document.querySelector('select[aria-label="St0r customer"]'), '3');
  await h.click(h.button('Approve'));
  await h.waitFor(() => document.querySelector('input[aria-label="Your password"]'), 'the password dialog');
  assert.equal(api.find('POST', '/api/connect/connections/c-1/approve').length, 1);
  await h.type(document.querySelector('input[aria-label="Your password"]'), 'wrong');
  await h.click(h.button('Confirm'));
  await h.waitFor(() => /Password or 2FA code incorrect/.test(h.text()), 'the refusal');
  await h.type(document.querySelector('input[aria-label="Your password"]'), 'pw');
  await h.click(h.button('Confirm'));
  await h.waitFor(() => api.find('POST', '/api/connect/connections/c-1/approve').length === 2, 'the retried approval');
  assert.deepEqual(api.find('POST', '/api/connect/connections/c-1/approve')[1].body, {
    scopes: ['customers:discover'], grants: [{ remote_tenant: 'cs-1', customer_id: 3, scopes: [] }], requestedScopes: ['connection:read'],
    destination: { addresses: [{ net: '203.0.113.5/32', private: false }] },
  });
  await h.waitFor(() => /Connection approved/.test(h.text()), 'the confirmation');
});

test('active connection: disconnect asks on the page first; backup events are approved one by one; failed events can be retried', async () => {
  const active = { ...DETAIL, state: 'active', inboundScopes: ['events:publish'], outboundScopes: ['events:publish'],
    grants: [{ remoteTenant: 'cs-1', customerId: 3, customerName: 'Birch', scopes: ['events:publish'], active: true }] };
  let routes = { out: [], in: [] };
  const api = h.fakeApi({
    ...SESSION, 'GET /api/connect/status': STATUS, 'GET /api/connect/connections': { connections: [{ ...CONN, state: 'active' }] },
    'GET /api/connect/connections/c-1': active, 'GET /api/customers': [{ id: 3, name: 'Birch' }],
    'GET /api/connect/connections/c-1/directory': { checkedAt: null, counts: {}, error: null, autoRename: false, exportSelected: 0, selection: [], links: [] },
    'GET /api/connect/connections/c-1/routes': () => ({ available: { out: ['alert.raised', 'st0r.backup.health'], in: ['clientst0r.ticket.status'] }, ...routes }),
    'PUT /api/connect/connections/c-1/routes': (req) => { routes = req.body; return routes; },
    'GET /api/connect/connections/c-1/status': { routes, outbox: { pending: 0, sent: 4, dead: 2, lastSentAt: null },
      failed: [{ id: 9, event_type: 'alert.raised', subject: 'st0r:1:7', attempts: 1, last_error: 'refused by the peer: HTTP 403', created_at: 1 }],
      incidents: [{ incident_id: 'st0r:1:7:backup_failed:1', asset_id: 'st0r:1:7', customer_id: 3, condition: 'backup_failed', severity: 'critical',
        state: 'open', opened_at: 1_800_000_000, resolved_at: null, ticket_id: 'T-100', ticket_state: 'closed' }], assets: [] },
    'POST /api/connect/connections/c-1/outbox/retry': { requeued: 2 },
    'POST /api/connect/connections/c-1/disconnect': { ok: true },
  });
  await h.render(page());
  await h.waitFor(() => /Main office/.test(h.text()), 'the list');
  await h.click(h.byText(/^Main office/));
  await h.waitFor(() => /Backup status/.test(h.text()), 'the backup status');
  assert.match(h.text(), /T-100 \(closed\)/);
  assert.match(h.text(), /Open since/, 'a closed ticket does not resolve the incident');
  await h.click([...document.querySelectorAll('label')].find((l) => /Backup health/.test(l.textContent)).querySelector('input'));
  await h.waitFor(() => api.find('PUT', '/api/connect/connections/c-1/routes').length === 1, 'the route change');
  assert.deepEqual(api.find('PUT', '/api/connect/connections/c-1/routes')[0].body, { out: ['st0r.backup.health'], in: [] });
  await h.click(h.button('Retry failed'));
  await h.waitFor(() => /2 failed events queued again/.test(h.text()), 'the retry');
  await h.click(h.button('Disconnect'));
  assert.equal(api.find('POST', '/api/connect/connections/c-1/disconnect').length, 0, 'nothing before confirming');
  await h.click(h.button('Yes, disconnect'));
  await h.waitFor(() => api.find('POST', '/api/connect/connections/c-1/disconnect').length === 1, 'the disconnect');
});
