import type { Client } from '../types';

/**
 * Builders for the Reports page exports (RPT-2): the CSV download and the printable HTML view.
 * Kept free of React so they can be tested directly.
 */

export interface ReportSummary {
  totalClients: number;
  activeClients: number;
  successfulBackups: number;
  failedBackups: number;
  totalStorage: number;
  averageBackupSize: number;
}

export interface DateRange {
  /** YYYY-MM-DD, local time, inclusive */
  start: string;
  /** YYYY-MM-DD, local time, inclusive (the whole day) */
  end: string;
}

/**
 * One CSV field (RFC 4180): quoted when it holds a comma, quote or line break, quotes doubled.
 * A value starting with = + - @ (or a tab/CR) is prefixed with ' so spreadsheets show it as
 * text instead of running it as a formula (CSV injection).
 */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: unknown[][]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

export const CSV_HEADERS = ['Client Name', 'Status', 'Last Backup', 'File Backup OK', 'Image Backup OK', 'IP Address', 'UID'];

/** Client rows for the CSV export. Timestamps are ISO 8601 (UTC): unambiguous and comma-free. */
export function buildClientsCsv(clients: Client[]): string {
  return toCsv([
    CSV_HEADERS,
    ...clients.map((c) => [
      c.name,
      c.online ? 'Online' : 'Offline',
      c.lastbackup ? new Date(c.lastbackup).toISOString() : 'Never',
      c.file_ok ? 'Yes' : 'No',
      c.image_ok ? 'Yes' : 'No',
      c.ip || 'N/A',
      c.uid || 'N/A',
    ]),
  ]);
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Whether a backup time (epoch ms) falls inside the report's date range (whole days, local time). */
export function inDateRange(timeMs: number, range: DateRange): boolean {
  const start = new Date(`${range.start}T00:00:00`).getTime();
  const end = new Date(`${range.end}T00:00:00`).getTime() + 24 * 60 * 60 * 1000;
  if (Number.isFinite(start) && timeMs < start) return false;
  if (Number.isFinite(end) && timeMs >= end) return false;
  return true;
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
}

/** The printable report (opened in a new window and printed to PDF). Every value is HTML-escaped. */
export function buildPrintHtml(clients: Client[], summary: ReportSummary | null, range: DateRange, now = new Date()): string {
  const card = (label: string, value: string | number) =>
    `<div class="summary-card"><h3>${escapeHtml(label)}</h3><p>${escapeHtml(value)}</p></div>`;
  return `<!DOCTYPE html>
<html>
<head>
  <title>UrBackup Report - ${escapeHtml(now.toLocaleDateString())}</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 40px; }
    h1 { color: #2563eb; }
    table { width: 100%; border-collapse: collapse; margin-top: 20px; }
    th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
    th { background-color: #2563eb; color: white; }
    tr:nth-child(even) { background-color: #f9fafb; }
    .summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; margin: 30px 0; }
    .summary-card { border: 1px solid #e5e7eb; padding: 15px; border-radius: 8px; }
    .summary-card h3 { margin: 0 0 10px 0; color: #6b7280; font-size: 14px; }
    .summary-card p { margin: 0; font-size: 24px; font-weight: bold; color: #111827; }
  </style>
</head>
<body>
  <h1>UrBackup Backup Report</h1>
  <p><strong>Generated:</strong> ${escapeHtml(now.toLocaleString())}</p>
  <p><strong>Date Range:</strong> ${escapeHtml(range.start)} to ${escapeHtml(range.end)}</p>
  <div class="summary">
    ${card('Total Clients', summary?.totalClients || 0)}
    ${card('Clients with Successful Backups', summary?.successfulBackups || 0)}
    ${card('Clients with Failed Backups', summary?.failedBackups || 0)}
    ${card('Total Storage Used', formatBytes(summary?.totalStorage || 0))}
    ${card('Average Backup Size', formatBytes(summary?.averageBackupSize || 0))}
    ${card('Active Clients', summary?.activeClients || 0)}
  </div>
  <h2>Client Details</h2>
  <table>
    <tr>
      <th>Client Name</th><th>Status</th><th>Last Backup</th><th>File Backup</th><th>Image Backup</th><th>IP Address</th><th>UID</th>
    </tr>
${clients.map((c) => `    <tr>
      <td>${c.name}</td>
      <td>${c.online ? 'Online' : 'Offline'}</td>
      <td>${escapeHtml(c.lastbackup ? new Date(c.lastbackup).toLocaleString() : 'Never')}</td>
      <td>${c.file_ok ? 'OK' : 'Failed'}</td>
      <td>${c.image_ok ? 'OK' : 'Failed'}</td>
      <td>${escapeHtml(c.ip || 'N/A')}</td>
      <td>${escapeHtml(c.uid || 'N/A')}</td>
    </tr>`).join('\n')}
  </table>
</body>
</html>`;
}
