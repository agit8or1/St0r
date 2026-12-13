// node tests/reports.test.mjs
// RPT-2: the backup report (Reports page), its CSV export and its printable view. The page is rendered
// against a fake API (tests/lib/dom.mjs); the export builders are also checked directly.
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
const { Reports } = await h.load('/src/pages/Reports.tsx');
const { csvCell, buildClientsCsv, buildPrintHtml, inDateRange, CSV_HEADERS } = await h.load('/src/utils/reportExport.ts');

function page() {
  localStorage.setItem('user', JSON.stringify({ id: 1, username: 'admin', isAdmin: true }));
  return el(ThemeProvider, null, el(TooltipsProvider, null,
    el(MemoryRouter, { initialEntries: ['/reports'] }, el(Reports))));
}

/** RFC 4180 parser, so the CSV is checked the way a spreadsheet reads it. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (ch === '"') quoted = false; else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; } else if (ch === '\r' && text[i + 1] === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; } else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; } else field += ch;
  }
  row.push(field);
  rows.push(row);
  return rows;
}

const DAY = 24 * 3600 * 1000;
const NOW = Date.now();
const LAST_BACKUP = Date.UTC(2026, 11, 1, 15, 59, 14);
const NASTY = 'Jen, "the boss"\nPC';
const CLIENTS = [
  { id: 1, name: NASTY, online: true, lastbackup: LAST_BACKUP, file_ok: true, image_ok: false, ip: '192.0.2.5', uid: 'u-1' },
  { id: 2, name: '=HYPERLINK("http://evil.example","x")', online: false, lastbackup: 0, file_ok: false, image_ok: false, ip: '', uid: '' },
  { id: 3, name: '<img src=x onerror="window.__xss=1">', online: false, lastbackup: LAST_BACKUP, file_ok: false, image_ok: true, ip: '+1', uid: '@cmd' },
];
// Client 1: two backups inside the default 30-day range, one 60 days ago (outside).
const BACKUPS = {
  1: { file: [{ id: 11, backuptime: NOW - 2 * DAY, size_bytes: 100 }, { id: 12, backuptime: NOW - 60 * DAY, size_bytes: 10000 }],
    image: [{ id: 13, backuptime: NOW - 5 * DAY, size_bytes: 300 }] },
  2: { file: [], image: [] },
  3: { file: [], image: [] },
};
function routes(extra = {}) {
  return {
    'GET /api/auth/validate': { valid: true },
    'GET /api/urbackup/clients': CLIENTS,
    'GET /api/storage/total': { used: 5 * 1024 * 1024 },
    'GET /api/urbackup/clients/1/backups': BACKUPS[1],
    'GET /api/urbackup/clients/2/backups': BACKUPS[2],
    'GET /api/urbackup/clients/3/backups': BACKUPS[3],
    ...extra,
  };
}
/** The value shown under a summary card's label. */
const cardValue = (label) => h.byText(label, { selector: 'p' })?.nextElementSibling?.textContent;

// ── CSV builder ──

test('CSV cells: plain values stay as they are, commas/quotes/line breaks are quoted', () => {
  assert.equal(csvCell('pc1'), 'pc1');
  assert.equal(csvCell(42), '42');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('two\nlines'), '"two\nlines"');
  assert.equal(csvCell('cr\rhere'), '"cr\rhere"');
});

test('CSV cells: values starting with = + - @ tab or CR cannot run as spreadsheet formulas', () => {
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-2'), "'-2");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('\t=1'), "'\t=1");
  assert.equal(csvCell('=A1,"x"'), '"\'=A1,""x"""', 'neutralised and quoted');
  assert.equal(csvCell('a=b'), 'a=b', 'only a leading sign counts');
});

test('CSV export: headers, one 7-field row per client, ISO timestamps, every value round-trips', () => {
  const csv = buildClientsCsv(CLIENTS);
  const rows = parseCsv(csv);
  assert.deepEqual(rows[0], CSV_HEADERS);
  assert.deepEqual(rows[0], ['Client Name', 'Status', 'Last Backup', 'File Backup OK', 'Image Backup OK', 'IP Address', 'UID']);
  assert.equal(rows.length, 1 + CLIENTS.length);
  for (const r of rows) assert.equal(r.length, 7, JSON.stringify(r));
  assert.deepEqual(rows[1], [NASTY, 'Online', '2026-12-01T15:59:14.000Z', 'Yes', 'No', '192.0.2.5', 'u-1']);
  assert.deepEqual(rows[2], [`'${CLIENTS[1].name}`, 'Offline', 'Never', 'No', 'No', 'N/A', 'N/A']);
  assert.deepEqual(rows[3].slice(5), ["'+1", "'@cmd"]);
  assert.ok(csv.includes('\r\n'), 'RFC 4180 record separator');
});

// ── Print view builder ──

test('print view: summary, date range and a row per client, with every value HTML-escaped', () => {
  const html = buildPrintHtml(CLIENTS, {
    totalClients: 3, activeClients: 1, successfulBackups: 2, failedBackups: 1, totalStorage: 2048, averageBackupSize: 200,
  }, { start: '2026-11-01', end: '2026-12-01' });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  assert.equal(doc.querySelector('h1').textContent, 'UrBackup Backup Report');
  assert.match(doc.body.textContent, /Date Range: 2026-11-01 to 2026-12-01/);
  const cards = Object.fromEntries([...doc.querySelectorAll('.summary-card')].map((c) => [c.querySelector('h3').textContent, c.querySelector('p').textContent]));
  assert.deepEqual(cards, {
    'Total Clients': '3', 'Clients with Successful Backups': '2', 'Clients with Failed Backups': '1',
    'Total Storage Used': '2.00 KB', 'Average Backup Size': '200.00 B', 'Active Clients': '1',
  });
  const rows = [...doc.querySelectorAll('tr')].slice(1);
  assert.equal(rows.length, 3);
  assert.deepEqual([...rows[0].querySelectorAll('td')].map((td) => td.textContent).filter((_, i) => i !== 2),
    [NASTY, 'Online', 'OK', 'Failed', '192.0.2.5', 'u-1']);
  // A hostile client name is text, not markup (stored XSS in the print window otherwise).
  assert.equal(doc.querySelector('img'), null);
  assert.equal(rows[2].querySelector('td').textContent, CLIENTS[2].name);
  assert.ok(!html.includes('<img'), 'no raw tag in the HTML');
});

