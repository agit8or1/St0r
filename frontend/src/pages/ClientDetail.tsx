import { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  HardDrive,
  Play,
  Calendar,
  Database,
  Activity,
  Clock,
  CheckCircle,
  XCircle,
  MinusCircle,
  Loader2,
  FolderOpen,
  Settings,
  Download,
  Monitor,
  Server as ServerIcon,
  Apple,
  Eye,
  EyeOff,
  Trash2,
  Pause,
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { Loading } from '../components/Loading';
import { BackupSchedule } from '../components/BackupSchedule';
import { Tooltip } from '../components/Tooltip';
import { DeleteEndpointDialog, DisableEndpointDialog } from '../components/EndpointDialogs';
import { api, linuxInstallerFilename, type InstallerProgress } from '../services/api';
import type { Client, Backup } from '../types';
import { formatBytes, formatTimeAgo, formatTimestamp, formatDuration } from '../utils/format';
import { useAuth } from '../hooks/useAuth';

export function ClientDetail() {
  const { user } = useAuth();
  const isAdmin = !!user?.isAdmin;
  const { clientName } = useParams<{ clientName: string }>();
  const navigate = useNavigate();
  const [client, setClient] = useState<Client | null>(null);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [loading, setLoading] = useState(true);
  const [startingBackup, setStartingBackup] = useState<string | null>(null);
  // St0r Desktop opens the list of image backups directly.
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<'file' | 'image'>(searchParams.get('backups') === 'image' ? 'image' : 'file');
  const [view, setView] = useState<'overview' | 'schedule'>('overview');
  const [authKey, setAuthKey] = useState<string | null>(null);
  const [showAuthKey, setShowAuthKey] = useState(false);
  const [loadingAuthKey, setLoadingAuthKey] = useState(false);
  const [authKeyError, setAuthKeyError] = useState<string | null>(null);
  const [serverInfo, setServerInfo] = useState<{ serverIP: string; serverPort: string; serverUrl: string } | null>(null);
  const [backupMessage, setBackupMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [installerBuild, setInstallerBuild] = useState<{ platform: InstallerPlatform; progress: InstallerProgress } | null>(null);
  const [installerMessage, setInstallerMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [deletingBackupId, setDeletingBackupId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [selectedBackupIds, setSelectedBackupIds] = useState<Set<number>>(new Set());
  const [deletingSelected, setDeletingSelected] = useState(false);
  const [endpointDialog, setEndpointDialog] = useState<'delete' | 'toggle' | null>(null);
  const [endpointNotice, setEndpointNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadClientData = useCallback(async () => {
    try {
      const clients = await api.getClients();
      const foundClient = clients.find(c => c.name === clientName);
      setClient(foundClient || null);

      if (foundClient?.id) {
        const backupData = await api.getBackups(foundClient.id);

        // Handle different response formats
        if (Array.isArray(backupData)) {
          setBackups(backupData);
        } else if (backupData && typeof backupData === 'object') {
          // If it's an object, try to extract backup arrays
          const objData = backupData as any;
          const allBackups = [
            ...(objData.backups || []),
            ...(objData.file_backups || []),
            ...(objData.image_backups || []),
            ...(objData.file || []),  // API returns 'file' key
            ...(objData.image || [])  // API returns 'image' key
          ];
          setBackups(allBackups);
        } else {
          setBackups([]);
        }
      }
    } catch (err) {
      console.error('Failed to load client data:', err);
      setBackups([]);
    } finally {
      setLoading(false);
    }
  }, [clientName]);

  useEffect(() => {
    loadClientData();
    loadServerInfo();
  }, [loadClientData]);

  const reloadBackups = async (clientId: number) => {
    const backupData = await api.getBackups(clientId as any);
    const objData = backupData as any;
    const allBackups = [
      ...(objData.file || []),
      ...(objData.image || []),
    ];
    setBackups(allBackups);
  };

  const handleDeleteBackup = async (backupId: number, isImage: boolean) => {
    if (!client?.id) return;
    setDeletingBackupId(backupId);
    setConfirmDeleteId(null);
    try {
      await api.deleteBackup(client.id, backupId, isImage);
      await reloadBackups(Number(client.id));
      setSelectedBackupIds(prev => { const s = new Set(prev); s.delete(backupId); return s; });
      setBackupMessage({ type: 'success', text: 'Backup deleted successfully' });
      setTimeout(() => setBackupMessage(null), 4000);
    } catch (err: any) {
      setBackupMessage({ type: 'error', text: err?.response?.data?.error || 'Failed to delete backup' });
      setTimeout(() => setBackupMessage(null), 5000);
    } finally {
      setDeletingBackupId(null);
    }
  };

  const handleDeleteSelected = async () => {
    if (!client?.id || selectedBackupIds.size === 0) return;
    setDeletingSelected(true);
    setConfirmDeleteId(null);
    let failed = 0;
    for (const id of selectedBackupIds) {
      const backup = backups.find(b => Number(b.id) === id);
      if (!backup) continue;
      try {
        await api.deleteBackup(client.id, id, !!backup.image);
      } catch {
        failed++;
      }
    }
    await reloadBackups(Number(client.id));
    setSelectedBackupIds(new Set());
    setDeletingSelected(false);
    setBackupMessage({
      type: failed === 0 ? 'success' : 'error',
      text: failed === 0
        ? `Deleted ${selectedBackupIds.size} backup(s) successfully`
        : `${failed} backup(s) failed to delete`,
    });
    setTimeout(() => setBackupMessage(null), 4000);
  };

  const loadServerInfo = async () => {
    try {
      const info = await api.getServerInfo();
      setServerInfo(info);
    } catch (err) {
      console.error('Failed to load server info:', err);
    }
  };

  const loadAuthKey = async () => {
    if (!client?.id || authKey) return;

    setLoadingAuthKey(true);
    setAuthKeyError(null);
    try {
      const result = await api.getClientAuthkey(client.id);
      setAuthKey(result.authkey);
    } catch (err: any) {
      console.error('Failed to load auth key:', err);
      setAuthKeyError(err?.response?.data?.error || 'Failed to load the authentication key');
    } finally {
      setLoadingAuthKey(false);
    }
  };

  const handleDownloadInstaller = async (platform: InstallerPlatform) => {
    if (installerBuild) return;
    setInstallerMessage(null);
    const onProgress = (progress: InstallerProgress) => setInstallerBuild({ platform, progress });
    try {
      if (!client?.id) {
        setInstallerMessage({ type: 'error', text: 'Client ID not available.' });
        return;
      }

      // The backend resolves this endpoint's authkey itself and bakes it into the
      // installer, so nothing here needs to read the key — which is what lets a
      // read-only account install an agent on its own endpoint.
      if (platform === 'windows') {
        await api.downloadWindowsInstaller(undefined, client.id.toString(), onProgress);
        setInstallerMessage({
          type: 'success',
          text: `Installer downloaded. Run UrBackupClient-${client.id}.exe on the Windows computer as an administrator. It removes any UrBackup client already there, with its old settings, and installs this one.`,
        });
      } else if (platform === 'windows-desktop') {
        await api.downloadWindowsDesktopInstaller(client.id.toString(), onProgress);
        setInstallerMessage({
          type: 'success',
          text: `Installer downloaded. Run UrBackupClient-${client.id}-St0r-Desktop.exe on the Windows computer as an administrator. It adds the St0r Desktop UI, which opens when it is done and is on the desktop and in the Start menu. If this endpoint's UrBackup client is already there, it stays as it is; any other one is replaced. After a new installation, the client connects in about 3 minutes.`,
        });
      } else {
        await api.downloadLinuxInstaller(undefined, client.id.toString(), clientName, onProgress);
        setInstallerMessage({
          type: 'success',
          text: `Installer downloaded. Copy it to the Linux machine and run:  sudo sh ${linuxInstallerFilename(client.id.toString(), clientName)}`,
        });
      }
    } catch (error) {
      console.error('Failed to download with key:', error);
      setInstallerMessage({
        type: 'error',
        text: error instanceof Error ? error.message : 'Failed to prepare download. Please try again.',
      });
    } finally {
      setInstallerBuild(null);
    }
  };

  const handleStartBackup = async (type: 'file' | 'image', incremental: boolean) => {
    if (!clientName || !client) return;

    const backupKey = `${type}-${incremental ? 'incr' : 'full'}`;
    setStartingBackup(backupKey);

    try {
      // Try to use client.id if available, otherwise just use clientName
      const clientId = client.id || (client as any).clientid;
      console.log('Starting backup with:', { clientName, clientId, type, incremental });
      await api.startBackup(clientName, type, incremental, clientId);
      setBackupMessage({ type: 'success', text: `${incremental ? 'Incremental' : 'Full'} ${type} backup started successfully` });
      setTimeout(() => setBackupMessage(null), 5000);
    } catch (err: any) {
      console.error('Backup start error:', err);
      const errorMsg = err.response?.data?.error || err.message || 'Failed to start backup';
      setBackupMessage({ type: 'error', text: errorMsg });
    } finally {
      setStartingBackup(null);
    }
  };

  if (loading) {
    return (
      <Layout>
        <Loading />
      </Layout>
    );
  }

  if (!client) {
    return (
      <Layout>
        <div className="card text-center py-12">
          <p className="text-gray-600 dark:text-gray-400">Client not found</p>
          <button onClick={() => navigate('/clients')} className="btn btn-primary mt-4">
            Back to Clients
          </button>
        </div>
      </Layout>
    );
  }

  const fileBackups = backups.filter(b => !b.image);
  const imageBackups = backups.filter(b => b.image);
  const displayBackups = tab === 'file' ? fileBackups : imageBackups;

  return (
    <Layout>
      <div className="space-y-6">

        {/* Header */}
        <div className="flex max-lg:flex-wrap items-center gap-4">
          <button
            onClick={() => navigate('/clients')}
            className="btn btn-secondary flex items-center gap-2"
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
          <div className="flex-1">
            <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-3">
              <HardDrive className="h-8 w-8" />
              {client.name}
            </h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              {client.online ? (
                <span className="text-green-600 dark:text-green-400">● Online</span>
              ) : (
                <span className="text-gray-400 dark:text-gray-400">● Offline</span>
              )}
              {' • Last seen: '}
              {formatTimeAgo(client.lastseen || 0)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 justify-end">
            {isAdmin && (
              <Tooltip text={client.disabled ? 'Enable: resume backups' : 'Disable: stop new backups, keep existing ones'}>
                <button onClick={() => setEndpointDialog('toggle')} className="btn btn-secondary flex items-center gap-2">
                  {client.disabled ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                  {client.disabled ? 'Enable' : 'Disable'}
                </button>
              </Tooltip>
            )}
            {isAdmin && (
              <Tooltip text="Delete this endpoint and all of its backups">
                <button onClick={() => setEndpointDialog('delete')} className="btn btn-danger flex items-center gap-2">
                  <Trash2 className="h-4 w-4" />
                  Delete
                </button>
              </Tooltip>
            )}
            {isAdmin && (
              <Tooltip text="Configure backup settings for this endpoint">
                <button
                  onClick={() => navigate(`/clients/${encodeURIComponent(clientName!)}/settings`)}
                  className="btn btn-secondary flex items-center gap-2"
                >
                  <Settings className="h-4 w-4" />
                  Settings
                </button>
              </Tooltip>
            )}
            <Tooltip text="Browse files from backed-up snapshots">
              <button
                onClick={() => navigate(`/clients/${encodeURIComponent(clientName!)}/browse`)}
                className="btn btn-primary flex items-center gap-2"
              >
                <FolderOpen className="h-4 w-4" />
                Browse Files
              </button>
            </Tooltip>
          </div>
        </div>

        {endpointNotice && (
          <div className={`rounded-lg px-4 py-3 text-sm ${
            endpointNotice.type === 'success'
              ? 'bg-green-50 text-green-800 dark:bg-green-900/30 dark:text-green-300'
              : 'bg-red-50 text-red-800 dark:bg-red-900/30 dark:text-red-300'
          }`}>
            {endpointNotice.text}
          </div>
        )}
        {client.disabled && (
          <div className="flex items-start gap-3 rounded-lg border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/20 p-4">
            <Pause className="h-5 w-5 shrink-0 text-amber-700 dark:text-amber-300" />
            <div className="text-sm text-amber-800 dark:text-amber-200">
              <p className="font-semibold">
                {client.disabled_reason === 'customer' ? 'Disabled with its customer' : 'This endpoint is disabled'}
              </p>
              <p className="mt-1">
                No new backups run and it raises no alerts. Its existing backups are kept and can be browsed and restored.
                {isAdmin && ' Click Enable to resume backups.'}
              </p>
            </div>
          </div>
        )}

        {/* Download Client Software for THIS Client. Scoped per endpoint by the
            API, so anyone who can see this endpoint can install an agent on it —
            the installer carries only this endpoint's key. */}
        <div className="card bg-linear-to-r from-green-50 to-emerald-50 dark:from-green-900/20 dark:to-emerald-900/20">
          <div className="flex items-center gap-3 mb-4">
            <Download className="h-6 w-6 text-green-600 dark:text-green-400" />
            <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
              Download Client Software for {client.name}
            </h2>
          </div>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
            Install the UrBackup client on this computer with pre-configured authentication
          </p>

          {/* Auth Key Display — reading the raw key stays administrator-only;
              downloading a pre-configured installer does not need it. */}
          {client.id && isAdmin && (
            <div className="mb-4 p-3 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg">
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Authentication Key:</span>
                <button
                  onClick={() => {
                    if (!authKey) {
                      loadAuthKey();
                    }
                    setShowAuthKey(!showAuthKey);
                  }}
                  disabled={loadingAuthKey}
                  className="px-3 py-1 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white rounded-sm text-sm flex items-center gap-2"
                >
                  {loadingAuthKey ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Loading...
                    </>
                  ) : showAuthKey && authKey ? (
                    <>
                      <EyeOff className="h-3 w-3" />
                      Hide
                    </>
                  ) : (
                    <>
                      <Eye className="h-3 w-3" />
                      Show Key
                    </>
                  )}
                </button>
              </div>
              {authKeyError && (
                <p className="text-sm text-red-700 dark:text-red-300">{authKeyError}</p>
              )}
              {showAuthKey && authKey && (
                <code className="block px-3 py-2 bg-gray-50 dark:bg-gray-900 border border-gray-300 dark:border-gray-600 rounded-sm text-xs font-mono text-gray-900 dark:text-gray-100 break-all">
                  {authKey}
                </code>
              )}
            </div>
          )}

          {serverInfo && (
            <div className="mb-4 p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg">
              <p className="text-sm font-medium text-green-800 dark:text-green-200">
                ✅ Pre-configured for: <span className="font-mono">{serverInfo.serverUrl}</span>
              </p>
              <p className="text-xs text-green-700 dark:text-green-300 mt-1">
                <strong>Windows:</strong> Downloads a preconfigured .exe installer with all settings embedded (server, port, auth key, encryption).
                <br />
                <strong>Linux:</strong> Downloads a preconfigured self-extracting installer. Run it with <span className="font-mono">sudo sh &lt;file&gt;.sh</span> — it installs the client and writes the server, port, name and auth key for you.
                <br />
                <strong>Generated by UrBackup Server:</strong> Installers are created on-demand with your client's authentication key!
                <br />
                <strong>Replaces an existing client:</strong> both installers first remove any UrBackup client already on the computer, with its old name and key, so this endpoint's settings are the ones used.
              </p>
            </div>
          )}

          {installerBuild && <InstallerBuildStatus {...installerBuild} />}

          {installerMessage && (
            <div className={`mb-4 p-3 rounded-lg border ${
              installerMessage.type === 'success'
                ? 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-200'
                : 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
            }`}>
              <p className="text-sm wrap-break-word">{installerMessage.text}</p>
            </div>
          )}

          <div className="grid gap-3 md:grid-cols-3">
            <button
              onClick={() => handleDownloadInstaller('windows')}
              disabled={!!installerBuild}
              aria-busy={installerBuild?.platform === 'windows'}
              className="flex items-center gap-3 p-4 rounded-lg bg-white dark:bg-gray-800 border-2 border-green-500 dark:border-green-400 hover:bg-green-50 dark:hover:bg-green-900/20 disabled:hover:bg-white dark:disabled:hover:bg-gray-800 disabled:opacity-60 disabled:cursor-wait transition-colors group"
            >
              {installerBuild?.platform === 'windows'
                ? <Loader2 className="h-8 w-8 text-green-600 dark:text-green-400 animate-spin" />
                : <Monitor className="h-8 w-8 text-green-600 dark:text-green-400 group-hover:scale-110 transition-transform" />}
              <div className="text-left">
                <p className="font-semibold text-gray-900 dark:text-gray-100">Windows Client</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">Preconfigured .exe installer</p>
              </div>
            </button>
            <button
              onClick={() => handleDownloadInstaller('linux')}
              disabled={!!installerBuild}
              aria-busy={installerBuild?.platform === 'linux'}
              className="flex items-center gap-3 p-4 rounded-lg bg-white dark:bg-gray-800 border-2 border-green-500 dark:border-green-400 hover:bg-green-50 dark:hover:bg-green-900/20 disabled:hover:bg-white dark:disabled:hover:bg-gray-800 disabled:opacity-60 disabled:cursor-wait transition-colors group"
            >
              {installerBuild?.platform === 'linux'
                ? <Loader2 className="h-8 w-8 text-green-600 dark:text-green-400 animate-spin" />
                : <ServerIcon className="h-8 w-8 text-green-600 dark:text-green-400 group-hover:scale-110 transition-transform" />}
              <div className="text-left">
                <p className="font-semibold text-gray-900 dark:text-gray-100">Linux Client</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">Preconfigured installer script</p>
              </div>
            </button>
            <a
              href="https://www.urbackup.org/download.html#client_macos"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 p-4 rounded-lg bg-white dark:bg-gray-800 border-2 border-gray-300 dark:border-gray-700 hover:border-green-500 dark:hover:border-green-400 transition-colors group"
            >
              <Apple className="h-8 w-8 text-gray-600 dark:text-gray-400 group-hover:text-green-600 dark:group-hover:text-green-400 group-hover:scale-110 transition-all" />
              <div className="text-left">
                <p className="font-semibold text-gray-900 dark:text-gray-100">macOS</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">Manual config needed</p>
              </div>
            </a>
            <button
              onClick={() => handleDownloadInstaller('windows-desktop')}
              disabled={!!installerBuild}
              aria-busy={installerBuild?.platform === 'windows-desktop'}
              className="flex items-center gap-3 p-4 rounded-lg bg-white dark:bg-gray-800 border-2 border-gray-300 dark:border-gray-700 hover:border-green-500 dark:hover:border-green-400 disabled:opacity-60 disabled:cursor-wait transition-colors group"
            >
              {installerBuild?.platform === 'windows-desktop'
                ? <Loader2 className="h-8 w-8 text-green-600 dark:text-green-400 animate-spin" />
                : <Monitor className="h-8 w-8 text-gray-600 dark:text-gray-400 group-hover:text-green-600 dark:group-hover:text-green-400 group-hover:scale-110 transition-all" />}
              <div className="text-left">
                <p className="font-semibold text-gray-900 dark:text-gray-100">Windows + St0r Desktop</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">Preview: adds St0r's own app</p>
              </div>
            </button>
          </div>
        </div>

        {/* View Toggle */}
        <div className="flex gap-2">
          <button
            onClick={() => setView('overview')}
            className={`px-4 py-2 rounded-lg font-medium transition-colors ${
              view === 'overview'
                ? 'bg-primary-600 text-white'
                : 'bg-gray-200 text-gray-900 dark:bg-gray-700 dark:text-gray-100 hover:bg-gray-300 dark:hover:bg-gray-600'
            }`}
          >
            Overview
          </button>
          {isAdmin && (
          <button
            onClick={() => setView('schedule')}
            className={`px-4 py-2 rounded-lg font-medium transition-colors ${
              view === 'schedule'
                ? 'bg-primary-600 text-white'
                : 'bg-gray-200 text-gray-900 dark:bg-gray-700 dark:text-gray-100 hover:bg-gray-300 dark:hover:bg-gray-600'
            }`}
          >
            <Calendar className="h-4 w-4 inline mr-2" />
            Backup Schedule
          </button>
          )}
        </div>

        {/* Schedule View */}
        {view === 'schedule' && client.id && (
          <BackupSchedule clientId={client.id.toString()} clientName={client.name} />
        )}

        {/* Overview Content */}
        {view === 'overview' && (
          <>
            {/* Quick Stats */}
            <div className="grid gap-4 md:grid-cols-5">
          <div className="card">
            <div className="flex items-center gap-3">
              <Calendar className="h-8 w-8 text-blue-600" />
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Last File Backup</p>
                <p className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                  {formatTimeAgo(client.lastbackup || 0)}
                </p>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="flex items-center gap-3">
              <Database className="h-8 w-8 text-purple-600" />
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Last Image Backup</p>
                <p className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                  {formatTimeAgo(client.lastbackup_image || 0)}
                </p>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="flex items-center gap-3">
              {client.file_backups_disabled ? (
                <MinusCircle className="h-8 w-8 text-gray-400" />
              ) : client.file_ok ? (
                <CheckCircle className="h-8 w-8 text-green-600" />
              ) : (
                <XCircle className="h-8 w-8 text-red-600" />
              )}
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">File Backup Status</p>
                <p className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                  {client.file_backups_disabled ? 'Disabled' : client.file_ok ? 'OK' : 'Failed'}
                </p>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="flex items-center gap-3">
              {client.image_backups_disabled ? (
                <MinusCircle className="h-8 w-8 text-gray-400" />
              ) : !(client as any).lastbackup_image ? (
                <XCircle className="h-8 w-8 text-gray-400" />
              ) : client.image_ok ? (
                <CheckCircle className="h-8 w-8 text-green-600" />
              ) : (
                <XCircle className="h-8 w-8 text-red-600" />
              )}
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Image Backup Status</p>
                <p className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                  {client.image_backups_disabled ? 'Disabled' : !(client as any).lastbackup_image ? 'Never run' : client.image_ok ? 'OK' : 'Failed'}
                </p>
              </div>
            </div>
          </div>

          {!!(client.bytes_used_files || client.bytes_used_images) && (
            <div className="card">
              <div className="flex items-center gap-3">
                <HardDrive className="h-8 w-8 text-orange-600" />
                <div>
                  <p className="text-sm text-gray-600 dark:text-gray-400">Storage Used</p>
                  <p className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                    {formatBytes((client.bytes_used_files || 0) + (client.bytes_used_images || 0))}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Backup Controls */}
        {isAdmin && (
        <div className="card">
          <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100 mb-4">
            Start Backup
          </h2>
          {client?.no_backup_paths && (
            <div className="mb-4 rounded-lg border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/20 p-4">
              <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">No backup paths on client</p>
              <p className="text-sm text-amber-700 dark:text-amber-300 mt-1">
                File backups will fail until paths are configured. Open <strong>Backup Schedule → Folders to Back Up</strong> to push paths from the server, or add them on the client machine via the UrBackup tray icon. Image backups are unaffected.
              </p>
            </div>
          )}
          {backupMessage && (
            <div className={`mb-4 flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium ${
              backupMessage.type === 'success'
                ? 'bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-200 border border-green-200 dark:border-green-800'
                : 'bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200 border border-red-200 dark:border-red-800'
            }`}>
              {backupMessage.type === 'success'
                ? <CheckCircle className="h-4 w-4 shrink-0" />
                : <XCircle className="h-4 w-4 shrink-0" />}
              {backupMessage.text}
            </div>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <h3 className="font-medium text-gray-900 dark:text-gray-100">File Backups</h3>
              <div className="flex gap-2">
                <Tooltip text={client?.no_backup_paths ? 'Disabled — client has no backup paths configured' : 'Start a full file backup now — backs up all selected paths'} className="flex-1">
                  <button
                    onClick={() => handleStartBackup('file', false)}
                    disabled={!!startingBackup || !!client?.no_backup_paths || !!client?.disabled}
                    className="btn btn-primary w-full flex items-center justify-center gap-2"
                  >
                    {startingBackup === 'file-full' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Play className="h-4 w-4" />
                    )}
                    Full Backup
                  </button>
                </Tooltip>
                <Tooltip text={client?.no_backup_paths ? 'Disabled — client has no backup paths configured' : 'Start an incremental file backup — only backs up changed files'} className="flex-1">
                  <button
                    onClick={() => handleStartBackup('file', true)}
                    disabled={!!startingBackup || !!client?.no_backup_paths || !!client?.disabled}
                    className="btn btn-secondary w-full flex items-center justify-center gap-2"
                  >
                    {startingBackup === 'file-incr' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Activity className="h-4 w-4" />
                    )}
                    Incremental
                  </button>
                </Tooltip>
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="font-medium text-gray-900 dark:text-gray-100">Image Backups</h3>
              <div className="flex gap-2">
                <Tooltip text="Start a full disk image backup — captures the entire drive" className="flex-1">
                  <button
                    onClick={() => handleStartBackup('image', false)}
                    disabled={!!startingBackup || !!client?.disabled}
                    className="btn btn-primary w-full flex items-center justify-center gap-2"
                  >
                    {startingBackup === 'image-full' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Play className="h-4 w-4" />
                    )}
                    Full Image
                  </button>
                </Tooltip>
                <Tooltip text="Start an incremental image backup — only captures changed blocks" className="flex-1">
                  <button
                    onClick={() => handleStartBackup('image', true)}
                    disabled={!!startingBackup || !!client?.disabled}
                    className="btn btn-secondary w-full flex items-center justify-center gap-2"
                  >
                    {startingBackup === 'image-incr' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Activity className="h-4 w-4" />
                    )}
                    Incremental
                  </button>
                </Tooltip>
              </div>
            </div>
          </div>
        </div>
        )}

        {/* Backup History */}
        <div className="card">
          <div className="flex max-lg:flex-wrap items-center justify-between max-lg:gap-y-3 mb-4">
            <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
              Backup History
            </h2>
            <div className="flex items-center gap-2">
              {selectedBackupIds.size > 0 && (
                <button
                  onClick={handleDeleteSelected}
                  disabled={deletingSelected}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-sm bg-red-600 hover:bg-red-700 text-white text-sm font-medium disabled:opacity-50"
                >
                  {deletingSelected ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  Delete {selectedBackupIds.size} selected
                </button>
              )}
              <button
                onClick={() => { setTab('file'); setSelectedBackupIds(new Set()); }}
                className={`px-4 py-2 rounded-lg font-medium ${
                  tab === 'file'
                    ? 'bg-primary-600 text-white'
                    : 'bg-gray-200 text-gray-900 dark:bg-gray-700 dark:text-gray-100'
                }`}
              >
                File Backups ({fileBackups.length})
              </button>
              <button
                onClick={() => { setTab('image'); setSelectedBackupIds(new Set()); }}
                className={`px-4 py-2 rounded-lg font-medium ${
                  tab === 'image'
                    ? 'bg-primary-600 text-white'
                    : 'bg-gray-200 text-gray-900 dark:bg-gray-700 dark:text-gray-100'
                }`}
              >
                Image Backups ({imageBackups.length})
              </button>
            </div>
          </div>

          {displayBackups.length === 0 ? (
            <p className="text-center text-gray-600 dark:text-gray-400 py-8">
              No {tab} backups found
            </p>
          ) : (
            <div className="space-y-2">
              {/* Select all row */}
              {isAdmin && (
              <div className="flex items-center gap-3 px-4 py-1 text-xs text-gray-500 dark:text-gray-400">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded-sm border-gray-300 accent-primary-600"
                  checked={displayBackups.length > 0 && displayBackups.every(b => selectedBackupIds.has(Number(b.id)))}
                  onChange={e => {
                    if (e.target.checked) {
                      setSelectedBackupIds(new Set(displayBackups.map(b => Number(b.id))));
                    } else {
                      setSelectedBackupIds(new Set());
                    }
                  }}
                />
                <span>Select all</span>
              </div>
              )}
              {displayBackups.map((backup) => {
                const backupId = Number(backup.id);
                const isConfirming = confirmDeleteId === backupId;
                const isDeleting = deletingBackupId === backupId;
                const isSelected = selectedBackupIds.has(backupId);
                return (
                  <div
                    key={backup.id}
                    className={`flex items-center justify-between p-4 rounded-lg border transition-colors ${
                      isSelected
                        ? 'border-primary-400 bg-primary-50 dark:bg-primary-900/20 dark:border-primary-600'
                        : 'border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/50'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      {isAdmin && (
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded-sm border-gray-300 accent-primary-600"
                        checked={isSelected}
                        onChange={e => {
                          setSelectedBackupIds(prev => {
                            const s = new Set(prev);
                            if (e.target.checked) s.add(backupId); else s.delete(backupId);
                            return s;
                          });
                        }}
                      />
                      )}
                      <div className={`rounded-full p-2 ${
                        backup.incremental
                          ? 'bg-blue-100 dark:bg-blue-900'
                          : 'bg-green-100 dark:bg-green-900'
                      }`}>
                        <Database className={`h-5 w-5 ${
                          backup.incremental
                            ? 'text-blue-600 dark:text-blue-400'
                            : 'text-green-600 dark:text-green-400'
                        }`} />
                      </div>
                      <div>
                        <p className="font-medium text-gray-900 dark:text-gray-100">
                          {backup.incremental ? 'Incremental' : 'Full'} Backup
                        </p>
                        <p className="text-sm text-gray-600 dark:text-gray-400">
                          {formatTimestamp(backup.backuptime)}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="text-right">
                        <p className="font-medium text-gray-900 dark:text-gray-100">
                          {formatBytes(backup.size_bytes)}
                        </p>
                        <p className="text-sm text-gray-600 dark:text-gray-400 flex items-center gap-1 justify-end">
                          <Clock className="h-3 w-3" />
                          {backup.duration && !isNaN(backup.duration) ? formatDuration(backup.duration) : 'N/A'}
                        </p>
                      </div>
                      {isAdmin && (isConfirming ? (
                        <div className="flex items-center gap-1">
                          <span className="text-xs text-red-600 dark:text-red-400 font-medium">Delete?</span>
                          <button
                            onClick={() => handleDeleteBackup(backupId, !!backup.image)}
                            className="px-2 py-1 text-xs rounded-sm bg-red-600 text-white hover:bg-red-700"
                          >Yes</button>
                          <button
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 text-xs rounded-sm bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-300"
                          >No</button>
                        </div>
                      ) : (
                        <button
                          onClick={() => setConfirmDeleteId(backupId)}
                          disabled={isDeleting || deletingSelected}
                          className="flex items-center gap-1 px-2 py-1.5 rounded-sm text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/20 border border-red-200 dark:border-red-800 transition-colors disabled:opacity-50 text-xs font-medium"
                          title="Delete this backup"
                        >
                          {isDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                          Delete
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
          </>
        )}
      </div>
      {endpointDialog === 'delete' && (
        <DeleteEndpointDialog
          endpoint={{ id: client.id, name: client.name }}
          onClose={() => setEndpointDialog(null)}
          onDeleted={() => {}}
          notify={(type, text) => (type === 'success'
            ? navigate('/clients', { state: { notice: { type, text } } })
            : setEndpointNotice({ type, text }))}
        />
      )}
      {endpointDialog === 'toggle' && (
        <DisableEndpointDialog
          endpoint={{ id: client.id, name: client.name }}
          enable={!!client.disabled}
          onClose={() => setEndpointDialog(null)}
          onChanged={loadClientData}
          notify={(type, text) => setEndpointNotice({ type, text })}
        />
      )}
    </Layout>
  );
}

type InstallerPlatform = 'windows' | 'windows-desktop' | 'linux';

function formatMB(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

/** Shown while UrBackup builds the installer (which can take a while) and while it downloads. */
function InstallerBuildStatus({ platform, progress }: { platform: InstallerPlatform; progress: InstallerProgress }) {
  const name = platform === 'linux' ? 'Linux' : 'Windows';
  const pct = progress.phase === 'downloading' && progress.total
    ? Math.min(100, Math.round((progress.received / progress.total) * 100))
    : null;
  return (
    <div className="mb-4 p-4 rounded-lg border bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800" role="status" aria-live="polite">
      <div className="flex items-center gap-3">
        <Loader2 className="h-5 w-5 shrink-0 text-green-600 dark:text-green-400 animate-spin" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-green-800 dark:text-green-200">
            {progress.phase === 'building'
              ? `Building ${name} installer…`
              : `Downloading ${name} installer… ${formatMB(progress.received)}${progress.total ? ` of ${formatMB(progress.total)}` : ''}`}
          </p>
          <p className="text-xs text-green-700 dark:text-green-300">
            {progress.phase === 'building'
              ? 'UrBackup is packaging the installer with this endpoint\'s settings. This can take up to a minute.'
              : 'Your browser saves the file when the download finishes.'}
          </p>
        </div>
      </div>
      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-green-200 dark:bg-green-900/60">
        {pct === null ? (
          <div className="h-full w-1/3 rounded-full bg-green-600 dark:bg-green-400 animate-installer-indeterminate" />
        ) : (
          <div className="h-full rounded-full bg-green-600 dark:bg-green-400 transition-[width] duration-200" style={{ width: `${pct}%` }} />
        )}
      </div>
    </div>
  );
}
