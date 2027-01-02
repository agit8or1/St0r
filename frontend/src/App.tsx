import { Suspense, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { ThemeProvider } from './contexts/ThemeContext';
import { TooltipsProvider } from './contexts/TooltipContext';
import { useAuth } from './hooks/useAuth';
import { Login } from './pages/Login';
import {
  Dashboard, Clients, ClientDetail, FileBrowser, BareMetalRestore, ClientSettings, Activities, Logs, AuditLog, SecurityCenter,
  Settings, Customers, Groups, Alerts, Reports, Users, About, Documentation, Profile, ServerSettings,
  Replication, ReplicationTargetDetail, Servers, RecoveryVerification, RecoveryReport,
  ConnectedApplications,
} from './routes/pages';
import { RouteErrorBoundary } from './components/RouteErrorBoundary';
import { Loading } from './components/Loading';
import { loginPath } from './utils/returnPath';
import { UpdateNotification } from './components/UpdateNotification';

/** To the sign-in page, and back here afterwards. */
function ToLogin() {
  const { pathname, search } = useLocation();
  return <Navigate to={loginPath(pathname + search)} />;
}

function ProtectedRoute({ children }: { children: ReactNode }) {
  const { isAuthenticated, loading } = useAuth();

  if (loading) {
    return <Loading />;
  }

  return isAuthenticated ? <>{children}</> : <ToLogin />;
}

/** Admin-only page: read-only, customer-scoped accounts are sent to the dashboard. */
function AdminRoute({ children }: { children: ReactNode }) {
  const { isAuthenticated, loading, user } = useAuth();

  if (loading) {
    return <Loading />;
  }
  if (!isAuthenticated) {
    return <ToLogin />;
  }
  return user?.isAdmin ? <>{children}</> : <Navigate to="/" replace />;
}

function AuthenticatedUpdateNotification() {
  const { isAuthenticated } = useAuth();
  return isAuthenticated ? <UpdateNotification /> : null;
}

/** Pages load on demand: a spinner while a page's chunk downloads, an error page if it cannot load. */
function LazyPages({ children }: { children: ReactNode }) {
  const location = useLocation();
  return (
    <RouteErrorBoundary resetKey={location.pathname}>
      <Suspense fallback={<Loading />}>{children}</Suspense>
    </RouteErrorBoundary>
  );
}

function App() {
  return (
    <ThemeProvider>
      <TooltipsProvider>
      {/* v7_startTransition and v7_relativeSplatPath were opt-in flags under
          react-router 6; both are the default in 7, and the prop no longer
          accepts them. Behaviour is unchanged — this app already ran with them on. */}
      <BrowserRouter>
        <AuthenticatedUpdateNotification />
        <LazyPages>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <Dashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/clients"
            element={
              <ProtectedRoute>
                <Clients />
              </ProtectedRoute>
            }
          />
          <Route
            path="/clients/:clientName"
            element={
              <ProtectedRoute>
                <ClientDetail />
              </ProtectedRoute>
            }
          />
          <Route
            path="/clients/:clientName/browse"
            element={
              <ProtectedRoute>
                <FileBrowser />
              </ProtectedRoute>
            }
          />
          <Route
            path="/clients/:clientName/settings"
            element={
              <AdminRoute>
                <ClientSettings />
              </AdminRoute>
            }
          />
          <Route
            path="/groups"
            element={
              <AdminRoute>
                <Groups />
              </AdminRoute>
            }
          />
          <Route
            path="/groups/:groupId/settings"
            element={
              <AdminRoute>
                <ClientSettings />
              </AdminRoute>
            }
          />
          <Route
            path="/bare-metal-restore"
            element={
              <ProtectedRoute>
                <BareMetalRestore />
              </ProtectedRoute>
            }
          />
          <Route
            path="/activities"
            element={
              <ProtectedRoute>
                <Activities />
              </ProtectedRoute>
            }
          />
          <Route
            path="/logs"
            element={
              <AdminRoute>
                <Logs />
              </AdminRoute>
            }
          />
          <Route
            path="/audit"
            element={
              <AdminRoute>
                <AuditLog />
              </AdminRoute>
            }
          />
          <Route
            path="/security"
            element={
              <AdminRoute>
                <SecurityCenter />
              </AdminRoute>
            }
          />
          <Route
            path="/customers"
            element={
              <ProtectedRoute>
                <Customers />
              </ProtectedRoute>
            }
          />
          <Route
            path="/alerts"
            element={
              <ProtectedRoute>
                <Alerts />
              </ProtectedRoute>
            }
          />
          <Route
            path="/reports"
            element={
              <ProtectedRoute>
                <Reports />
              </ProtectedRoute>
            }
          />
          <Route
            path="/server-settings"
            element={
              <AdminRoute>
                <ServerSettings />
              </AdminRoute>
            }
          />
          <Route
            path="/settings"
            element={
              <AdminRoute>
                <Settings />
              </AdminRoute>
            }
          />
          <Route
            path="/settings/integrations"
            element={
              <AdminRoute>
                <ConnectedApplications />
              </AdminRoute>
            }
          />
          <Route
            path="/users"
            element={
              <AdminRoute>
                <Users />
              </AdminRoute>
            }
          />
          <Route
            path="/about"
            element={
              <ProtectedRoute>
                <About />
              </ProtectedRoute>
            }
          />
          <Route
            path="/docs"
            element={
              <ProtectedRoute>
                <Documentation />
              </ProtectedRoute>
            }
          />
          <Route
            path="/profile"
            element={
              <ProtectedRoute>
                <Profile />
              </ProtectedRoute>
            }
          />
          <Route
            path="/replication"
            element={
              <AdminRoute>
                <Replication />
              </AdminRoute>
            }
          />
          <Route
            path="/replication/targets/:id"
            element={
              <AdminRoute>
                <ReplicationTargetDetail />
              </AdminRoute>
            }
          />
          <Route
            path="/recovery"
            element={
              <ProtectedRoute>
                <RecoveryVerification />
              </ProtectedRoute>
            }
          />
          <Route
            path="/recovery/report/:clientName"
            element={
              <ProtectedRoute>
                <RecoveryReport />
              </ProtectedRoute>
            }
          />
          <Route
            path="/servers"
            element={
              <AdminRoute>
                <Servers />
              </AdminRoute>
            }
          />
        </Routes>
        </LazyPages>
      </BrowserRouter>
      </TooltipsProvider>
    </ThemeProvider>
  );
}

export default App;
