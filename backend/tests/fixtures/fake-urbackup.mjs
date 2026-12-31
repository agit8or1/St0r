// A stand-in for UrBackup's web API (/x) on a random local port, for tests that
// run St0r's real UrBackupService. It answers like a passwordless UrBackup:
//   a=salt / a=login       -> a session ("ses-1")
//   a=backups&sa=clientdl  -> starts a file restore (recorded in `restores`)
//   a=logs                 -> the log list, or one log with logid=
//   a=status               -> the endpoint list in `status`, once a test sets it
//   anything else          -> HTTP 404 "Sorry. File not found." like the real server
// Every request is recorded in `requests` with its query and form-body parameters.
import { createServer } from 'node:http';

export async function startFakeUrBackup() {
  const state = {
    requests: [],
    restores: [],
    /** Reply for the next clientdl calls; a function (params, n) or an object. */
    restoreReply: { ok: 'true', wait_key: 'wk' },
    /** true: every request gets HTTP 503. */
    down: false,
    /** Endpoint rows for a=status; null answers 404 like an unknown action. */
    status: null,
    /** Log list rows: { id, clientid, name, time, errors, warnings, image, restore? }. */
    logs: [],
    /** logid -> log text ("severity-time-message" lines). */
    logText: {},
  };

  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const query = Object.fromEntries(url.searchParams);
      const form = Object.fromEntries(new URLSearchParams(body));
      const p = { ...form, ...query };
      state.requests.push({ method: req.method, path: url.pathname, query, form });
      const json = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };

      if (state.down) { res.statusCode = 503; return res.end('down'); }
      if (url.pathname !== '/x') { res.statusCode = 404; return res.end('Sorry. File not found.'); }
      if (p.a === 'status' && state.status) return json({ status: state.status });
      switch (p.a) {
        case 'salt': return json({ ses: 'ses-1', error: 0 });
        case 'login': return json({ success: true, session: 'ses-1' });
        case 'backups': {
          if (p.sa !== 'clientdl') return json({});
          if (p.ses !== 'ses-1') return json({ error: 1 });
          state.restores.push(form);
          const reply = typeof state.restoreReply === 'function' ? state.restoreReply(form, state.restores.length) : state.restoreReply;
          return json(reply);
        }
        case 'logs': {
          if (p.ses !== 'ses-1') return json({ error: 1 });
          if (p.logid) {
            const row = state.logs.find((l) => String(l.id) === p.logid);
            return json({ log: row ? { clientname: row.name, data: state.logText[row.id] ?? '' } : {} });
          }
          // UrBackup's minimum level: no ll = 2 = only logs with errors; 1 = warnings
          // or errors; 0 = all. It ignores num and lists newest first.
          const ll = p.ll === undefined ? 2 : Number(p.ll);
          const rows = state.logs
            .filter((l) => !p.clientid || String(l.clientid) === p.clientid)
            .filter((l) => ll === 0 || (ll === 1 ? l.errors > 0 || l.warnings > 0 : l.errors > 0))
            .sort((a, b) => b.id - a.id);
          return json({ logs: rows, clients: [] });
        }
        default:
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/html');
          return res.end('Sorry. File not found.');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  state.url = `http://127.0.0.1:${server.address().port}/x`;
  state.close = () => new Promise((r) => server.close(r));
  return state;
}
