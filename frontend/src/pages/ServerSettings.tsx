import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../services/api';
import { Tooltip } from '../components/Tooltip';
import { Layout } from '../components/Layout';
import {
  Copy as DocumentDuplicateIcon,
  RefreshCw as ArrowPathIcon,
  Trash2 as TrashIcon,
  CheckCircle as CheckCircleIcon,
  AlertTriangle as ExclamationTriangleIcon,
  Download as CloudArrowDownIcon,
  ShieldCheck as ShieldCheckIcon,
  Save as SaveIcon,
  Settings as SettingsIcon,
  Globe as GlobeIcon,
  ArrowLeft as ArrowLeftIcon,
  HardDrive as HardDriveIcon,
  Users as UsersIcon
} from 'lucide-react';

interface DbBackup {
  name: string;
  size: number;
  created: string;
  age: string;
}

interface ServerSettings {
  [key: string]: any;
}

interface CustomerStorage {
  id: number;
  name: string;
  company: string | null;
  client_count: number;
  file_bytes: number;
  image_bytes: number;
  total_bytes: number;
  clients: string[];
}

export default function ServerSettings() {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<'backup' | 'general' | 'internet' | 'storage'>('backup');
  const [storageData, setStorageData] = useState<CustomerStorage[]>([]);
  const [storageLoading, setStorageLoading] = useState(false);
  const [backups, setBackups] = useState<DbBackup[]>([]);
  const [loading, setLoading] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [deletingFilename, setDeletingFilename] = useState<string | null>(null);
  const [restoringFilename, setRestoringFilename] = useState<string | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadRestoring, setUploadRestoring] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null);

  // Settings state
  const [settings, setSettings] = useState<ServerSettings>({});
  const [originalSettings, setOriginalSettings] = useState<ServerSettings>({});
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [saveLoading, setSaveLoading] = useState(false);
  const [showSaveConfirm, setShowSaveConfirm] = useState(false);

  useEffect(() => {
    if (activeTab === 'backup') {
      loadBackups();
    } else if (activeTab === 'general' || activeTab === 'internet') {
      loadSettings();
    } else if (activeTab === 'storage') {
      loadStorageByCustomer();
    }
  }, [activeTab]);

  const loadStorageByCustomer = async () => {
    try {
      setStorageLoading(true);
      const data = await api.getStorageByCustomer();
      setStorageData(data);
    } catch (error: any) {
      setMessage({ type: 'error', text: `Failed to load storage data: ${error.message}` });
    } finally {
      setStorageLoading(false);
    }
  };

  const formatBytes = (bytes: number): string => {
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
  };

  const loadSettings = async () => {
    try {
      setSettingsLoading(true);
      const response = await fetch('/api/server-settings', {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        }
      });
      const data = await response.json();

      if (response.ok) {
        setSettings(data);
        setOriginalSettings(data);
      } else {
        setMessage({ type: 'error', text: data.error || 'Failed to load settings' });
      }
    } catch (error: any) {
      setMessage({ type: 'error', text: `Failed to load settings: ${error.message}` });
    } finally {
      setSettingsLoading(false);
    }
  };

  const saveSettings = async () => {
    try {
      setSaveLoading(true);

      // Only send changed settings
      const changedSettings: ServerSettings = {};
      for (const key in settings) {
        if (settings[key] !== originalSettings[key]) {
          changedSettings[key] = settings[key];
        }
      }

      if (Object.keys(changedSettings).length === 0) {
        setMessage({ type: 'error', text: 'No settings were changed' });
        return;
      }

      const response = await fetch('/api/server-settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        },
        body: JSON.stringify(changedSettings)
      });

      const data = await response.json();

      if (data.success) {
        setMessage({
          type: 'success',
          text: `Settings saved successfully! ${Object.keys(changedSettings).length} settings updated.`
        });
        setOriginalSettings(settings);
      } else {
        setMessage({ type: 'error', text: data.error || 'Failed to save settings' });
      }
    } catch (error: any) {
      setMessage({ type: 'error', text: `Failed to save settings: ${error.message}` });
    } finally {
      setSaveLoading(false);
    }
  };

  const updateSetting = (key: string, value: any) => {
    setSettings(prev => ({ ...prev, [key]: value }));
  };

  const hasChanges = () => {
    return JSON.stringify(settings) !== JSON.stringify(originalSettings);
  };

  const loadBackups = async () => {
    try {
      setLoading(true);
      const response = await fetch('/api/database-backup/list', {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` }
      });
      const data = await response.json();
      if (data.success) {
        setBackups(data.backups);
      }
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message });
    } finally {
      setLoading(false);
    }
  };

  const createBackup = async () => {
    try {
      setCreatingBackup(true);
      const response = await fetch('/api/database-backup/create', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` }
      });
      const data = await response.json();
      if (data.success) {
        setMessage({ type: 'success', text: 'Backup created successfully' });
        loadBackups();
      } else {
        setMessage({ type: 'error', text: data.error || 'Failed to create backup' });
      }
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message });
    } finally {
      setCreatingBackup(false);
    }
  };

  const deleteBackup = async (filename: string) => {
    setDeletingFilename(filename);
  };

  const confirmDeleteBackup = async () => {
    if (!deletingFilename) return;
    try {
      setLoading(true);
      const response = await fetch(`/api/database-backup/${encodeURIComponent(deletingFilename)}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` }
      });
      const data = await response.json();
      if (data.success) {
        setMessage({ type: 'success', text: 'Backup deleted' });
        setDeletingFilename(null);
        loadBackups();
      } else {
        setMessage({ type: 'error', text: data.error || 'Failed to delete backup' });
      }
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message });
    } finally {
      setLoading(false);
    }
  };

  const downloadBackup = (filename: string) => {
    const a = document.createElement('a');
    a.href = `/api/database-backup/${encodeURIComponent(filename)}/download`;
    a.download = filename;
    // Include auth token via header not possible with anchor — use window.open with token in URL would expose it.
    // Instead fetch as blob.
    setLoading(true);
    fetch(`/api/database-backup/${encodeURIComponent(filename)}/download`, {
      headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` }
    }).then(r => r.blob()).then(blob => {
      const url = URL.createObjectURL(blob);
      a.href = url;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }).catch(e => setMessage({ type: 'error', text: `Download failed: ${e.message}` }))
      .finally(() => setLoading(false));
  };

  const confirmRestoreBackup = async () => {
    if (!restoringFilename) return;
    try {
      setLoading(true);
      const response = await fetch(`/api/database-backup/${encodeURIComponent(restoringFilename)}/restore`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` }
      });
      const data = await response.json();
      if (data.success) {
        setMessage({ type: 'success', text: 'Database restored successfully. You may need to log in again.' });
        setRestoringFilename(null);
      } else {
        setMessage({ type: 'error', text: data.error || 'Restore failed' });
      }
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message });
    } finally {
      setLoading(false);
    }
  };

  const handleUploadRestore = async () => {
    if (!uploadFile) return;
    try {
      setUploadRestoring(true);
      const form = new FormData();
      form.append('backup', uploadFile);
      const response = await fetch('/api/database-backup/upload-restore', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` },
        body: form
      });
      const data = await response.json();
      if (data.success) {
        setMessage({ type: 'success', text: `Backup restored successfully. You may need to log in again.` });
        setUploadFile(null);
        loadBackups();
      } else {
        setMessage({ type: 'error', text: data.error || 'Upload restore failed' });
      }
    } catch (error: any) {
      setMessage({ type: 'error', text: error.message });
    } finally {
      setUploadRestoring(false);
    }
  };

  // Render setting field based on type
  const renderSettingField = (key: string, value: any, label: string, description?: string, type: 'text' | 'number' | 'boolean' | 'select' = 'text', options?: string[]) => {
    if (type === 'boolean') {
      return (
        <div className="flex items-start">
          <div className="flex items-center h-5">
            <Tooltip text={description || label} position="bottom">
              <input
                id={key}
                type="checkbox"
                checked={value === true || value === 'true'}
                onChange={(e) => updateSetting(key, e.target.checked)}
                className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 dark:border-gray-600 rounded-sm"
              />
            </Tooltip>
          </div>
          <div className="ml-3 text-sm">
            <Tooltip text={description || label} position="bottom">
              <label htmlFor={key} className="font-medium text-gray-700 dark:text-gray-300">{label}</label>
            </Tooltip>
            {description && <p className="text-gray-500 dark:text-gray-400 text-xs mt-1">{description}</p>}
          </div>
        </div>
      );
    }

    if (type === 'select' && options) {
      return (
        <div>
          <Tooltip text={description || label} position="bottom">
            <label htmlFor={key} className="block text-sm font-medium text-gray-700 dark:text-gray-300">{label}</label>
          </Tooltip>
          {description && <p className="text-gray-500 dark:text-gray-400 text-xs mb-1">{description}</p>}
          <Tooltip text={description || label} position="bottom">
            <select
              id={key}
              value={value || ''}
              onChange={(e) => updateSetting(key, e.target.value)}
              className="mt-1 block w-full border border-gray-300 dark:border-gray-600 rounded-md shadow-xs py-2 px-3 bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-hidden focus:ring-blue-500 focus:border-blue-500 sm:text-sm"
            >
              {options.map(opt => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
          </Tooltip>
        </div>
      );
    }

    return (
      <div>
        <Tooltip text={description || label} position="bottom">
          <label htmlFor={key} className="block text-sm font-medium text-gray-700 dark:text-gray-300">{label}</label>
        </Tooltip>
        {description && <p className="text-gray-500 dark:text-gray-400 text-xs mb-1">{description}</p>}
        <Tooltip text={description || label} position="bottom">
          <input
            id={key}
            type={type}
            value={value !== null && value !== undefined ? value : ''}
            onChange={(e) => updateSetting(key, type === 'number' ? parseInt(e.target.value) || 0 : e.target.value)}
            className="mt-1 block w-full border border-gray-300 dark:border-gray-600 rounded-md shadow-xs py-2 px-3 bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:outline-hidden focus:ring-blue-500 focus:border-blue-500 sm:text-sm"
          />
        </Tooltip>
      </div>
    );
  };

  return (
    <Layout>
    <div className="space-y-6">
      {/* Header with Back Button */}
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-4">
          <Tooltip text="Return to the previous page">
            <button
              onClick={() => navigate(-1)}
              className="inline-flex items-center px-3 py-2 border border-gray-300 dark:border-gray-600 shadow-xs text-sm font-medium rounded-md text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
            >
              <ArrowLeftIcon className="h-4 w-4 mr-2" />
              Back
            </button>
          </Tooltip>
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">UrBackup Server Settings</h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              Manage and backup your UrBackup server configuration
            </p>
          </div>
        </div>
      </div>

      {/* Alert Messages */}
      {message && (
        <div className={`rounded-md p-4 ${message.type === 'success' ? 'bg-green-50 dark:bg-green-900/20' : 'bg-red-50 dark:bg-red-900/20'}`}>
          <div className="flex">
            <div className="shrink-0">
              {message.type === 'success' ? (
                <CheckCircleIcon className="h-5 w-5 text-green-400" />
              ) : (
                <ExclamationTriangleIcon className="h-5 w-5 text-red-400" />
              )}
            </div>
            <div className="ml-3">
              <p className={`text-sm font-medium ${message.type === 'success' ? 'text-green-800 dark:text-green-200' : 'text-red-800 dark:text-red-200'}`}>
                {message.text}
              </p>
            </div>
            <div className="ml-auto pl-3">
              <div className="-mx-1.5 -my-1.5">
                <button
                  onClick={() => setMessage(null)}
                  className={`inline-flex rounded-md p-1.5 ${message.type === 'success' ? 'text-green-500 hover:bg-green-100 dark:hover:bg-green-800' : 'text-red-500 hover:bg-red-100 dark:hover:bg-red-800'}`}
                >
                  <span className="sr-only">Dismiss</span>
                  <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="border-b border-gray-200 dark:border-gray-700">
        <nav className="-mb-px flex space-x-8 max-lg:overflow-x-auto max-lg:overflow-y-hidden max-lg:whitespace-nowrap">
          <Tooltip text="Create and restore snapshots of all UrBackup server settings">
            <button
              onClick={() => setActiveTab('backup')}
              className={`${
                activeTab === 'backup'
                  ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300'
              } whitespace-nowrap border-b-2 py-4 px-1 text-sm font-medium flex items-center`}
            >
              <ShieldCheckIcon className="h-5 w-5 mr-2" />
              Configuration Backup
            </button>
          </Tooltip>
          <Tooltip text="Storage paths, performance limits, client management, and maintenance windows">
            <button
              onClick={() => setActiveTab('general')}
              className={`${
                activeTab === 'general'
                  ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300'
              } whitespace-nowrap border-b-2 py-4 px-1 text-sm font-medium flex items-center`}
            >
              <SettingsIcon className="h-5 w-5 mr-2" />
              General Settings
            </button>
          </Tooltip>
          <Tooltip text="Configure the FQDN and port for remote clients connecting over the internet">
            <button
              onClick={() => setActiveTab('internet')}
              className={`${
                activeTab === 'internet'
                  ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300'
              } whitespace-nowrap border-b-2 py-4 px-1 text-sm font-medium flex items-center`}
            >
              <GlobeIcon className="h-5 w-5 mr-2" />
              Internet Mode
            </button>
          </Tooltip>
          <Tooltip text="View backup storage usage broken down by customer">
            <button
              onClick={() => setActiveTab('storage')}
              className={`${
                activeTab === 'storage'
                  ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300'
              } whitespace-nowrap border-b-2 py-4 px-1 text-sm font-medium flex items-center`}
            >
              <HardDriveIcon className="h-5 w-5 mr-2" />
              Storage by Customer
            </button>
          </Tooltip>
        </nav>
      </div>

      {/* Configuration Backup Tab */}
      {activeTab === 'backup' && (
        <div className="space-y-6">
          {/* Warning Banner */}
          <div className="rounded-md bg-yellow-50 dark:bg-yellow-900/20 p-4">
            <div className="flex">
              <div className="shrink-0">
                <ExclamationTriangleIcon className="h-5 w-5 text-yellow-400" />
              </div>
              <div className="ml-3">
                <h3 className="text-sm font-medium text-yellow-800 dark:text-yellow-200">
                  Important: Always Backup Before Making Changes
                </h3>
                <div className="mt-2 text-sm text-yellow-700 dark:text-yellow-300">
                  <p>
                    Creating a backup saves all current UrBackup server settings. You can restore from any backup if something goes wrong.
                    Database corruption can occur - always keep recent backups!
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Create Backup */}
          <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg p-6 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-medium text-gray-900 dark:text-white">Create New Backup</h2>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                Saves a compressed MySQL dump of the St0r database. Auto-named with current date and time.
              </p>
            </div>
            <Tooltip text="Create a database backup now — auto-named with date and time">
              <button
                onClick={createBackup}
                disabled={creatingBackup}
                className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-xs text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {creatingBackup ? (
                  <><ArrowPathIcon className="h-5 w-5 mr-2 animate-spin" />Creating...</>
                ) : (
                  <><CloudArrowDownIcon className="h-5 w-5 mr-2" />Create Backup</>
                )}
              </button>
            </Tooltip>
          </div>

          {/* Backups List */}
          <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg">
            <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-medium text-gray-900 dark:text-white">Saved Backups</h2>
                <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                  {backups.length} backup{backups.length !== 1 ? 's' : ''} — stored in /opt/urbackup-gui/backups/
                </p>
              </div>
              <button onClick={loadBackups} disabled={loading} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
                <ArrowPathIcon className={`h-5 w-5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="divide-y divide-gray-200 dark:divide-gray-700">
              {loading && backups.length === 0 ? (
                <div className="px-6 py-8 text-center">
                  <ArrowPathIcon className="h-8 w-8 mx-auto text-gray-400 animate-spin" />
                </div>
              ) : backups.length === 0 ? (
                <div className="px-6 py-8 text-center">
                  <DocumentDuplicateIcon className="h-12 w-12 mx-auto text-gray-400" />
                  <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">No backups yet.</p>
                </div>
              ) : (
                backups.map((backup) => {
                  const sizeKb = (backup.size / 1024).toFixed(1);
                  const sizeMb = (backup.size / (1024 * 1024)).toFixed(1);
                  const sizeLabel = backup.size >= 1024 * 1024 ? `${sizeMb} MB` : `${sizeKb} KB`;
                  return (
                    <div key={backup.name} className="px-6 py-4 hover:bg-gray-50 dark:hover:bg-gray-700/50 flex max-lg:flex-wrap items-center justify-between max-lg:gap-y-2">
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <p className="text-sm font-medium text-gray-900 dark:text-white">
                          {new Date(backup.created).toLocaleString()}
                        </p>
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                          {backup.name} &middot; {sizeLabel} &middot; {backup.age}
                        </p>
                      </div>
                      <div className="flex items-center space-x-2">
                        <Tooltip text="Download this backup file">
                          <button
                            onClick={() => downloadBackup(backup.name)}
                            className="inline-flex items-center px-3 py-1.5 border border-gray-300 dark:border-gray-600 text-xs font-medium rounded-sm text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600"
                          >
                            <CloudArrowDownIcon className="h-4 w-4 mr-1" />
                            Download
                          </button>
                        </Tooltip>
                        <Tooltip text="Restore database from this backup">
                          <button
                            onClick={() => setRestoringFilename(backup.name)}
                            className="inline-flex items-center px-3 py-1.5 border border-transparent text-xs font-medium rounded-sm text-white bg-blue-600 hover:bg-blue-700"
                          >
                            <ArrowPathIcon className="h-4 w-4 mr-1" />
                            Restore
                          </button>
                        </Tooltip>
                        <Tooltip text="Permanently delete this backup file">
                          <button
                            onClick={() => deleteBackup(backup.name)}
                            className="inline-flex items-center px-3 py-1.5 border border-transparent text-xs font-medium rounded-sm text-white bg-red-600 hover:bg-red-700"
                          >
                            <TrashIcon className="h-4 w-4" />
                          </button>
                        </Tooltip>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Upload & Restore */}
          <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg p-6">
            <h2 className="text-lg font-medium text-gray-900 dark:text-white mb-1">Upload &amp; Restore</h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
              Upload a <code className="text-xs bg-gray-100 dark:bg-gray-700 px-1 py-0.5 rounded-sm">.sql.gz</code> or <code className="text-xs bg-gray-100 dark:bg-gray-700 px-1 py-0.5 rounded-sm">.sql</code> backup file from your computer to restore the database.
            </p>
            <div className="flex items-center space-x-3">
              <label className="flex-1">
                <input
                  type="file"
                  accept=".sql,.gz,.sql.gz"
                  onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                  className="block w-full text-sm text-gray-500 dark:text-gray-400 file:mr-3 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-medium file:bg-blue-50 file:text-blue-700 dark:file:bg-blue-900/30 dark:file:text-blue-300 hover:file:bg-blue-100 dark:hover:file:bg-blue-900/50"
                />
              </label>
              <button
                onClick={handleUploadRestore}
                disabled={!uploadFile || uploadRestoring}
                className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-xs text-white bg-orange-600 hover:bg-orange-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {uploadRestoring ? (
                  <><ArrowPathIcon className="h-4 w-4 mr-2 animate-spin" />Restoring...</>
                ) : (
                  <><ArrowPathIcon className="h-4 w-4 mr-2" />Restore</>
                )}
              </button>
            </div>
            {uploadFile && (
              <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                Selected: {uploadFile.name} ({(uploadFile.size / 1024).toFixed(1)} KB)
              </p>
            )}
          </div>
        </div>
      )}

      {/* General Settings Tab */}
      {activeTab === 'general' && (
        <div className="space-y-6">
          {settingsLoading ? (
            <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg p-12 text-center">
              <ArrowPathIcon className="h-12 w-12 mx-auto text-gray-400 animate-spin" />
              <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">Loading settings...</p>
            </div>
          ) : (
            <>
              {/* Save Button Bar */}
              {hasChanges() && (
                <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center">
                      <ExclamationTriangleIcon className="h-5 w-5 text-blue-600 dark:text-blue-400 mr-3" />
                      <span className="text-sm font-medium text-blue-900 dark:text-blue-200">
                        You have unsaved changes
                      </span>
                    </div>
                    <div className="flex space-x-3">
                      <Tooltip text="Revert all fields back to their last saved values">
                        <button
                          onClick={() => {
                            setSettings(originalSettings);
                            setMessage({ type: 'success', text: 'Changes discarded' });
                          }}
                          className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600"
                        >
                          Discard Changes
                        </button>
                      </Tooltip>
                      <Tooltip text="Write all modified settings to the UrBackup server">
                        <button
                          onClick={() => setShowSaveConfirm(true)}
                          disabled={saveLoading}
                          className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-xs text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {saveLoading ? (
                            <>
                              <ArrowPathIcon className="h-5 w-5 mr-2 animate-spin" />
                              Saving...
                            </>
                          ) : (
                            <>
                              <SaveIcon className="h-5 w-5 mr-2" />
                              Save Settings
                            </>
                          )}
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                </div>
              )}

              {/* Backup Settings */}
              <div className="bg-white dark:bg-gray-800 shadow-xs rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                <div className="px-6 py-4 bg-gray-50 dark:bg-gray-900/50 border-b border-gray-200 dark:border-gray-700">
                  <h2 className="text-base font-semibold text-gray-900 dark:text-white">Backup Storage</h2>
                  <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">Configure backup storage locations</p>
                </div>
                <div className="px-6 py-5 space-y-5">
                  {renderSettingField('backupfolder', settings.backupfolder, 'Backup Folder', 'Path where backups are stored', 'text')}
                  {renderSettingField('use_tmpfiles', settings.use_tmpfiles, 'Use Temporary Files', 'Use temporary files during backup', 'boolean')}
                  {renderSettingField('tmpdir', settings.tmpdir, 'Temporary Directory', 'Path for temporary files during backup', 'text')}
                </div>
              </div>

              {/* Performance Settings */}
              <div className="bg-white dark:bg-gray-800 shadow-xs rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                <div className="px-6 py-4 bg-gray-50 dark:bg-gray-900/50 border-b border-gray-200 dark:border-gray-700">
                  <h2 className="text-base font-semibold text-gray-900 dark:text-white">Performance</h2>
                  <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">Control concurrent operations and resource usage</p>
                </div>
                <div className="px-6 py-5 space-y-5">
                  {renderSettingField('max_sim_backups', settings.max_sim_backups, 'Max Simultaneous Backups', 'Maximum number of concurrent backups', 'number')}
                  {renderSettingField('max_active_clients', settings.max_active_clients, 'Max Active Clients', 'Maximum number of active client connections', 'number')}
                </div>
              </div>

              {/* Speed Settings */}
              <div className="bg-white dark:bg-gray-800 shadow-xs rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                <div className="px-6 py-4 bg-gray-50 dark:bg-gray-900/50 border-b border-gray-200 dark:border-gray-700">
                  <h2 className="text-base font-semibold text-gray-900 dark:text-white">Speed Limits</h2>
                  <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">Set bandwidth limits for local and internet backups</p>
                </div>
                <div className="px-6 py-5 space-y-5">
                  {renderSettingField('global_local_speed', settings.global_local_speed, 'Global Local Speed', 'Local network speed limit (KB/s, -1 = unlimited)', 'number')}
                  {renderSettingField('global_internet_speed', settings.global_internet_speed, 'Global Internet Speed', 'Internet speed limit (KB/s, -1 = unlimited)', 'number')}
                </div>
              </div>

              {/* Client Management */}
              <div className="bg-white dark:bg-gray-800 shadow-xs rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                <div className="px-6 py-4 bg-gray-50 dark:bg-gray-900/50 border-b border-gray-200 dark:border-gray-700">
                  <h2 className="text-base font-semibold text-gray-900 dark:text-white">Client Management</h2>
                  <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">Configure client software distribution</p>
                </div>
                <div className="px-6 py-5 space-y-5">
                  {renderSettingField('download_client', settings.download_client, 'Allow Client Download', 'Allow clients to download installer from server', 'boolean')}
                  {renderSettingField('autoupdate_clients', settings.autoupdate_clients, 'Auto-update Clients', 'Automatically update client software', 'boolean')}
                </div>
              </div>

              {/* Maintenance */}
              <div className="bg-white dark:bg-gray-800 shadow-xs rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                <div className="px-6 py-4 bg-gray-50 dark:bg-gray-900/50 border-b border-gray-200 dark:border-gray-700">
                  <h2 className="text-base font-semibold text-gray-900 dark:text-white">Maintenance</h2>
                  <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">Schedule cleanup and database backup operations</p>
                </div>
                <div className="px-6 py-5 space-y-5">
                  {renderSettingField('cleanup_window', settings.cleanup_window, 'Cleanup Window', 'Time window for cleanup operations (e.g., "1-7/3:00-4:00")', 'text')}
                  {renderSettingField('backup_database', settings.backup_database, 'Backup Database', 'Enable automatic database backups', 'boolean')}
                  {renderSettingField('autoshutdown', settings.autoshutdown, 'Auto Shutdown', 'Shutdown server after backups complete', 'boolean')}
                </div>
              </div>

              {/* All Other Settings */}
              <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg overflow-hidden">
                <div className="px-6 py-5 border-b border-gray-200 dark:border-gray-700">
                  <h2 className="text-lg font-medium text-gray-900 dark:text-white">Advanced Settings</h2>
                  <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                    All additional settings ({Object.keys(settings).filter(key => ![
                      'backupfolder', 'use_tmpfiles', 'tmpdir', 'max_sim_backups', 'max_active_clients',
                      'global_local_speed', 'global_internet_speed', 'download_client', 'autoupdate_clients',
                      'cleanup_window', 'backup_database', 'autoshutdown', 'internet_server', 'internet_server_port'
                    ].includes(key)).length} total). Settings not shown in categories above.
                  </p>
                </div>
                <div className="px-6 py-5 max-h-[500px] overflow-y-auto bg-gray-50 dark:bg-gray-900/20">
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {Object.entries(settings)
                      .filter(([key]) => ![
                        'backupfolder', 'use_tmpfiles', 'tmpdir', 'max_sim_backups', 'max_active_clients',
                        'global_local_speed', 'global_internet_speed', 'download_client', 'autoupdate_clients',
                        'cleanup_window', 'backup_database', 'autoshutdown', 'internet_server', 'internet_server_port'
                      ].includes(key))
                      .map(([key, value]) => (
                        <div key={key} className="bg-white dark:bg-gray-800 p-3 rounded-md border border-gray-200 dark:border-gray-700">
                          <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-2">
                            {key.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())}
                          </label>
                          {typeof value === 'boolean' || value === 'true' || value === 'false' ? (
                            <div className="flex items-center">
                              <input
                                type="checkbox"
                                checked={value === true || value === 'true'}
                                onChange={(e) => updateSetting(key, e.target.checked)}
                                className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 dark:border-gray-600 rounded-sm"
                              />
                              <span className="ml-2 text-xs text-gray-600 dark:text-gray-400">
                                {value === true || value === 'true' ? 'Enabled' : 'Disabled'}
                              </span>
                            </div>
                          ) : typeof value === 'number' || !isNaN(Number(value)) ? (
                            <input
                              type="number"
                              value={value || 0}
                              onChange={(e) => updateSetting(key, parseInt(e.target.value) || 0)}
                              className="block w-full border border-gray-300 dark:border-gray-600 rounded-md py-1.5 px-3 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                            />
                          ) : typeof value === 'object' ? (
                            <div className="text-xs text-gray-500 dark:text-gray-400 italic py-1.5">
                              Complex object (view in backup)
                            </div>
                          ) : (
                            <input
                              type="text"
                              value={value || ''}
                              onChange={(e) => updateSetting(key, e.target.value)}
                              className="block w-full border border-gray-300 dark:border-gray-600 rounded-md py-1.5 px-3 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                            />
                          )}
                        </div>
                      ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Internet Mode Tab */}
      {activeTab === 'internet' && (
        <div className="space-y-6">
          {settingsLoading ? (
            <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg p-12 text-center">
              <ArrowPathIcon className="h-12 w-12 mx-auto text-gray-400 animate-spin" />
              <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">Loading settings...</p>
            </div>
          ) : (
            <>
              {/* Save Button Bar */}
              {hasChanges() && (
                <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center">
                      <ExclamationTriangleIcon className="h-5 w-5 text-blue-600 dark:text-blue-400 mr-3" />
                      <span className="text-sm font-medium text-blue-900 dark:text-blue-200">
                        You have unsaved changes
                      </span>
                    </div>
                    <div className="flex space-x-3">
                      <Tooltip text="Revert all fields back to their last saved values">
                        <button
                          onClick={() => {
                            setSettings(originalSettings);
                            setMessage({ type: 'success', text: 'Changes discarded' });
                          }}
                          className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-700 hover:bg-gray-50 dark:hover:bg-gray-600"
                        >
                          Discard Changes
                        </button>
                      </Tooltip>
                      <Tooltip text="Write all modified settings to the UrBackup server">
                        <button
                          onClick={() => setShowSaveConfirm(true)}
                          disabled={saveLoading}
                          className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-xs text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {saveLoading ? (
                            <>
                              <ArrowPathIcon className="h-5 w-5 mr-2 animate-spin" />
                              Saving...
                            </>
                          ) : (
                            <>
                              <SaveIcon className="h-5 w-5 mr-2" />
                              Save Settings
                            </>
                          )}
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                </div>
              )}

              {/* Internet Mode Configuration */}
              <div className="bg-white dark:bg-gray-800 shadow-xs rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
                <div className="px-6 py-4 bg-linear-to-r from-blue-50 to-indigo-50 dark:from-blue-900/20 dark:to-indigo-900/20 border-b border-gray-200 dark:border-gray-700">
                  <h2 className="text-base font-semibold text-gray-900 dark:text-white">Internet Mode Configuration</h2>
                  <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
                    Configure how clients connect to this server over the internet
                  </p>
                </div>
                <div className="px-6 py-5 space-y-5">
                  {renderSettingField('internet_server', settings.internet_server, 'Internet Server FQDN', 'The domain name or IP clients use to connect (e.g., backup.example.com)', 'text')}
                  {renderSettingField('internet_server_port', settings.internet_server_port, 'Internet Server Port', 'Port number for internet connections (default: 55414)', 'number')}
                </div>
              </div>

              {/* All Settings */}
              <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg overflow-hidden">
                <div className="px-6 py-5 border-b border-gray-200 dark:border-gray-700">
                  <h2 className="text-lg font-medium text-gray-900 dark:text-white">All Server Settings</h2>
                  <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                    Complete list of all {Object.keys(settings).length} settings loaded from UrBackup server.
                  </p>
                </div>
                <div className="px-6 py-5 max-h-[500px] overflow-y-auto bg-gray-50 dark:bg-gray-900/20">
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {Object.entries(settings).map(([key, value]) => (
                      <div key={key} className="bg-white dark:bg-gray-800 p-3 rounded-md border border-gray-200 dark:border-gray-700">
                        <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-2">
                          {key.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())}
                        </label>
                        {typeof value === 'boolean' || value === 'true' || value === 'false' ? (
                          <div className="flex items-center">
                            <input
                              type="checkbox"
                              checked={value === true || value === 'true'}
                              onChange={(e) => updateSetting(key, e.target.checked)}
                              className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 dark:border-gray-600 rounded-sm"
                            />
                            <span className="ml-2 text-xs text-gray-600 dark:text-gray-400">
                              {value === true || value === 'true' ? 'Enabled' : 'Disabled'}
                            </span>
                          </div>
                        ) : typeof value === 'number' || !isNaN(Number(value)) ? (
                          <input
                            type="number"
                            value={value || 0}
                            onChange={(e) => updateSetting(key, parseInt(e.target.value) || 0)}
                            className="block w-full border border-gray-300 dark:border-gray-600 rounded-md py-1.5 px-3 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                          />
                        ) : typeof value === 'object' ? (
                          <div className="text-xs text-gray-500 dark:text-gray-400 italic py-1.5">
                            Complex object (view in backup)
                          </div>
                        ) : (
                          <input
                            type="text"
                            value={value || ''}
                            onChange={(e) => updateSetting(key, e.target.value)}
                            className="block w-full border border-gray-300 dark:border-gray-600 rounded-md py-1.5 px-3 bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-sm focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Storage by Customer Tab */}
      {activeTab === 'storage' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Storage usage aggregated from UrBackup backup data, grouped by customer assignment.
            </p>
            <button
              onClick={loadStorageByCustomer}
              disabled={storageLoading}
              className="inline-flex items-center px-3 py-1.5 border border-gray-300 dark:border-gray-600 text-sm font-medium rounded-md text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50"
            >
              <ArrowPathIcon className={`h-4 w-4 mr-1.5 ${storageLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {storageLoading ? (
            <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg p-12 text-center">
              <ArrowPathIcon className="h-12 w-12 mx-auto text-gray-400 animate-spin" />
              <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">Loading storage data...</p>
            </div>
          ) : storageData.length === 0 ? (
            <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg p-12 text-center">
              <UsersIcon className="h-12 w-12 mx-auto text-gray-400" />
              <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">No customer data found. Add customers in the Customers page.</p>
            </div>
          ) : (
            <div className="bg-white dark:bg-gray-800 shadow-sm rounded-lg overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                <thead className="bg-gray-50 dark:bg-gray-900/50">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Customer</th>
                    <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Clients</th>
                    <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">File Backups</th>
                    <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Image Backups</th>
                    <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                  {storageData.map((cust) => {
                    const totalAll = storageData.reduce((s, c) => s + c.total_bytes, 0);
                    const pct = totalAll > 0 ? Math.round((cust.total_bytes / totalAll) * 100) : 0;
                    return (
                      <tr key={cust.id} className={`hover:bg-gray-50 dark:hover:bg-gray-700/50 ${cust.id === -1 ? 'bg-yellow-50/30 dark:bg-yellow-900/10' : ''}`}>
                        <td className="px-6 py-4">
                          <div className="flex items-center">
                            <UsersIcon className={`h-5 w-5 mr-3 shrink-0 ${cust.id === -1 ? 'text-yellow-400' : 'text-blue-400'}`} />
                            <div>
                              <div className="text-sm font-medium text-gray-900 dark:text-white">{cust.name}</div>
                              {cust.company && <div className="text-xs text-gray-500 dark:text-gray-400">{cust.company}</div>}
                              {cust.clients.length > 0 && (
                                <div className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">{cust.clients.join(', ')}</div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4 text-right text-sm text-gray-600 dark:text-gray-300">{cust.client_count}</td>
                        <td className="px-6 py-4 text-right text-sm text-gray-600 dark:text-gray-300">{formatBytes(cust.file_bytes)}</td>
                        <td className="px-6 py-4 text-right text-sm text-gray-600 dark:text-gray-300">{formatBytes(cust.image_bytes)}</td>
                        <td className="px-6 py-4 text-right">
                          <div className="flex items-center justify-end space-x-3">
                            <div className="w-24 bg-gray-200 dark:bg-gray-700 rounded-full h-1.5">
                              <div className="bg-blue-500 h-1.5 rounded-full" style={{ width: `${pct}%` }} />
                            </div>
                            <span className="text-sm font-semibold text-gray-900 dark:text-white w-16 text-right">{formatBytes(cust.total_bytes)}</span>
                            <span className="text-xs text-gray-400 w-8 text-right">{pct}%</span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-gray-50 dark:bg-gray-900/50 border-t-2 border-gray-200 dark:border-gray-700">
                  <tr>
                    <td className="px-6 py-3 text-sm font-semibold text-gray-900 dark:text-white">Total</td>
                    <td className="px-6 py-3 text-right text-sm font-semibold text-gray-900 dark:text-white">
                      {storageData.filter(c => c.id !== -1).reduce((s, c) => s + c.client_count, 0)}
                    </td>
                    <td className="px-6 py-3 text-right text-sm font-semibold text-gray-900 dark:text-white">
                      {formatBytes(storageData.reduce((s, c) => s + c.file_bytes, 0))}
                    </td>
                    <td className="px-6 py-3 text-right text-sm font-semibold text-gray-900 dark:text-white">
                      {formatBytes(storageData.reduce((s, c) => s + c.image_bytes, 0))}
                    </td>
                    <td className="px-6 py-3 text-right text-sm font-semibold text-gray-900 dark:text-white">
                      {formatBytes(storageData.reduce((s, c) => s + c.total_bytes, 0))}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Save settings confirm dialog */}
      {showSaveConfirm && (
        <div className="fixed inset-0 max-lg:p-4 z-50 flex items-center-safe overflow-y-auto justify-center bg-black/50">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl p-6 max-w-md w-full mx-4">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">Save Settings?</h3>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
              This will update the UrBackup server configuration. Are you sure?
            </p>
            <div className="flex justify-end gap-3">
              <Tooltip text="Go back without saving any changes">
                <button onClick={() => setShowSaveConfirm(false)}
                  className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700">
                  Cancel
                </button>
              </Tooltip>
              <Tooltip text="Confirm and apply all changed settings to UrBackup">
                <button onClick={() => { setShowSaveConfirm(false); saveSettings(); }}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-md text-sm font-medium">
                  Save
                </button>
              </Tooltip>
            </div>
          </div>
        </div>
      )}

      {/* Restore backup confirm dialog */}
      {restoringFilename && (
        <div className="fixed inset-0 max-lg:p-4 z-50 flex items-center-safe overflow-y-auto justify-center bg-black/50">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl p-6 max-w-md w-full mx-4">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">Restore Database?</h3>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">
              This will overwrite the current database with the contents of:
            </p>
            <p className="text-sm font-mono text-gray-800 dark:text-gray-200 mb-3 break-all">{restoringFilename}</p>
            <p className="text-sm text-yellow-700 dark:text-yellow-400 mb-4">
              ⚠ All current data (users, customers, settings) will be replaced. You may need to log in again afterwards.
            </p>
            <div className="flex justify-end gap-3">
              <button onClick={() => setRestoringFilename(null)}
                className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700">
                Cancel
              </button>
              <button onClick={confirmRestoreBackup} disabled={loading}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-md text-sm font-medium disabled:opacity-50">
                Restore
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete backup confirm dialog */}
      {deletingFilename && (
        <div className="fixed inset-0 max-lg:p-4 z-50 flex items-center-safe overflow-y-auto justify-center bg-black/50">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl p-6 max-w-md w-full mx-4">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">Delete Backup?</h3>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">
              This will permanently delete:
            </p>
            <p className="text-sm font-mono text-gray-800 dark:text-gray-200 mb-4 break-all">{deletingFilename}</p>
            <div className="flex justify-end gap-3">
              <button onClick={() => setDeletingFilename(null)}
                className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700">
                Cancel
              </button>
              <button onClick={confirmDeleteBackup} disabled={loading}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-md text-sm font-medium disabled:opacity-50">
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </Layout>
  );
}