test('date range: whole days in local time, both ends inclusive', () => {
  const range = { start: '2026-11-01', end: '2026-11-30' };
  assert.equal(inDateRange(new Date('2026-11-01T00:00:00').getTime(), range), true);
  assert.equal(inDateRange(new Date('2026-10-31T23:59:59').getTime(), range), false);
  assert.equal(inDateRange(new Date('2026-11-30T23:59:59').getTime(), range), true);
  assert.equal(inDateRange(new Date('2026-12-01T00:00:00').getTime(), range), false);
});

// ── The page ──

test('report page: client counts, storage, and backup statistics limited to the date range', async () => {
  const api = h.fakeApi(routes());
  await h.render(page());
  await h.waitFor(() => /Backup Reports/.test(h.text()), 'the report');
  assert.equal(cardValue('Total Clients'), '3');
  assert.equal(cardValue('Clients with Successful Backups'), '2', 'clients with a good file or image backup');
  assert.equal(cardValue('Clients with Failed Backups'), '1');
  assert.equal(cardValue('Active Clients'), '1');
  assert.equal(cardValue('Total Storage Used'), '5.00 MB');
  // Only the two backups inside the last 30 days: (100 + 300) / 2.
  assert.equal(cardValue('Average Backup Size'), '200.00 B');
  assert.equal(cardValue('Oldest Backup'), new Date(NOW - 5 * DAY).toLocaleDateString());
  assert.equal(cardValue('Newest Backup'), new Date(NOW - 2 * DAY).toLocaleDateString());
  assert.match(h.text(), /67%/, 'success rate 2 of 3');
  // The client list is whatever the (customer-scoped) clients API returned.
  assert.equal(api.find('GET', '/api/urbackup/clients').length, 1);
  for (const c of CLIENTS) assert.ok(h.byText(c.name, { selector: 'td' }), c.name);
  assert.equal(document.querySelector('img'), null, 'the hostile name renders as text on the page too');

  // Widening the range to 90 days brings the old backup in.
  const start = document.querySelectorAll('input[type="date"]')[0];
  await h.type(start, new Date(NOW - 90 * DAY).toISOString().slice(0, 10));
  await h.waitFor(() => cardValue('Average Backup Size') === '3.39 KB', 'the wider range');
  assert.equal(cardValue('Oldest Backup'), new Date(NOW - 60 * DAY).toLocaleDateString());

  // A range with no backups at all.
  const end = document.querySelectorAll('input[type="date"]')[1];
  await h.type(end, new Date(NOW - 80 * DAY).toISOString().slice(0, 10));
  await h.waitFor(() => cardValue('Average Backup Size') === '0 B', 'the empty range');
  assert.equal(cardValue('Oldest Backup'), 'N/A');
});

test('Export CSV downloads the parsed client rows as text/csv', async () => {
  h.fakeApi(routes());
  await h.render(page());
  await h.waitFor(() => h.button('Export CSV'), 'the report');
  let blob = null;
  let downloaded = null;
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const origClick = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (b) => { blob = b; return 'blob:report'; };
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function () { downloaded = this.download; };
  try {
    await h.click(h.button('Export CSV'));
    await h.waitFor(() => blob && downloaded, 'the download');
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    HTMLAnchorElement.prototype.click = origClick;
  }
  assert.match(downloaded, /^urbackup-report-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.match(blob.type, /^text\/csv/);
  const rows = parseCsv(await blob.text());
  assert.equal(rows.length, 4);
  for (const r of rows) assert.equal(r.length, 7);
  assert.equal(rows[1][0], NASTY);
  assert.equal(rows[1][2], '2026-12-01T15:59:14.000Z');
  assert.equal(rows[2][0], `'${CLIENTS[1].name}`);
});

test('Export PDF opens the print view, writes the escaped report and prints it', async () => {
  h.fakeApi(routes());
  await h.render(page());
  await h.waitFor(() => h.button('Export PDF'), 'the report');
  let written = '';
  let printed = 0;
  let closed = 0;
  const origOpen = window.open;
  window.open = () => ({ document: { write: (s) => { written += s; }, close: () => { closed++; } }, print: () => { printed++; } });
  try {
    await h.click(h.button('Export PDF'));
    await h.waitFor(() => printed, 'print()');
  } finally {
    window.open = origOpen;
  }
  assert.equal(closed, 1);
  const doc = new DOMParser().parseFromString(written, 'text/html');
  assert.equal(doc.querySelector('h1').textContent, 'UrBackup Backup Report');
  assert.equal(doc.querySelectorAll('tr').length, 1 + CLIENTS.length);
  assert.equal(doc.querySelector('img'), null);
  const cards = Object.fromEntries([...doc.querySelectorAll('.summary-card')].map((c) => [c.querySelector('h3').textContent, c.querySelector('p').textContent]));
  assert.equal(cards['Total Clients'], '3');
  assert.equal(cards['Average Backup Size'], '200.00 B');
  assert.match(doc.body.textContent, new RegExp(`Date Range: ${new Date(NOW - 30 * DAY).toISOString().slice(0, 10)} to`));
});
