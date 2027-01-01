import { Router, Request, Response } from 'express';
import { endpointForToken, endpointHistory } from '../services/endpointHistory.js';
import { logger } from '../utils/logger.js';

const router = Router();

/**
 * GET /api/endpoint-history, for the St0r Desktop app. No account: the bearer token from the installer names the endpoint
 * and is valid for its history only (services/endpointHistory.ts). Rate limited with the rest of /api.
 */
router.get('/', async (req: Request, res: Response): Promise<void> => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const bearer = /^Bearer (\S{1,100})$/.exec(req.get('authorization') ?? '');
    const id = await endpointForToken(bearer?.[1]);
    if (id === null) {
      res.status(401).json({ error: 'Not authorized' });
      return;
    }
    res.json({ version: 1, ...(await endpointHistory(id)) });
  } catch {
    logger.error('Failed to read an endpoint history');
    res.status(500).json({ error: 'Failed to read the history' });
  }
});

export default router;
