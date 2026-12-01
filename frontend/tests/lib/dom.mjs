// Harness for component tests: real components from src/, compiled by Vite, rendered by React into a
// happy-dom document, talking to a fake API instead of the network.
//
//   const h = await setupDom();                       // once per test file
//   const { TwoFactorSection } = await h.load('/src/components/TwoFactorSection.tsx');
//   const api = h.fakeApi({ 'GET /api/2fa/status': { enabled: false } });
//   await h.render(h.React.createElement(TwoFactorSection));
//   await h.click(h.byText('Enable 2FA'));
//   ...; await h.close();
import { Window } from 'happy-dom';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

export async function setupDom({ url = 'http://st0r.test/' } = {}) {
  const win = new Window({ url, width: 1280, height: 900 });
  // Expose the window's DOM API (document, HTMLElement, Event, …) as globals, the way a browser does.
  for (const key of Object.getOwnPropertyNames(win)) {
    if (key in globalThis || key.startsWith('_')) continue;
    try { globalThis[key] = win[key]; } catch { /* read-only on globalThis */ }
  }
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.navigator ??= win.navigator;
  globalThis.localStorage = win.localStorage;
  globalThis.matchMedia = win.matchMedia.bind(win);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const { createServer } = await import('vite');
  const vite = await createServer({
    root, configFile: `${root}/vite.config.ts`, logLevel: 'error',
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
  });

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { act } = React;
  let container = null;
  let reactRoot = null;

  const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

  const h = {
    React, act, win,
    /** Import a module from src/ (TypeScript/TSX) through Vite. */
    load: (path) => vite.ssrLoadModule(path),

    async render(element) {
      if (reactRoot) await act(async () => reactRoot.unmount());
      document.body.innerHTML = '';
      container = document.createElement('div');
      document.body.appendChild(container);
      reactRoot = createRoot(container);
      await act(async () => reactRoot.render(element));
      await flush(); await flush();
      return container;
    },
    flush,
    /** Wait until fn() returns something truthy (the UI settles over several renders). */
    async waitFor(fn, what = 'condition', timeoutMs = 3000) {
      const end = Date.now() + timeoutMs;
      for (;;) {
        let v; try { v = fn(); } catch { v = null; }
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}\n--- page text ---\n${document.body.textContent.slice(0, 1500)}`);
        await flush();
      }
    },
    text: () => document.body.textContent.replace(/\s+/g, ' '),
    /** The innermost element whose own text matches (string: exact after trimming; RegExp: test). */
    byText(match, { selector = '*' } = {}) {
      const ok = (t) => (typeof match === 'string' ? t.trim() === match : match.test(t));
      const all = [...document.querySelectorAll(selector)].filter((el) => ok(el.textContent));
      return all.find((el) => ![...el.children].some((c) => ok(c.textContent))) ?? null;
    },
    button: (match) => {
      const ok = (t) => (typeof match === 'string' ? t.replace(/\s+/g, ' ').trim() === match : match.test(t));
      return [...document.querySelectorAll('button')].find((b) => ok(b.textContent || b.getAttribute('aria-label') || '')) ?? null;
    },
    async click(el) {
      if (!el) throw new Error('click: element not found');
      await act(async () => { el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true })); });
      await flush();
    },
    /** Type into an input the way React sees it (native value setter + input event). */
    async type(el, value) {
      if (!el) throw new Error('type: element not found');
      const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype
        : el.tagName === 'SELECT' ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
        el.dispatchEvent(new win.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      });
      await flush();
    },
    async submit(form) {
      await act(async () => { form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true })); });
      await flush();
    },

    /**
     * Replace fetch with a fake API. `routes` maps "METHOD /path" to a JSON body, or to a function
     * (req) => body | { status, body }. Unmatched requests get 404. Every call is recorded in `calls`.
     */
    fakeApi(routes) {
      const calls = [];
      globalThis.fetch = win.fetch = async (input, init = {}) => {
        // fetch takes a string, a URL or a Request.
        const u = new URL(typeof input === 'object' && input && 'method' in input && !(input instanceof URL) ? input.url : String(input), win.location.href);
        const method = (init.method || 'GET').toUpperCase();
        let body = init.body;
        if (typeof body === 'string') { try { body = JSON.parse(body); } catch { /* keep text */ } }
        const req = { method, path: u.pathname, query: Object.fromEntries(u.searchParams), body, headers: init.headers || {} };
        calls.push(req);
        const route = routes[`${method} ${u.pathname}`];
        let out = route === undefined ? { status: 404, body: { error: 'not found' } } : typeof route === 'function' ? await route(req) : route;
        if (!(out && typeof out === 'object' && 'status' in out && 'body' in out)) out = { status: 200, body: out };
        return new Response(JSON.stringify(out.body ?? {}), { status: out.status, headers: { 'Content-Type': 'application/json' } });
      };
      return { calls, find: (method, path) => calls.filter((c) => c.method === method && c.path === path) };
    },

    async close() {
      if (reactRoot) await act(async () => reactRoot.unmount());
      await vite.close();
      await win.happyDOM.close();
    },
  };
  return h;
}
