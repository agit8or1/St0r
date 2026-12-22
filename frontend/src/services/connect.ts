// Agit8or Connect administration API (/api/connect, admin only). See docs/agit8or-connect.md.
import { http } from './api';

export interface ConnectStatus {
  requested: boolean; enabled: boolean; problems: string[]; installationId: string | null; killSwitch: boolean | null;
  publicUrl: string | null; extensions: Record<string, number[]>;
  kit: { sourceCommit: string; sdkVersion: string; catalogVersion: string; role: string | null; allowedPeers: string[] };
}
export interface Connection {
  id: string; name: string; role: 'initiator' | 'responder'; state: string; remoteInstallation: string | null;
  remoteApp: string; remoteDisplayName: string | null; remoteVersion: string | null; remoteBase: string | null;
  negotiated: Record<string, number>; inboundScopes: string[]; outboundScopes: string[]; requestedScopes: string[];
  peerRequestedScopes: string[]; proposedTenants: { id: string; name?: string }[] | null; sas: string | null;
  createdAt: number; approvedAt: number | null; lastTestAt: number | null; lastError: string | null; lastErrorAt: number | null;
  lastSuccessAt: number | null;
}
export interface Grant { remoteTenant: string; customerId: number; customerName: string; scopes: string[]; active: boolean }
export interface ConnectionDetail extends Connection {
  grants: Grant[]; keys: { kid: string; state: string; createdAt: number; retireAfter: number | null }[];
  receivedEvents: number; lastEventAt: number | null;
}
export interface DestinationPreview {
  host: string; port: number; discoveryUrl: string;
  addresses: { address: string; net: string; category: string; private: boolean; refused: boolean }[];
}
export interface DirectoryRow {
  id: string; label: string; review: string; action: string; lastLabel: string | null;
  customer: { id: number; name: string; active: boolean } | null; suggestions: { id: number; name: string }[];
}
export interface DirectoryInfo {
  checkedAt: number | null; counts: Record<string, number> | null; error: string | null; autoRename: boolean;
  exportSelected: number; selection: number[];
  links: { customerId: number; name: string; remoteId: string; active: boolean; authority: string }[];
}
export interface Decision { review: string; action: string; customer_id?: number }
export interface BackupStatus {
  routes: { out: string[]; in: string[] };
  outbox: { pending: number; sent: number; dead: number; lastSentAt: number | null };
  failed: { id: number; event_type: string; subject: string; attempts: number; last_error: string | null; created_at: number }[];
  incidents: { incident_id: string; asset_id: string; customer_id: number; condition: string; severity: string; state: string;
    opened_at: number; resolved_at: number | null; ticket_id: string | null; ticket_state: string | null }[];
  assets: { asset_id: string; client_id: number; customer_id: number; health_state: string | null }[];
}
export interface Routes { available: { out: string[]; in: string[] }; out: string[]; in: string[] }

const base = '/connect';
const id = (c: string) => `${base}/connections/${encodeURIComponent(c)}`;
const data = <T>(p: Promise<{ data: T }>) => p.then((r) => r.data);

export const connectApi = {
  status: () => data(http.get<ConnectStatus>(`${base}/status`)),
  reauth: (password: string, totpToken?: string) => data(http.post(`${base}/reauth`, { password, totpToken })),
  connections: () => data(http.get<{ connections: Connection[] }>(`${base}/connections`)).then((r) => r.connections),
  connection: (c: string) => data(http.get<ConnectionDetail>(id(c))),
  previewDestination: (b: string) => data(http.post<DestinationPreview>(`${base}/destination-preview`, { base: b })),
  createInvitation: (name: string) => data(http.post<{ code: string; expiresAt: number }>(`${base}/invitations`, { name })),
  pair: (input: { name: string; base: string; code: string; requestedScopes: string[]; destination: { addresses: { net: string; private?: boolean }[] } }) =>
    data(http.post<Connection>(`${base}/connections`, input)),
  poll: (c: string) => data(http.post<{ status: string }>(`${id(c)}/poll`)),
  approve: (c: string, body: unknown) => data(http.post<Connection>(`${id(c)}/approve`, body)),
  reject: (c: string) => data(http.post(`${id(c)}/reject`)),
  accept: (c: string, body: unknown) => data(http.post<Connection>(`${id(c)}/accept`, body)),
  setGrants: (c: string, grants: { remote_tenant: string; customer_id: number; scopes: string[] }[]) => data(http.put(`${id(c)}/grants`, { grants })),
  action: (c: string, a: 'test' | 'pause' | 'resume' | 'rotate' | 'disconnect' | 'revoke' | 'sync' | 'outbox/retry') => data(http.post<any>(`${id(c)}/${a}`)),
  directory: (c: string) => data(http.get<DirectoryInfo>(`${id(c)}/directory`)),
  previewDirectory: (c: string) => data(http.post<{ rows: DirectoryRow[]; counts: Record<string, number> }>(`${id(c)}/directory/preview`)),
  applyDirectory: (c: string, decisions: Decision[]) => data(http.post<{ results: { review: string; result: string; message?: string }[] }>(`${id(c)}/directory/apply`, { decisions })),
  setExport: (c: string, customerIds: number[]) => data(http.put(`${id(c)}/directory/export`, { customer_ids: customerIds })),
  setAutoRename: (c: string, enabled: boolean) => data(http.put(`${id(c)}/directory/auto-rename`, { enabled })),
  unlink: (c: string, customerId: number) => data(http.delete(`${id(c)}/directory/links/${customerId}`)),
  backupStatus: (c: string) => data(http.get<BackupStatus>(`${id(c)}/status`)),
  routes: (c: string) => data(http.get<Routes>(`${id(c)}/routes`)),
  setRoutes: (c: string, r: { out: string[]; in: string[] }) => data(http.put(`${id(c)}/routes`, r)),
  killSwitch: (engaged: boolean) => data(http.post(`${base}/kill-switch`, { engaged })),
  audit: () => data(http.get<{ entries: { seq: number; at: number; record: Record<string, unknown> }[] }>(`${base}/audit`)),
  verifyAudit: () => data(http.get<{ entries: number; firstBad: number | null }>(`${base}/audit/verify`)),
};

/** The API's error code and message, for showing on the page. */
export function connectError(err: unknown): { code: string; message: string } {
  const d = (err as any)?.response?.data;
  return { code: typeof d?.error === 'string' ? d.error : 'error', message: typeof d?.message === 'string' ? d.message : (err as Error)?.message ?? 'Request failed' };
}

export const when = (t: number | null | undefined) => (t ? new Date(t * 1000).toLocaleString() : '—');

/** Scopes St0r asks a peer for, and lets a peer have: what each one allows, in plain words. */
export const SCOPES: { id: string; label: string }[] = [
  { id: 'connection:read', label: 'See this connection and test it' },
  { id: 'customers:discover', label: 'Read the customer directory (only customers an administrator selects)' },
  { id: 'events:publish', label: 'Send events (backup alerts and health one way, ticket status the other)' },
];

export const STATE_LABELS: Record<string, string> = {
  awaiting_remote_approval: 'Waiting for the other side',
  awaiting_local_approval: 'Needs your approval', active: 'Connected', suspended: 'Paused', revoked: 'Disconnected', failed: 'Failed',
};
