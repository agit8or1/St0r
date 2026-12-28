// HTTP surface of Agit8or Connect (roadmap INTG-5).
//
// connectInbound serves the peer-facing paths (/.well-known/agit8or-connect and /connect/v1/...). They answer 404
// unless Connect is enabled: a disabled installation looks exactly like one without Connect. Request bodies are
// read raw (signed events are verified over their exact bytes), so it is mounted before express.json.
// connectAdmin is the administrators' API under /api/connect; approvals need a fresh re-authentication.
import express, { Router, type Request, type Response } from 'express';
import { authenticate, requireAdmin, type AuthRequest } from '../middleware/auth.js';
import { ConnectError } from '../vendor/agit8or-connect/typescript/src/index.ts';
import type { ConnectConfig } from './config.js';
import { CATALOG_SHA256, CATALOG_VERSION, KIT_SDK_VERSION, KIT_SOURCE_COMMIT } from './kit.js';
import { errorText, requireReauth, sourceAllowed, type ConnectHost } from './host.js';
import { deniedSource, handleInbound } from './inbound.js';
import * as life from './lifecycle.js';
import * as dir from './directory.js';
import * as status from './status.js';
import type { StatusSource } from './status.js';
import { verifyAuditChain } from './stores.js';
import { checkPassword } from './reauth.js';

export interface ConnectRuntime {
  config: ConnectConfig;
  host: () => ConnectHost | null;
  /** UrBackup reads for st0r-clientst0r/1 (set when Connect starts), used by Sync Now. */
  source?: () => StatusSource | null;
}

const notFound = (res: Response) => res.status(404).set('Cache-Control', 'no-store').json({ error: 'not_found' });

export function connectInbound(rt: ConnectRuntime): Router {
  const router = Router();
  // Refuse disabled installations and unauthorised sources before allocating a request body.
  router.use((req: Request, res: Response, next) => {
    const host = rt.config.enabled ? rt.host() : null;
    if (!host) { notFound(res); return; }
    if (!sourceAllowed(host, req.ip ?? '')) {
      const out = deniedSource();
      res.status(out.status).set(out.headers).json(out.body);
      return;
    }
    next();
  });
  router.use(express.raw({ type: () => true, limit: '1mb' }));
  router.use(async (req: Request, res: Response) => {
    const host = rt.config.enabled ? rt.host() : null;
    if (!host) { notFound(res); return; }
    const path = req.originalUrl.split('?')[0];
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
    // express.raw gives a Buffer or nothing; the Array.isArray test also lets static analysis see it is never an array.
    const raw: unknown = req.body;
    const body = Buffer.isBuffer(raw) && !Array.isArray(raw) ? raw : Buffer.alloc(0);
    const out = await handleInbound(host, {
      method: req.method, path, url: host.url(path), headers, body, source: req.ip ?? '',
    });
    res.status(out.status).set(out.headers).json(out.body);
  });
  return router;
}

function fail(res: Response, e: unknown) {
  const err = e instanceof ConnectError ? e : null;
  if (!err) {
    res.status(500).json({ error: 'internal_error', message: 'Internal error' });
    return;
  }
  // Never 401 here: the web client signs the user out on any 401. A failed re-authentication is 403; a 401 from
  // the protocol layer means the peer refused us, which is a gateway error from this API's point of view.
  let status = err.status >= 400 && err.status < 600 ? err.status : 400;
  if (status === 401) status = err.code === 'reauthentication_failed' ? 403 : 502;
  // A 403 here is a Connect protocol answer or a request to confirm the password, not a user without access.
  (res.req as AuthRequest).refusal = false;
  res.status(status).json({ error: err.code, message: errorText(err) });
}

async function reauthAt(host: ConnectHost, userId: number): Promise<number | null> {
  const [r] = await host.q()('SELECT reauth_at FROM connect_admin_reauth WHERE user_id = ?', [userId]);
  return r ? Number(r.reauth_at) : null;
}

