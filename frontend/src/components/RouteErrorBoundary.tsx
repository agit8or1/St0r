import { Component, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { isChunkLoadError } from '../utils/chunkError';

interface State { error: Error | null }

/**
 * Catches a page that fails to load or render, so one broken page does not blank the whole app. After an
 * update the old page chunks are gone, which a reload fixes; that case says so.
 */
export class RouteErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidUpdate(prev: { resetKey?: string }) {
    // Navigating to another page clears the error.
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  componentDidCatch(error: Error) {
    console.error('Page failed to load:', error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const chunk = isChunkLoadError(error);
    return (
      <div role="alert" className="flex min-h-screen items-center justify-center bg-gray-50 p-6 dark:bg-gray-900">
        <div className="card max-w-md space-y-3 text-center">
          <AlertTriangle className="mx-auto h-10 w-10 text-amber-500" />
          <h1 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
            {chunk ? 'This page could not be loaded' : 'Something went wrong on this page'}
          </h1>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {chunk
              ? 'St0r may have been updated since this tab was opened, or the connection dropped. Reloading fetches the current version.'
              : error.message}
          </p>
          <button type="button" className="btn btn-primary inline-flex items-center gap-2" onClick={() => window.location.reload()}>
            <RefreshCw className="h-4 w-4" /> Reload
          </button>
        </div>
      </div>
    );
  }
}
