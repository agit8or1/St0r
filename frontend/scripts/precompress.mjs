// node scripts/precompress.mjs [distDir]   (runs after `vite build`)
//
// Writes a Brotli (.br) and a gzip (.gz) copy next to every hashed JavaScript and CSS file in dist/assets,
// once, at maximum compression. The backend serves them to browsers that accept them
// (backend/src/utils/precompressed.ts), so St0r sends compressed assets even without a compressing reverse
// proxy in front of it, at no CPU cost per request.
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = join(resolve(process.argv[2] || join(import.meta.dirname, '..', 'dist')), 'assets');
let raw = 0;
let br = 0;
let count = 0;
for (const name of readdirSync(dir)) {
  if (/\.(br|gz)$/.test(name)) { rmSync(join(dir, name)); continue; } // stale copies from an earlier build
}
for (const name of readdirSync(dir)) {
  if (!/\.(js|css)$/.test(name)) continue;
  const data = readFileSync(join(dir, name));
  if (data.length < 1024) continue; // not worth an extra file
  const b = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
  writeFileSync(join(dir, `${name}.br`), b);
  writeFileSync(join(dir, `${name}.gz`), gzipSync(data, { level: 9 }));
  raw += data.length; br += b.length; count++;
}
console.log(`precompressed ${count} assets: ${(raw / 1024).toFixed(1)} KB -> ${(br / 1024).toFixed(1)} KB brotli`);