export function connectAdmin(rt: ConnectRuntime): Router {
  const router = Router();
  router.use(authenticate, requireAdmin);

  router.get('/status', async (_req: AuthRequest, res: Response) => {
    const host = rt.config.enabled ? rt.host() : null;
    res.json({
      requested: rt.config.requested, enabled: rt.config.enabled && !!host, problems: rt.config.problems,
      installationId: host?.installationId ?? null, killSwitch: host ? await host.killSwitch().catch(() => null) : null,
      publicUrl: rt.config.publicUrl, extensions: host?.extensions ?? {},
      kit: {
        sourceCommit: KIT_SOURCE_COMMIT, sdkVersion: KIT_SDK_VERSION, catalogVersion: CATALOG_VERSION, catalogSha256: CATALOG_SHA256,
        role: rt.config.kit?.role ?? null, allowedPeers: rt.config.kit?.allowed_peers ?? [],
      },
    });
  });

  // Everything below needs Connect enabled.
  router.use((_req: AuthRequest, res: Response, next) => {
    if (!rt.config.enabled || !rt.host()) { res.status(409).json({ error: 'connect_disabled', message: 'Agit8or Connect is not enabled on this installation' }); return; }
    next();
  });
  const h = () => rt.host() as ConnectHost;
  const uid = (req: AuthRequest) => Number(req.user?.userId);
  const fresh = async (req: AuthRequest) => requireReauth(await reauthAt(h(), uid(req)), h().now());
  const wrap = (fn: (req: AuthRequest, res: Response) => Promise<unknown>) => async (req: AuthRequest, res: Response) => {
    try {
      const out = await fn(req, res);
      if (!res.headersSent) res.json(out ?? { ok: true });
    } catch (e) { fail(res, e); }
  };
  const conn = (req: AuthRequest) => h().requireConnection(String(req.params.id));

  router.post('/reauth', wrap(async (req) => {
    const ok = await checkPassword(uid(req), req.body?.password, req.body?.totpToken);
    await h().audit({ op: 'admin.reauth', actor: uid(req), result: ok ? 'ok' : 'denied' });
    if (!ok) throw new ConnectError('reauthentication_failed', 'password or 2FA code incorrect', 401);
    await h().q()('INSERT INTO connect_admin_reauth (user_id, reauth_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE reauth_at = VALUES(reauth_at)', [uid(req), h().now()]);
    return { ok: true, validFor: 300 };
  }));

  router.get('/connections', wrap(async () => ({ connections: (await h().listConnections()).map(summary) })));
  router.get('/connections/:id', wrap(async (req) => detail(h(), await conn(req))));
  router.post('/destination-preview', wrap(async (req) => life.previewDestination(h(), String(req.body?.base ?? ''))));

  router.post('/invitations', wrap(async (req) => { await fresh(req); return life.createInvitation(h(), uid(req), req.body?.name); }));
  router.post('/connections', wrap(async (req) => { await fresh(req); return summary(await life.pairWithCode(h(), uid(req), req.body ?? {})); }));
  router.post('/connections/:id/poll', wrap(async (req) => ({ status: await life.poll(h(), await conn(req)) })));
  router.post('/connections/:id/approve', wrap(async (req) => { await fresh(req); return summary(await life.approveRequest(h(), await conn(req), uid(req), req.body ?? {})); }));
  router.post('/connections/:id/reject', wrap(async (req) => { await life.rejectRequest(h(), await conn(req), uid(req)); }));
  router.post('/connections/:id/accept', wrap(async (req) => { await fresh(req); return summary(await life.acceptPairing(h(), await conn(req), uid(req), req.body ?? {})); }));
  router.put('/connections/:id/grants', wrap(async (req) => { await fresh(req); await life.setGrants(h(), await conn(req), uid(req), req.body?.grants); }));
  router.post('/connections/:id/test', wrap(async (req) => ({ steps: await life.testConnection(h(), await conn(req), uid(req)) })));
  router.post('/connections/:id/pause', wrap(async (req) => { await life.suspend(h(), await conn(req), uid(req)); }));
  router.post('/connections/:id/resume', wrap(async (req) => { await fresh(req); await life.resume(h(), await conn(req), uid(req)); }));
  router.post('/connections/:id/rotate', wrap(async (req) => ({ rotated: await life.rotate(h(), await conn(req), uid(req)) })));
  router.post('/connections/:id/disconnect', wrap(async (req) => life.revoke(h(), await conn(req), uid(req), true)));
  router.post('/connections/:id/revoke', wrap(async (req) => life.revoke(h(), await conn(req), uid(req), false)));
  // Customer directory (customer-directory/1, INTG-6). Decisions and selections need a fresh re-authentication.
  router.get('/connections/:id/directory', wrap(async (req) => {
    const c = await conn(req);
    return { ...(await dir.directoryStatus(h(), c.id)), selection: await dir.exportSelection(h(), c.id), links: await dir.listLinks(h(), c.id) };
  }));
  router.post('/connections/:id/directory/preview', wrap(async (req) => dir.previewDirectory(h(), await conn(req))));
  router.post('/connections/:id/directory/apply', wrap(async (req) => {
    await fresh(req);
    return { results: await dir.applyDecisions(h(), (await conn(req)).id, uid(req), req.body?.decisions) };
  }));
  router.put('/connections/:id/directory/export', wrap(async (req) => { await fresh(req); return dir.setExportSelection(h(), await conn(req), uid(req), req.body?.customer_ids); }));
  router.put('/connections/:id/directory/auto-rename', wrap(async (req) => { await fresh(req); await dir.setAutoRename(h(), (await conn(req)).id, uid(req), req.body?.enabled === true); }));
  router.delete('/connections/:id/directory/links/:customerId', wrap(async (req) => {
    await fresh(req);
    await dir.unlink(h(), (await conn(req)).id, uid(req), Number(req.params.customerId));
  }));
  // Backup status (st0r-clientst0r/1, INTG-4): approved event types, the outbox, incidents and assets.
  router.get('/connections/:id/status', wrap(async (req) => status.statusSummary(h(), (await conn(req)).id)));
  router.get('/connections/:id/routes', wrap(async (req) => {
    const c = await conn(req);
    const q = h().q();
    return { available: status.profileRoutes(h(), c), out: [...await status.approvedRoutes(q, c.id, 'out')].sort(), in: [...await status.approvedRoutes(q, c.id, 'in')].sort() };
  }));
  router.put('/connections/:id/routes', wrap(async (req) => { await fresh(req); return status.setRoutes(h(), (await conn(req)).id, uid(req), req.body ?? {}); }));
  router.post('/connections/:id/outbox/retry', wrap(async (req) => status.retryDead(h(), (await conn(req)).id, uid(req))));
  // Sync Now: one health check, one delivery pass and a directory preview, for this connection's records.
  router.post('/connections/:id/sync', wrap(async (req) => {
    const c = await conn(req);
    const src = rt.source?.() ?? null;
    const health = src ? await status.collect(h(), src) : { skipped: 'no backup source' };
    const delivery = await status.deliver(h());
    const directory = dir.directoryUsable(c) ? (await dir.previewDirectory(h(), c)).counts : null;
    return { health, delivery, directory };
  }));
  router.post('/kill-switch', wrap(async (req) => {
    const engaged = req.body?.engaged === true;
    if (!engaged) await fresh(req);
    await life.setKillSwitch(h(), engaged, uid(req));
    return { killSwitch: engaged };
  }));
  router.get('/audit', wrap(async (req) => {
    const after = Math.max(0, Number(req.query.after) || 0);
    const rows = await h().q()('SELECT seq, record, hash, created_at FROM connect_audit WHERE seq > ? ORDER BY seq DESC LIMIT 200', [after]);
    return { entries: rows.map((r) => ({ seq: Number(r.seq), at: Number(r.created_at), record: JSON.parse(r.record), hash: r.hash })) };
  }));
  router.get('/audit/verify', wrap(async () => verifyAuditChain(h().pool)));
  return router;
}

