import { ReactNode, useEffect, useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  ShieldCheck,
  Server,
  Activity,
  Settings,
  LogOut,
  HardDrive,
  Moon,
  Sun,
  Users,
  Bell,
  FileText,
  Info,
  Bug,
  Usb,
  GitBranch,
  FolderTree,
  ScrollText,
  ShieldAlert,
  Menu,
  X,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useTheme } from '../hooks/useTheme';
import { Logo } from './Logo';
import { Tooltip } from './Tooltip';
import { HelpUsGrowButton } from './HelpUsGrowButton';
import { TransportSecurityBanner } from './TransportSecurityBanner';
import { fetchCurrentVersion } from '../services/version';
import { preloadRoute } from '../routes/pages';

interface LayoutProps {
  children: ReactNode;
}

export function Layout({ children }: LayoutProps) {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [version, setVersion] = useState<string | null>(null);
  // Below the lg breakpoint the sidebar is a drawer. It remembers the page it was opened on, so following
  // a link (or the browser's back button) closes it without an effect.
  const here = location.pathname + location.search;
  const [menuOpenOn, setMenuOpenOn] = useState<string | null>(null);
  const menuOpen = menuOpenOn === here;
  const closeMenu = () => setMenuOpenOn(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpenOn(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  useEffect(() => {
    let cancelled = false;
    fetchCurrentVersion()
      .then((d) => {
        if (!cancelled && typeof d?.version === 'string') setVersion(d.version);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  // `adminOnly` pages expose server-wide data or configuration. Read-only,
  // customer-scoped accounts never see them (the API rejects them too).
  const allNavItems = [
    { path: '/', label: 'Dashboard', icon: LayoutDashboard, tip: 'Overview of backup status and system health' },
    { path: '/clients', label: 'Endpoints', icon: HardDrive, tip: 'Manage and monitor backup endpoints' },
    // Scoped per endpoint, not per role: the client picker and the image export
    // are both filtered to the caller's customers, so read-only accounts can
    // restore their own endpoints.
    { path: '/bare-metal-restore', label: 'Bare Metal Restore', icon: Usb, tip: 'Restore a full system image to bare metal' },
    { path: '/activities', label: 'Activities', icon: Activity, tip: 'View running and recent backup jobs' },
    { path: '/logs', label: 'Logs', icon: FileText, tip: 'Browse backup and system log entries', adminOnly: true },
    { path: '/audit', label: 'Audit Log', icon: ScrollText, tip: 'Who signed in, accessed backup data or changed settings, and when', adminOnly: true },
    { path: '/security', label: 'Security Center', icon: ShieldAlert, tip: 'Security and recovery checks of this installation', adminOnly: true },
    { path: '/groups', label: 'Groups', icon: FolderTree, tip: 'UrBackup client groups and the settings their endpoints use', adminOnly: true },
    { path: '/customers', label: 'Customers', icon: Users, tip: 'Manage customer accounts and endpoint assignments' },
    { path: '/alerts', label: 'Alerts', icon: Bell, tip: 'View and manage backup alerts' },
    { path: '/reports', label: 'Reports', icon: FileText, tip: 'Generate and view backup reports' },
    { path: '/recovery', label: 'Recovery Drills', icon: ShieldCheck, tip: 'Scheduled restore drills that prove backups can be recovered' },
    { path: '/replication', label: 'Replication', icon: GitBranch, tip: 'Configure offsite backup replication targets', adminOnly: true },
    { path: '/servers', label: 'Servers', icon: Server, tip: 'Manage this server and remote servers', adminOnly: true },
    { path: '/users', label: 'Users', icon: Users, tip: 'Manage St0r user accounts and permissions', adminOnly: true },
    { path: '/docs', label: 'Documentation', icon: FileText, tip: 'View and generate endpoint documentation' },
    { path: '/settings', label: 'Settings', icon: Settings, tip: 'Configure server, backup, and notification settings', adminOnly: true },
    { path: '/about', label: 'About', icon: Info, tip: 'About St0r and version information' },
  ];

  const navItems = user?.isAdmin ? allNavItems : allNavItems.filter((item) => !item.adminOnly);

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* Top bar with the menu button, on screens narrower than lg (phones, tablets) */}
      <header className="print:hidden sticky top-0 z-30 flex items-center gap-2 border-b bg-white px-2 py-1 shadow-sm dark:border-gray-700 dark:bg-gray-800 lg:hidden">
        <button
          type="button"
          onClick={() => setMenuOpenOn(menuOpen ? null : here)}
          aria-label={menuOpen ? 'Close menu' : 'Open menu'}
          aria-controls="st0r-sidebar"
          aria-expanded={menuOpen}
          className="rounded-lg p-3 text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700"
        >
          {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
        <Logo size="md" showText={true} />
      </header>

      {menuOpen && (
        <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={closeMenu} aria-hidden="true" />
      )}

      {/* Sidebar: always shown from lg up; a drawer below it */}
      <aside
        id="st0r-sidebar"
        className={`fixed left-0 top-0 h-full w-64 bg-white dark:bg-gray-800 shadow-lg z-50 max-w-[85vw] lg:z-auto lg:max-w-none lg:block ${menuOpen ? 'block' : 'hidden'}`}
      >
        <div className="flex h-full flex-col">
          {/* Logo */}
          <div className="flex items-center justify-between border-b dark:border-gray-700 px-6 py-4">
            <Logo size="md" showText={true} />
            <div className="flex items-center">
            <Tooltip text={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'} position="right">
              <button
                onClick={toggleTheme}
                aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
                className="rounded-lg p-3 lg:p-2 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                {theme === 'light' ? (
                  <Moon className="h-5 w-5 text-gray-600 dark:text-gray-300" />
                ) : (
                  <Sun className="h-5 w-5 text-gray-600 dark:text-gray-300" />
                )}
              </button>
            </Tooltip>
            {/* The top bar's button is under the open drawer, so the drawer has its own (from the #107 contribution) */}
            <button
              type="button"
              onClick={closeMenu}
              aria-label="Close menu"
              className="rounded-lg p-3 text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700 lg:hidden"
            >
              <X className="h-5 w-5" />
            </button>
            </div>
          </div>

          {/* Navigation */}
          <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = location.pathname === item.path;

              return (
                <Tooltip key={item.path} text={item.tip} position="right" className="w-full">
                  <Link
                    to={item.path}
                    onMouseEnter={() => preloadRoute(item.path)}
                    onFocus={() => preloadRoute(item.path)}
                    className={`w-full flex items-center gap-3 rounded-lg px-3 py-3 lg:py-2 text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-primary-50 text-primary-700 dark:bg-primary-900 dark:text-primary-300'
                        : 'text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700'
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                    {item.label}
                  </Link>
                </Tooltip>
              );
            })}
            <Tooltip text="Share St0r, star it on GitHub, or support development" position="right" className="w-full">
              <HelpUsGrowButton variant="nav" />
            </Tooltip>
          </nav>

          {/* Report Bug Button */}
          <div className="px-3 pb-3">
            <Tooltip text="Report a bug or issue on GitHub" position="right" className="w-full">
              <a
                href="https://github.com/agit8or1/St0r/issues/new"
                target="_blank"
                rel="noopener noreferrer"
                className="w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors bg-red-600 hover:bg-red-700 text-white"
              >
                <Bug className="h-5 w-5" />
                Report Bug
              </a>
            </Tooltip>
          </div>

          {/* User info */}
          <div className="border-t dark:border-gray-700 p-4">
            <div className="flex items-center justify-between">
              <Tooltip text="View and edit your profile" position="right" className="flex-1 min-w-0">
                <button
                  onClick={() => navigate('/profile')}
                  className="w-full text-left p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                >
                  <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                    {user?.username}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{user?.email}</p>
                </button>
              </Tooltip>
              <Tooltip text="Log out" position="right">
                <button
                  onClick={handleLogout}
                  className="ml-2 rounded-lg p-2 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 hover:text-gray-700 dark:hover:text-gray-300"
                >
                  <LogOut className="h-5 w-5" />
                </button>
              </Tooltip>
            </div>
            {version && (
              <Link
                to="/about"
                className="mt-2 block text-center text-xs text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
              >
                St0r v{version}
              </Link>
            )}
          </div>
        </div>
      </aside>

      {/* Main content */}
      <main className="lg:ml-64 min-h-screen">
        <div className="p-4 sm:p-6 lg:p-8">
          {user?.isAdmin && <TransportSecurityBanner />}
          {children}
        </div>
      </main>

    </div>
  );
}
