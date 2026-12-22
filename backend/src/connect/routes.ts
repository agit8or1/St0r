// HTTP surface of Agit8or Connect (roadmap INTG-5).
//
// connectInbound serves the peer-facing paths (/.well-known/agit8or-connect and /connect/v1/...). They answer 404
// unless Connect is enabled and the endpoint is implemented: a disabled installation must look exactly like one
// without Connect. connectAdmin is the administrators' API under /api/connect.
import { Router, type Request, type Response } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth.js';
import type { ConnectConfig } from './config.js';
import { CATALOG_SHA256, CATALOG_VERSION, KIT_SDK_VERSION, KIT_SOURCE_COMMIT } from './kit.js';

export function connectInbound(_config: ConnectConfig): Router {
  const router = Router();
  router.use((_req: Request, res: Response) => {
    res.status(404).set('Cache-Control', 'no-store').json({ error: 'not_found' });
  });
  return router;
}

export function connectAdmin(config: ConnectConfig): Router {
  const router = Router();
  router.use(authenticate, requireAdmin);
  router.get('/status', (_req: Request, res: Response) => {
    res.json({
      requested: config.requested,
      enabled: config.enabled,
      problems: config.problems,
      kit: {
        sourceCommit: KIT_SOURCE_COMMIT, sdkVersion: KIT_SDK_VERSION,
        catalogVersion: CATALOG_VERSION, catalogSha256: CATALOG_SHA256,
        role: config.kit?.role ?? null, allowedPeers: config.kit?.allowed_peers ?? [],
      },
    });
  });
  return router;
}
