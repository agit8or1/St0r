import { readdirSync } from 'fs';
import { extname } from 'path';
import type { NextFunction, Request, Response } from 'express';

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
};

/**
 * Serves the Brotli or gzip copy of a frontend asset (written at build time by
 * frontend/scripts/precompress.mjs) to browsers that accept it. Mount it on /assets in front of
 * express.static: it only rewrites the URL to `<file>.br` / `<file>.gz` and sets the headers, so
 * caching, ranges and HEAD behave exactly as for the plain file, which is still served when no
 * compressed copy exists or the browser does not accept one.
 *
 * The compressed copies are listed once, when the backend starts: the build output only changes with
 * an update, which restarts the service, so requests never touch the file system here. A copy missing
 * from the list just means the plain file is served.
 */
export function precompressedAssets(assetsDir: string) {
  let files: Set<string>;
  try {
    files = new Set(readdirSync(assetsDir).filter((f) => f.endsWith('.br') || f.endsWith('.gz')));
  } catch {
    files = new Set(); // no frontend build (development): plain files only
  }
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    // One hashed file name directly under /assets: no subdirectories, no dot segments.
    const m = /^\/([A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:js|css))$/.exec(req.path);
    if (!m || m[1].includes('..')) return next();
    const accepts = String(req.headers['accept-encoding'] || '');
    const encoding = /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : null;
    res.vary('Accept-Encoding');
    if (!encoding) return next();
    const suffix = encoding === 'br' ? '.br' : '.gz';
    if (!files.has(m[1] + suffix)) return next();
    res.setHeader('Content-Encoding', encoding);
    res.setHeader('Content-Type', TYPES[extname(m[1])]);
    req.url = `/${m[1]}${suffix}`;
    next();
  };
}
