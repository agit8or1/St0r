import { loginPath } from '../utils/returnPath';
import type {
  ClientRecoveryStatus, RecoveryReport, Drill, DrillRun, Canary, GeneratedCanary, Hypervisor,
} from '../types/recovery';
import type { NewSecurityException, SecurityReport } from '../types/security';
import type {
  AuthResponse,
  UrBackupServer,
  CreateServerRequest,
  Client,
  Activity,
  Backup,
  Status,
  Usage,
  Customer,
  CustomerClient,
  SystemMetrics,
  ServerLatency,
  StorageInfo,
  StorageLimit,
  StorageLimitStatus,
  ReplicationSettings,
  ReplicationTarget,
  ReplicationRun,
  ReplicationEvent,
  ReplicationAlertChannel,
  ReplicationTargetStatus,
} from '../types';

// Must match the filename the Linux installer route builds, so the instructions we
// show the user name the file they actually downloaded
export type InstallerProgress =
  | { phase: 'building' }
  | { phase: 'downloading'; received: number; total?: number };
export type InstallerProgressFn = (p: InstallerProgress) => void;

export function linuxInstallerFilename(clientId?: string, clientName?: string): string {
  const safeName = (clientName || '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64);
  return `urbackup-client-${safeName || clientId || 'linux'}.sh`;
}

interface RequestConfig {
  params?: Record<string, unknown>;
  data?: unknown;
}

// Shaped like the axios errors callers already read: err.response?.status / .data?.error
export interface RemoveClientResult {
  success: boolean;
  clientId: string;
  name: string;
  purge: { status: 'started' } | { status: 'running' } | { status: 'deferred'; reason: string };
}

export interface CustomerStateResult {
  success: boolean;
  changed: string[];
  failed: { name: string; error: string }[];
}

export class HttpError extends Error {
  constructor(message: string, public response?: { status: number; data: any }) {
    super(message);
    this.name = 'HttpError';
  }
}

const TIMEOUT_MS = 30000;

// Small fetch client for the JSON API under /api; resolves to { data } like axios did.
export interface TransportSecurityIssue { level: 'critical' | 'warning' | 'info'; code: string; message: string; remediation?: string }
export interface TransportSecurityReport {
  checkedAt: string;
  mode: 'https' | 'proxy' | 'development';
  publicUrl: string | null;
  httpsRequired: boolean;
  trustedProxies: string[];
  certificate: { target: string; validTo: string; daysLeft: number; selfSigned: boolean; trusted: boolean; fingerprint256: string } | null;
  issues: TransportSecurityIssue[];
}

// Counts sign-ins and sign-outs. A 401 for a request sent before the latest one says nothing about the
// current session: a check sent while signed out that answers after the user signed in must not sign
// the new session out again.
let sessionEpoch = 0;
export function startNewSession() { sessionEpoch++; }

class HttpClient {
  async request<T>(method: string, path: string, data?: unknown, config: RequestConfig = {}): Promise<{ data: T }> {
    const epoch = sessionEpoch;
    const url = new URL('/api' + path, window.location.origin);
    for (const [key, value] of Object.entries(config.params || {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const body = data !== undefined ? data : config.data;

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        credentials: 'include',
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === 'TimeoutError';
      throw new HttpError(timedOut ? `timeout of ${TIMEOUT_MS}ms exceeded` : 'Network Error');
    }

    const text = await response.text();
    let parsed: any = text;
    if (text) {
      try { parsed = JSON.parse(text); } catch { /* not JSON, keep the text */ }
    }

    if (!response.ok) {
      // 401: session gone. 403 PASSWORD_CHANGE_REQUIRED: the server refuses
      // everything until the forced password change is done, and the login page
      // is where that prompt lives — signing in again brings it back up.
      const mustChange = response.status === 403 && parsed?.code === 'PASSWORD_CHANGE_REQUIRED';
      if ((response.status === 401 || mustChange) && epoch === sessionEpoch && window.location.pathname !== '/login') {
        localStorage.removeItem('user');
        window.location.href = loginPath(window.location.pathname + window.location.search);
      }
      throw new HttpError(`Request failed with status code ${response.status}`,
                          { status: response.status, data: parsed });
    }
    return { data: parsed as T };
  }

  get<T = any>(path: string, config?: RequestConfig) { return this.request<T>('GET', path, undefined, config); }
  delete<T = any>(path: string, config?: RequestConfig) { return this.request<T>('DELETE', path, undefined, config); }
  post<T = any>(path: string, data?: unknown, config?: RequestConfig) { return this.request<T>('POST', path, data, config); }
  put<T = any>(path: string, data?: unknown, config?: RequestConfig) { return this.request<T>('PUT', path, data, config); }
  patch<T = any>(path: string, data?: unknown, config?: RequestConfig) { return this.request<T>('PATCH', path, data, config); }
}

/** The same client, for API modules kept outside ApiService (services/connect.ts). */
export const http = new HttpClient();

class ApiService {
  private api = http;

  // Auth
  async login(username: string, password: string): Promise<AuthResponse> {
    const response = await this.api.post<AuthResponse>('/auth/login', {
      username,
      password,
    });
    return response.data;
  }

  async validateToken(): Promise<boolean> {
    try {
      await this.api.get('/auth/validate');
      return true;
    } catch {
      return false;
    }
  }

  async logout(): Promise<void> {
    await this.api.post('/auth/logout');
  }

  // Servers
  async getServers(): Promise<UrBackupServer[]> {
    const response = await this.api.get<UrBackupServer[]>('/servers');
    return response.data;
  }

  async getServer(id: number): Promise<UrBackupServer> {
    const response = await this.api.get<UrBackupServer>(`/servers/${id}`);
    return response.data;
  }

  async createServer(data: CreateServerRequest): Promise<{ id: number }> {
    const response = await this.api.post<{ id: number }>('/servers', data);
    return response.data;
  }

  async updateServer(id: number, data: Partial<CreateServerRequest>): Promise<void> {
    await this.api.put(`/servers/${id}`, data);
  }

  async deleteServer(id: number): Promise<void> {
    await this.api.delete(`/servers/${id}`);
  }

  async testConnection(host: string, port: number, username: string, password: string) {
    const response = await this.api.post('/servers/test-connection', {
      host,
      port,
      username,
      password,
    });
    return response.data;
  }

  // UrBackup operations
  async getStatus(serverId?: number): Promise<Status> {
    const response = await this.api.get<Status>('/urbackup/status', {
      params: serverId ? { serverId } : undefined,
    });
    return response.data;
  }

  async getClients(serverId?: number): Promise<Client[]> {
    const response = await this.api.get<Client[]>('/urbackup/clients', {
      params: serverId ? { serverId } : undefined,
    });
    return response.data;
  }

  async getOnlineClients(serverId?: number): Promise<Client[]> {
    const response = await this.api.get<Client[]>('/urbackup/clients/online', {
      params: serverId ? { serverId } : undefined,
    });
    return response.data;
  }

  async getOfflineClients(serverId?: number): Promise<Client[]> {
    const response = await this.api.get<Client[]>('/urbackup/clients/offline', {
      params: serverId ? { serverId } : undefined,
    });
    return response.data;
  }

  async getFailedClients(serverId?: number): Promise<Client[]> {
    const response = await this.api.get<Client[]>('/urbackup/clients/failed', {
      params: serverId ? { serverId } : undefined,
    });
    return response.data;
  }

  async getActivities(serverId?: number): Promise<Activity[]> {
    const response = await this.api.get<Activity[]>('/urbackup/activities', {
      params: serverId ? { serverId } : undefined,
    });
    return response.data;
  }

  async getCurrentActivities(serverId?: number): Promise<Activity[]> {
    const response = await this.api.get<Activity[]>('/urbackup/activities/current', {
      params: serverId ? { serverId } : undefined,
    });
    return response.data;
  }

  async getBackups(clientId: string, serverId?: number): Promise<Backup[]> {
    const response = await this.api.get<Backup[]>(`/urbackup/clients/${clientId}/backups`, {
      params: serverId ? { serverId } : undefined,
    });
    return response.data;
  }

  async startBackup(
    clientName: string,
    backupType: 'file' | 'image',
    isIncremental: boolean,
    clientId?: string | number,
    serverId?: number
  ): Promise<void> {
    await this.api.post('/urbackup/backups/start', {
      clientName,
      clientId,
      backupType,
      isIncremental,
      serverId,
    });
  }

  async stopActivity(activityId: string, clientId?: string | number, serverId?: number): Promise<void> {
    await this.api.post(`/urbackup/activities/${activityId}/stop`, {
      clientId,
      serverId,
    });
  }

  async clearStaleJobs(serverId?: number): Promise<{ staleJobsFound: number; staleJobsStopped: number }> {
    const response = await this.api.post<{ staleJobsFound: number; staleJobsStopped: number }>(
      '/urbackup/activities/clear-stale',
      { serverId }
    );
    return response.data;
  }

  async getUsage(serverId?: number): Promise<Usage> {
    const response = await this.api.get<Usage>('/urbackup/usage', {
      params: serverId ? { serverId } : undefined,
    });
    return response.data;
  }

  async addClient(clientName: string, serverId?: number): Promise<{ success: boolean; clientName: string }> {
    const response = await this.api.post<{ success: boolean; clientName: string }>('/urbackup/clients', {
      clientName,
      serverId,
    });
    return response.data;
  }

  /**
   * Remove an endpoint and all of its backups. With deleteData (default) the
   * data is deleted now when that is safe; otherwise at UrBackup's nightly cleanup.
   */
  async removeClient(clientId: number | string, deleteData = true): Promise<RemoveClientResult> {
    const response = await this.api.delete<RemoveClientResult>(`/urbackup/clients/${clientId}`, {
      data: { deleteData },
    });
    return response.data;
  }

  async disableClient(clientId: number | string): Promise<{ success: boolean; changed: boolean }> {
    const response = await this.api.post(`/urbackup/clients/${clientId}/disable`);
    return response.data;
  }

  async enableClient(clientId: number | string): Promise<{ success: boolean; changed: boolean }> {
    const response = await this.api.post(`/urbackup/clients/${clientId}/enable`);
    return response.data;
  }

  async getClientAuthkey(clientId: number | string, serverId?: number): Promise<{ authkey: string; clientId: string }> {
    const response = await this.api.get<{ authkey: string; clientId: string }>(`/urbackup/clients/${clientId}/authkey`, {
      params: serverId ? { serverId } : undefined,
    });
    return response.data;
  }

  async updateClientName(clientId: number | string, newName: string, serverId?: number): Promise<{ success: boolean }> {
    const response = await this.api.patch<{ success: boolean }>(`/urbackup/clients/${clientId}/name`, {
      newName,
      serverId,
    });
    return response.data;
  }

  async regenerateClientKey(clientId: number | string, serverId?: number): Promise<{ success: boolean; authkey: string }> {
    const response = await this.api.post<{ success: boolean; authkey: string }>(`/urbackup/clients/${clientId}/regenerate-key`, {
      serverId,
    });
    return response.data;
  }

  getImageBackupConvertUrl(clientId: string | number, backupId: number): string {
    return `/api/urbackup/clients/${clientId}/image-backups/${backupId}/convert-download`;
  }

  async browseClientFilesystem(clientId: string, path: string = '/', backupId?: string) {
    const params: any = { path };
    if (backupId) params.backupId = backupId;
    const response = await this.api.get(`/urbackup/clients/${clientId}/browse`, { params });
    return response.data;
  }

  async deleteBackup(clientId: string | number, backupId: string | number, isImage: boolean): Promise<{ success: boolean }> {
    const response = await this.api.delete(`/urbackup/clients/${clientId}/backups/${backupId}`, { params: { image: isImage ? '1' : '0' } });
    return response.data;
  }

  async getJobLogs(clientId?: number, num = 50): Promise<{ logs: any[]; clients: any[] }> {
    const params: any = { num };
    if (clientId) params.clientId = clientId;
    const response = await this.api.get('/urbackup/job-logs', { params });
    return response.data;
  }

  async getJobLog(logId: number): Promise<{ clientname: string; entries: { severity: number; time: number; message: string }[] }> {
    const response = await this.api.get(`/urbackup/job-logs/${logId}`);
    return response.data;
  }

  async getBackupStats(days = 7): Promise<{ successful: number; failed: number; total: number; days: number }> {
    const response = await this.api.get('/urbackup/backup-stats', { params: { days } });
    return response.data;
  }

  async getStorageByCustomer(): Promise<{ id: number; name: string; company: string | null; client_count: number; file_bytes: number; image_bytes: number; total_bytes: number; clients: string[] }[]> {
    const response = await this.api.get('/urbackup/storage-by-customer');
    return response.data;
  }

  // Customers
  async getCustomers(): Promise<Customer[]> {
    const response = await this.api.get<Customer[]>('/customers');
    return response.data;
  }

  async getCustomer(id: number): Promise<Customer> {
    const response = await this.api.get<Customer>(`/customers/${id}`);
    return response.data;
  }

  async createCustomer(data: Partial<Customer>): Promise<Customer> {
    const response = await this.api.post<Customer>('/customers', data);
    return response.data;
  }

  async updateCustomer(id: number, data: Partial<Customer>): Promise<void> {
    await this.api.put(`/customers/${id}`, data);
  }

  async deleteCustomer(id: number): Promise<void> {
    await this.api.delete(`/customers/${id}`);
  }

  async disableCustomer(id: number): Promise<CustomerStateResult> {
    const response = await this.api.post<CustomerStateResult>(`/customers/${id}/disable`);
    return response.data;
  }

  async enableCustomer(id: number): Promise<CustomerStateResult> {
    const response = await this.api.post<CustomerStateResult>(`/customers/${id}/enable`);
    return response.data;
  }

  async getCustomerClients(customerId: number): Promise<CustomerClient[]> {
    const response = await this.api.get<CustomerClient[]>(`/customers/${customerId}/clients`);
    return response.data;
  }

  async addClientToCustomer(customerId: number, data: { server_id: number; client_name: string; client_id?: string; notes?: string }): Promise<CustomerClient> {
    const response = await this.api.post<CustomerClient>(`/customers/${customerId}/clients`, data);
    return response.data;
  }

  async removeClientFromCustomer(customerId: number, clientId: number): Promise<void> {
    await this.api.delete(`/customers/${customerId}/clients/${clientId}`);
  }

  /** Customer assignments of every endpoint on a server (only those the account can see). */
  async getClientCustomers(serverId: number): Promise<CustomerClient[]> {
    const response = await this.api.get<CustomerClient[]>(`/customers/by-client/${serverId}`);
    return response.data;
  }

  async getClientCustomer(serverId: number, clientName: string): Promise<CustomerClient | null> {
    const response = await this.api.get<CustomerClient | null>(`/customers/by-client/${serverId}/${clientName}`);
    return response.data;
  }

  // Client Settings
  async getClientSettings(clientId: string, serverId?: number): Promise<any> {
    const response = await this.api.get(`/client-settings/${clientId}`, {
      params: serverId ? { serverId } : undefined,
    });
    return response.data;
  }

  async updateClientSettings(clientId: string, settings: any, serverId?: number): Promise<void> {
    await this.api.put(`/client-settings/${clientId}`, settings, {
      params: serverId ? { serverId } : undefined,
    });
  }

  // System Monitoring
  async getSystemMetrics(): Promise<SystemMetrics> {
    const response = await this.api.get<SystemMetrics>('/system-update/metrics');
    return response.data;
  }

  async getTransportSecurity(refresh = false): Promise<TransportSecurityReport> {
    const response = await this.api.get<TransportSecurityReport>('/system-update/transport-security', {
      params: refresh ? { refresh: 1 } : undefined,
    });
    return response.data;
  }

  async getServerLatency(serverId: number): Promise<ServerLatency> {
    const response = await this.api.get<ServerLatency>(`/system/latency/${serverId}`);
    return response.data;
  }

  // Storage
  async getTotalStorage(): Promise<StorageInfo> {
    const response = await this.api.get<StorageInfo>('/storage/total');
    return response.data;
  }

  // Client Installers
  async getServerInfo(): Promise<{ serverIP: string; serverPort: string; serverUrl: string }> {
    const response = await this.api.get<{ serverIP: string; serverPort: string; serverUrl: string }>('/client-installer/server-info');
    return response.data;
  }

  // Downloads an installer, surfacing the backend's JSON error instead of saving it as a file.
  // UrBackup builds the installer before the first byte arrives, so `onProgress` reports
  // 'building' until the response starts, then the bytes received (total when known).
  private async downloadInstaller(path: string, filename: string, params: Record<string, string>, onProgress?: InstallerProgressFn): Promise<void> {
    const url = new URL(path, window.location.origin);
    for (const [key, value] of Object.entries(params)) {
      if (value) {
        url.searchParams.set(key, value);
      }
    }

    onProgress?.({ phase: 'building' });
    const response = await fetch(url.toString(), { credentials: 'include' });

    if (!response.ok) {
      let message = `Installer download failed (HTTP ${response.status})`;
      try {
        const body = await response.json();
        message = [body.error, body.detail, body.hint].filter(Boolean).join(' — ') || message;
      } catch {
        // non-JSON error body, keep the status-based message
      }
      throw new Error(message);
    }

    const total = Number(response.headers.get('content-length')) || undefined;
    let blob: Blob;
    if (response.body && onProgress) {
      const reader = response.body.getReader();
      const chunks: BlobPart[] = [];
      let received = 0;
      onProgress({ phase: 'downloading', received, total });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        onProgress({ phase: 'downloading', received, total });
      }
      blob = new Blob(chunks);
    } else {
      blob = await response.blob();
    }
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(objectUrl);
  }

  async downloadWindowsInstaller(authKey?: string, clientId?: string, onProgress?: InstallerProgressFn): Promise<void> {
    await this.downloadInstaller(
      '/api/client-installer/windows',
      `UrBackupClient-${clientId || 'windows'}.exe`,
      { authkey: authKey || '', clientid: clientId || '' },
      onProgress
    );
  }

  // The Windows client with the St0r Desktop UI (preview) alongside UrBackup's own tray.
  async downloadWindowsDesktopInstaller(clientId: string, onProgress?: InstallerProgressFn): Promise<void> {
    await this.downloadInstaller(
      '/api/client-installer/windows',
      `UrBackupClient-${clientId}-St0r-Desktop.exe`,
      { clientid: clientId, desktop: '1' },
      onProgress
    );
  }

  async downloadLinuxInstaller(authKey?: string, clientId?: string, clientName?: string, onProgress?: InstallerProgressFn): Promise<void> {
    await this.downloadInstaller(
      '/api/client-installer/linux',
      linuxInstallerFilename(clientId, clientName),
      { authkey: authKey || '', clientid: clientId || '' },
      onProgress
    );
  }

  // Replication
  async getReplicationSettings(): Promise<ReplicationSettings> {
    const response = await this.api.get<ReplicationSettings>('/replication/settings');
    return response.data;
  }

  async updateReplicationSettings(data: Partial<ReplicationSettings>): Promise<void> {
    await this.api.put('/replication/settings', data);
  }

  async getReplicationTargets(): Promise<ReplicationTarget[]> {
    const response = await this.api.get<ReplicationTarget[]>('/replication/targets');
    return response.data;
  }

  async createReplicationTarget(data: Partial<ReplicationTarget> & { ssh_private_key?: string; ssh_password?: string; target_db_dsn?: string }): Promise<ReplicationTarget> {
    const response = await this.api.post<ReplicationTarget>('/replication/targets', data);
    return response.data;
  }

  async updateReplicationTarget(id: string, data: Partial<ReplicationTarget> & { ssh_private_key?: string; ssh_password?: string; target_db_dsn?: string }): Promise<ReplicationTarget> {
    const response = await this.api.put<ReplicationTarget>(`/replication/targets/${id}`, data);
    return response.data;
  }

  async deleteReplicationTarget(id: string): Promise<void> {
    await this.api.delete(`/replication/targets/${id}`);
  }

  async testReplicationTarget(id: string): Promise<{ ok: boolean; checks: Record<string, { ok: boolean; message: string }> }> {
    const response = await this.api.post<{ ok: boolean; checks: Record<string, { ok: boolean; message: string }> }>(`/replication/targets/${id}/test`);
    return response.data;
  }

  async runReplicationTarget(id: string): Promise<{ runId: string }> {
    const response = await this.api.post<{ runId: string }>(`/replication/targets/${id}/run`);
    return response.data;
  }

  async getReplicationStatus(): Promise<ReplicationTargetStatus[]> {
    const response = await this.api.get<ReplicationTargetStatus[]>('/replication/status');
    return response.data;
  }

  async getReplicationRuns(targetId?: string, limit = 50): Promise<ReplicationRun[]> {
    const response = await this.api.get<ReplicationRun[]>('/replication/runs', {
      params: { ...(targetId ? { target_id: targetId } : {}), limit },
    });
    return response.data;
  }

  async getReplicationRun(id: string): Promise<ReplicationRun> {
    const response = await this.api.get<ReplicationRun>(`/replication/runs/${id}`);
    return response.data;
  }

  async getReplicationAlertChannels(): Promise<ReplicationAlertChannel[]> {
    const response = await this.api.get<ReplicationAlertChannel[]>('/replication/alerts/channels');
    return response.data;
  }

  async updateReplicationAlertChannels(channels: Partial<ReplicationAlertChannel>[]): Promise<ReplicationAlertChannel[]> {
    const response = await this.api.put<ReplicationAlertChannel[]>('/replication/alerts/channels', { channels });
    return response.data;
  }

  async deleteReplicationAlertChannel(id: string): Promise<void> {
    await this.api.delete(`/replication/alerts/channels/${id}`);
  }

  async getReplicationEvents(targetId?: string, limit = 50): Promise<ReplicationEvent[]> {
    const response = await this.api.get<ReplicationEvent[]>('/replication/events', {
      params: { ...(targetId ? { target_id: targetId } : {}), limit },
    });
    return response.data;
  }

  async getReplicationSetupInstructions(): Promise<{ steps: Array<{ title: string; description: string; commands: string[] }> }> {
    const response = await this.api.get('/replication/targets/setup-instructions');
    return response.data;
  }

  // Storage Limits
  async getStorageLimits(): Promise<StorageLimit[]> {
    const response = await this.api.get<StorageLimit[]>('/storage-limits');
    return response.data;
  }

  async upsertStorageLimit(clientName: string, limit: { limit_bytes: number; warn_threshold_pct?: number; critical_threshold_pct?: number }): Promise<StorageLimit> {
    const response = await this.api.put<StorageLimit>(`/storage-limits/${encodeURIComponent(clientName)}`, limit);
    return response.data;
  }

  async deleteStorageLimit(clientName: string): Promise<void> {
    await this.api.delete(`/storage-limits/${encodeURIComponent(clientName)}`);
  }

  async getStorageLimitStatuses(clients: { name: string; bytes_used: number }[]): Promise<StorageLimitStatus[]> {
    const response = await this.api.post<StorageLimitStatus[]>('/storage-limits/status', { clients });
    return response.data;
  }
}

export const api = new ApiService();

/** Recovery verification (scheduled restore drills). */
class RecoveryApi {
  private api = new HttpClient();
  async status() { return (await this.api.get<ClientRecoveryStatus[]>('/recovery/status')).data; }
  async report(client: string, days = 30) { return (await this.api.get<RecoveryReport>('/recovery/report', { params: { client, days } })).data; }
  async drills() { return (await this.api.get<Drill[]>('/recovery/drills')).data; }
  async createDrill(d: Partial<Drill>) { return (await this.api.post<{ id: string }>('/recovery/drills', d)).data; }
  async updateDrill(id: string, d: Partial<Drill>) { await this.api.put(`/recovery/drills/${id}`, d); }
  async deleteDrill(id: string) { await this.api.delete(`/recovery/drills/${id}`); }
  async runDrill(id: string) { return (await this.api.post<{ run_id: string }>(`/recovery/drills/${id}/run`)).data; }
  async runs(params: { drill_id?: string; client?: string; limit?: number } = {}) { return (await this.api.get<DrillRun[]>('/recovery/runs', { params })).data; }
  async run(id: string) { return (await this.api.get<DrillRun>(`/recovery/runs/${id}`)).data; }
  async canaries() { return (await this.api.get<Canary[]>('/recovery/canaries')).data; }
  async createCanary(c: { client_name: string; path: string; sha256: string; size_bytes?: number | null; note?: string }) { return (await this.api.post<{ id: string }>('/recovery/canaries', c)).data; }
  async generateCanary(c: { client_name: string; path: string; size_bytes?: number; note?: string }) { return (await this.api.post<GeneratedCanary>('/recovery/canaries/generate', c)).data; }
  async deleteCanary(id: string) { await this.api.delete(`/recovery/canaries/${id}`); }
  async hypervisors() { return (await this.api.get<Hypervisor[]>('/recovery/hypervisors')).data; }
  async createHypervisor(h: Record<string, unknown>) { return (await this.api.post<{ id: string }>('/recovery/hypervisors', h)).data; }
  async updateHypervisor(id: string, h: Record<string, unknown>) { await this.api.put(`/recovery/hypervisors/${id}`, h); }
  async deleteHypervisor(id: string) { await this.api.delete(`/recovery/hypervisors/${id}`); }
  async testHypervisor(id: string) { return (await this.api.post<{ ok: boolean; evidence?: string; checks: Array<{ check: string; ok: boolean; detail: string }> }>(`/recovery/hypervisors/${id}/test`)).data; }
  async options() { return (await this.api.get<{ replication_targets: Array<{ id: string; name: string; host: string; enabled: number }>; clients: string[] }>('/recovery/options')).data; }
}

export const recoveryApi = new RecoveryApi();

/** Alert rules + active alerts (Alerts page, issue #27). */
export type AlertRuleType = 'backup_failure' | 'client_offline' | 'storage_low' | 'backup_old';
export interface AlertRule {
  type: AlertRuleType;
  name: string;
  enabled: boolean;
  threshold: number | null;
  notifyEmail: boolean;
  notifyPushover: boolean;
  emailTo: string;
}
export interface ActiveAlert {
  key: string;
  type: AlertRuleType;
  severity: 'critical' | 'warning';
  message: string;
  clientName?: string;
  since: number | null;
}
class AlertsApi {
  private api = new HttpClient();
  async rules() { return (await this.api.get<AlertRule[]>('/alerts/rules')).data; }
  async updateRule(type: AlertRuleType, r: Partial<AlertRule>) { return (await this.api.put<AlertRule>(`/alerts/rules/${type}`, r)).data; }
  async testRule(type: AlertRuleType) { await this.api.post(`/alerts/rules/${type}/test`); }
  async active() { return (await this.api.get<ActiveAlert[]>('/alerts/active')).data; }
}
export const alertsApi = new AlertsApi();

export interface AuditEntry {
  id: number;
  created_at: string;
  user_id: number | null;
  username: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  details: Record<string, unknown> | null;
  ip_address: string | null;
}
export interface AuditFilter { q?: string; user?: string; action?: string; since?: string; until?: string; before?: number; limit?: number }
class AuditApi {
  private api = new HttpClient();
  async list(f: AuditFilter) {
    return (await this.api.get<{ entries: AuditEntry[]; nextBefore: number | null }>('/audit', { params: f as Record<string, unknown> })).data;
  }
  /** The same filters as a CSV download URL (the session cookie authenticates it). */
  exportUrl(f: AuditFilter) {
    const u = new URL('/api/audit/export.csv', window.location.origin);
    for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== '' && k !== 'before' && k !== 'limit') u.searchParams.set(k, String(v));
    return u.pathname + u.search;
  }
}
export const auditApi = new AuditApi();

class SecurityCenterApi {
  private api = new HttpClient();
  async report() { return (await this.api.get<SecurityReport>('/security-center')).data; }
  async recheck() { return (await this.api.post<SecurityReport>('/security-center/recheck')).data; }
  async addException(e: NewSecurityException) { await this.api.post('/security-center/exceptions', e); }
  async endException(id: string) { await this.api.delete(`/security-center/exceptions/${encodeURIComponent(id)}`); }
}
export const securityCenterApi = new SecurityCenterApi();
