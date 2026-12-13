import { createElement, use, type ComponentType } from 'react';

/**
 * Every page except the sign-in page is its own chunk, loaded when it is first opened (or when its
 * sidebar link is hovered or focused), so recovery, replication, reporting and administration code is
 * not downloaded at startup.
 */
type Loader = () => Promise<ComponentType>;

function page(load: Loader) {
  let loaded: ComponentType | null = null;
  let pending: Promise<ComponentType> | null = null;
  const preload = () => {
    pending ??= load().then((component) => (loaded = component));
    // A failed download (offline, or a chunk replaced by an update) is retried on the next attempt.
    pending.catch(() => { pending = null; });
    return pending;
  };
  // Unlike React.lazy, a page whose chunk was preloaded (sidebar hover/focus) renders at once instead of
  // suspending for a render pass, which React would hold back for its Suspense reveal throttle.
  function Page() {
    return createElement(loaded ?? use(preload()));
  }
  return Object.assign(Page, { preload });
}

export const Dashboard = page(() => import('../pages/Dashboard').then((m) => m.Dashboard));
export const Clients = page(() => import('../pages/Clients').then((m) => m.Clients));
export const ClientDetail = page(() => import('../pages/ClientDetail').then((m) => m.ClientDetail));
export const FileBrowser = page(() => import('../pages/FileBrowser').then((m) => m.FileBrowser));
export const BareMetalRestore = page(() => import('../pages/BareMetalRestore').then((m) => m.BareMetalRestore));
export const ClientSettings = page(() => import('../pages/ClientSettings').then((m) => m.ClientSettings));
export const Activities = page(() => import('../pages/Activities').then((m) => m.Activities));
export const Logs = page(() => import('../pages/Logs').then((m) => m.Logs));
export const AuditLog = page(() => import('../pages/AuditLog').then((m) => m.AuditLog));
export const Settings = page(() => import('../pages/Settings').then((m) => m.Settings));
export const Customers = page(() => import('../pages/Customers').then((m) => m.Customers));
export const Groups = page(() => import('../pages/Groups').then((m) => m.Groups));
export const Alerts = page(() => import('../pages/Alerts').then((m) => m.Alerts));
export const Reports = page(() => import('../pages/Reports').then((m) => m.Reports));
export const Users = page(() => import('../pages/Users').then((m) => m.Users));
export const About = page(() => import('../pages/About').then((m) => m.About));
export const Documentation = page(() => import('../pages/Documentation').then((m) => m.Documentation));
export const Profile = page(() => import('../pages/Profile').then((m) => m.Profile));
export const ServerSettings = page(() => import('../pages/ServerSettings').then((m) => m.default));
export const Replication = page(() => import('../pages/Replication').then((m) => m.Replication));
export const ReplicationTargetDetail = page(() => import('../pages/ReplicationTargetDetail').then((m) => m.ReplicationTargetDetail));
export const Servers = page(() => import('../pages/Servers').then((m) => m.Servers));
export const RecoveryVerification = page(() => import('../pages/RecoveryVerification').then((m) => m.RecoveryVerification));
export const RecoveryReport = page(() => import('../pages/RecoveryReport').then((m) => m.RecoveryReport));

const byPath: Record<string, { preload: () => Promise<unknown> }> = {
  '/': Dashboard, '/clients': Clients, '/bare-metal-restore': BareMetalRestore, '/activities': Activities,
  '/logs': Logs, '/audit': AuditLog, '/groups': Groups, '/customers': Customers, '/alerts': Alerts,
  '/reports': Reports, '/recovery': RecoveryVerification, '/replication': Replication, '/servers': Servers,
  '/users': Users, '/docs': Documentation, '/settings': Settings, '/server-settings': ServerSettings,
  '/about': About, '/profile': Profile,
};

/** Start downloading a sidebar page's chunk (hover/focus on its link); harmless when already loaded. */
export function preloadRoute(path: string) {
  byPath[path]?.preload().catch(() => { /* shown by the error boundary if the page is opened */ });
}
