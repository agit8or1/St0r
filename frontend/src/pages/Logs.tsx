import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, Search, RefreshCw, Download } from 'lucide-react';
import { Layout } from '../components/Layout';
import { Tooltip } from '../components/Tooltip';
import { Loading } from '../components/Loading';
import { usePolling } from '../hooks/usePolling';
import { useIncrementalList } from '../hooks/useIncrementalList';
import { ShowMoreRows } from '../components/ShowMoreRows';

interface LogEntry {
  time: string;
  level: string;
  message: string;
}

const parseLogData = (data: any): LogEntry[] => {
  // Handle different log formats from UrBackup
  if (Array.isArray(data)) {
    return data.map((log: any) => ({
      time: log.time || new Date().toISOString(),
      level: log.level || 'info',
      message: log.message || log.toString(),
    }));
  }

  if (typeof data === 'object' && data.logs) {
    return parseLogData(data.logs);
  }

  // If it's a plain string, split by lines
  if (typeof data === 'string') {
    return data.split('\n').map((line) => ({
      time: new Date().toISOString(),
      level: 'info',
      message: line,
    }));
  }

  return [];
};

export function Logs() {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [levelFilter, setLevelFilter] = useState<string>('all');
  const [autoRefresh, setAutoRefresh] = useState(false);

  const loadLogs = useCallback(async () => {
    try {
      const data = await fetch('/api/logs', {
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        }
      }).then(res => res.json());

      // Parse logs if they come as string array
      const parsedLogs = parseLogData(data);
      setLogs(parsedLogs);
    } catch (err) {
      console.error('Failed to load logs:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  usePolling(loadLogs, 5000, { enabled: autoRefresh, immediate: false });

  const filteredLogs = useMemo(() => {
    let filtered = logs;

    if (searchTerm) {
      const needle = searchTerm.toLowerCase();
      filtered = filtered.filter(log => log.message.toLowerCase().includes(needle));
    }

    if (levelFilter !== 'all') {
      filtered = filtered.filter(log => log.level === levelFilter);
    }

    return filtered;
  }, [logs, searchTerm, levelFilter]);
  // Long logs render in steps as they are scrolled; a refresh keeps what is already shown.
  const logRows = useIncrementalList(filteredLogs, { resetKey: `${searchTerm}\u0000${levelFilter}` });

  const getLevelColor = (level: string) => {
    switch (level.toLowerCase()) {
      case 'error':
        return 'text-red-600 dark:text-red-400 bg-red-100 dark:bg-red-900';
      case 'warning':
        return 'text-yellow-600 dark:text-yellow-400 bg-yellow-100 dark:bg-yellow-900';
      case 'info':
        return 'text-blue-600 dark:text-blue-400 bg-blue-100 dark:bg-blue-900';
      default:
        return 'text-gray-600 dark:text-gray-400 bg-gray-100 dark:bg-gray-700';
    }
  };

  const exportLogs = () => {
    const logText = filteredLogs.map(log =>
      `[${log.time}] [${log.level}] ${log.message}`
    ).join('\n');

    const blob = new Blob([logText], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `urbackup-logs-${new Date().toISOString().split('T')[0]}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <Layout>
        <Loading />
      </Layout>
    );
  }

  return (
    <Layout>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex max-lg:flex-wrap items-center justify-between max-lg:gap-y-3">
          <div>
            <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100">Server Logs</h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              View and search server logs
            </p>
          </div>
          <div className="flex max-lg:flex-wrap gap-2">
            <Tooltip text={autoRefresh ? 'Auto-refresh is on — click to pause' : 'Auto-refresh is paused — click to enable (every 5s)'}>
              <button
                onClick={() => setAutoRefresh(!autoRefresh)}
                className={`btn flex items-center gap-2 ${
                  autoRefresh ? 'btn-primary' : 'btn-secondary'
                }`}
              >
                <RefreshCw className={`h-4 w-4 ${autoRefresh ? 'animate-spin' : ''}`} />
                Auto-refresh
              </button>
            </Tooltip>
            <Tooltip text="Fetch the latest logs from the server now">
              <button
                onClick={loadLogs}
                className="btn btn-secondary flex items-center gap-2"
              >
                <RefreshCw className="h-4 w-4" />
                Refresh
              </button>
            </Tooltip>
            <Tooltip text="Download currently displayed logs as a text file">
              <button
                onClick={exportLogs}
                className="btn btn-secondary flex items-center gap-2"
              >
                <Download className="h-4 w-4" />
                Export
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Filters */}
        <div className="card">
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="label">Search</label>
              <Tooltip text="Filter log entries by text content">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Search logs..."
                    className="input pl-10"
                  />
                </div>
              </Tooltip>
            </div>
            <div>
              <label className="label">Level Filter</label>
              <Tooltip text="Filter log entries by severity level">
                <select
                  value={levelFilter}
                  onChange={(e) => setLevelFilter(e.target.value)}
                  className="input"
                >
                  <option value="all">All Levels</option>
                  <option value="error">Error</option>
                  <option value="warning">Warning</option>
                  <option value="info">Info</option>
                  <option value="debug">Debug</option>
                </select>
              </Tooltip>
            </div>
          </div>
        </div>

        {/* Log Results */}
        <div className="card">
          <div className="mb-4 flex items-center justify-between">
            <Tooltip text={`${filteredLogs.length === logs.length ? 'All log entries are shown' : `${logs.length - filteredLogs.length} entries hidden by current filters`}`}>
              <p className="text-sm text-gray-600 dark:text-gray-400 cursor-default">
                Showing {filteredLogs.length} of {logs.length} log entries
              </p>
            </Tooltip>
          </div>

          {filteredLogs.length === 0 ? (
            <div className="text-center py-12">
              <FileText className="mx-auto h-12 w-12 text-gray-400" />
              <p className="mt-4 text-gray-600 dark:text-gray-400">No logs found</p>
            </div>
          ) : (
            <div className="space-y-2 max-h-[600px] overflow-y-auto">
              {logRows.visible.map((log, index) => (
                <div
                  key={index}
                  className="flex items-start gap-3 rounded-lg border border-gray-200 dark:border-gray-700 p-3 font-mono text-sm hover:bg-gray-50 dark:hover:bg-gray-700/50"
                >
                  <Tooltip text={
                    log.level.toLowerCase() === 'error' ? 'ERROR — a failure occurred that needs attention' :
                    log.level.toLowerCase() === 'warning' ? 'WARNING — something unexpected happened but operation continued' :
                    log.level.toLowerCase() === 'info' ? 'INFO — normal operational message' :
                    'DEBUG — detailed diagnostic information'
                  }>
                    <span className={`rounded-sm px-2 py-1 text-xs font-semibold ${getLevelColor(log.level)}`}>
                      {log.level.toUpperCase()}
                    </span>
                  </Tooltip>
                  <span className="text-gray-500 dark:text-gray-400 whitespace-nowrap">
                    {new Date(log.time).toLocaleString()}
                  </span>
                  <span className="flex-1 text-gray-900 dark:text-gray-100 break-all">
                    {log.message}
                  </span>
                </div>
              ))}
              <ShowMoreRows hasMore={logRows.hasMore} remaining={logRows.remaining} onMore={logRows.showMore} sentinelRef={logRows.sentinelRef} />
            </div>
          )}
        </div>
      </div>
    </Layout>
  );
}
