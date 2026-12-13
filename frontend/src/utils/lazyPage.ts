import { createElement, use, type ComponentType } from 'react';

type AnyComponent = ComponentType<any>;
type Loader = () => Promise<AnyComponent>;
// React's use() reads a promise carrying status 'fulfilled' and its value synchronously, without suspending.
type Tracked = Promise<AnyComponent> & { status?: 'fulfilled'; value?: AnyComponent };

/**
 * A page loaded on demand. Unlike React.lazy, a page whose chunk was preloaded (sidebar hover/focus) renders
 * at once instead of suspending for a render pass, which React would hold back for its Suspense reveal throttle.
 * use() is called on every render, as React requires; once loaded it no longer suspends.
 */
export function page(load: Loader) {
  let pending: Tracked | null = null;
  const preload = (): Tracked => {
    if (!pending) {
      const p: Tracked = load().then((component) => {
        p.status = 'fulfilled';
        p.value = component;
        return component;
      });
      // A failed download (offline, or a chunk replaced by an update) is retried on the next attempt.
      p.catch(() => { if (pending === p) pending = null; });
      pending = p;
    }
    return pending;
  };
  function Page(props: Record<string, unknown>) {
    return createElement(use(preload() as Promise<AnyComponent>), props);
  }
  return Object.assign(Page, { preload });
}