/** What the list shows. No key material, token, code or request JWS is ever returned. */
export function summary(c: Awaited<ReturnType<ConnectHost['requireConnection']>>) {
  return {
    id: c.id, name: c.name, role: c.role, state: c.state, remoteInstallation: c.remoteInstallation.startsWith('pending:') ? null : c.remoteInstallation,
    remoteApp: c.remoteAppType, remoteDisplayName: c.remoteDisplayName, remoteVersion: c.remoteVersion, remoteBase: c.remoteBase,
    negotiated: c.negotiated, inboundScopes: c.inboundScopes, outboundScopes: c.outboundScopes, requestedScopes: c.requestedScopes,
    peerRequestedScopes: c.peerRequestedScopes, proposedTenants: c.proposedTenants, sas: c.sas,
    createdAt: c.createdAt, approvedAt: c.approvedAt, revokedAt: c.revokedAt, lastTestAt: c.lastTestAt, lastTestResult: c.lastTestResult,
    lastError: c.lastError, lastErrorAt: c.lastErrorAt, lastSuccessAt: c.lastSuccessAt, certificate: c.certificate,
  };
}

async function detail(host: ConnectHost, c: Awaited<ReturnType<ConnectHost['requireConnection']>>) {
  const q = host.q();
  const grants = await q(`SELECT g.remote_tenant, g.customer_id, c.name AS customer_name, g.scopes, g.active FROM connect_tenant_grant g
    JOIN customers c ON c.id = g.customer_id WHERE g.connection_id = ? ORDER BY c.name`, [c.id]);
  const keys = await q('SELECT kid, state, created_at, activated_at, retire_after FROM connect_key WHERE connection_id = ? ORDER BY created_at', [c.id]);
  const [events] = await q('SELECT COUNT(*) AS n, MAX(received_at) AS last FROM connect_inbound_event WHERE connection_id = ?', [c.id]);
  return {
    ...summary(c),
    grants: grants.map((g) => ({ remoteTenant: g.remote_tenant, customerId: Number(g.customer_id), customerName: g.customer_name, scopes: JSON.parse(g.scopes), active: !!g.active })),
    keys: keys.map((k) => ({ kid: k.kid, state: k.state, createdAt: Number(k.created_at), activatedAt: k.activated_at === null ? null : Number(k.activated_at), retireAfter: k.retire_after === null ? null : Number(k.retire_after) })),
    receivedEvents: Number(events?.n ?? 0), lastEventAt: events?.last === null || events?.last === undefined ? null : Number(events.last),
  };
}
