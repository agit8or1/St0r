// npm run build && node tests/precompressed-assets.test.mjs
// The backend serves the Brotli/gzip copies frontend/scripts/precompress.mjs writes next to each bundle
// (PERF-1), with the right headers, and falls back to the plain file; nothing outside /assets is reachable.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib';
import { request } from 'node:http';
import express from 'express';
import { precompressedAssets } from '../dist/utils/precompressed.js';

const dir = mkdtempSync(join(tmpdir(), 'stor-precompressed-'));
const assets = join(dir, 'assets');
mkdirSync(assets);
const js = 'export const x = "' + 'a'.repeat(5000) + '";\n';
writeFileSync(join(assets, 'index-abc.js'), js);
writeFileSync(join(assets, 'index-abc.js.br'), brotliCompressSync(js));
writeFileSync(join(assets, 'index-abc.js.gz'), gzipSync(js));
writeFileSync(join(assets, 'plain-def.css'), 'body{}');
writeFileSync(join(dir, 'secret.js.br'), 'outside assets');

const app = express();
app.use('/assets', precompressedAssets(assets));
app.use(express.static(dir));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const get = (path, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port: server.address().port, path, method, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  req.on('error', reject);
  req.end();
});

test('Brotli is preferred when the browser accepts it', async () => {
  const r = await get('/assets/index-abc.js', { 'accept-encoding': 'gzip, deflate, br' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-encoding'], 'br');
  assert.match(r.headers['content-type'], /^text\/javascript/);
  assert.match(r.headers.vary, /Accept-Encoding/);
  assert.equal(brotliDecompressSync(r.body).toString(), js);
});

test('gzip when Brotli is not accepted', async () => {
  const r = await get('/assets/index-abc.js', { 'accept-encoding': 'gzip' });
  assert.equal(r.headers['content-encoding'], 'gzip');
  assert.equal(gunzipSync(r.body).toString(), js);
});

test('the plain file without Accept-Encoding, or when there is no compressed copy', async () => {
  const r = await get('/assets/index-abc.js');
  assert.equal(r.headers['content-encoding'], undefined);
  assert.equal(r.body.toString(), js);
  assert.match(r.headers.vary, /Accept-Encoding/, 'caches keep the variants apart');
  const css = await get('/assets/plain-def.css', { 'accept-encoding': 'br' });
  assert.equal(css.headers['content-encoding'], undefined);
  assert.equal(css.body.toString(), 'body{}');
});

test('HEAD gets the same headers', async () => {
  const r = await get('/assets/index-abc.js', { 'accept-encoding': 'br' }, 'HEAD');
  assert.equal(r.headers['content-encoding'], 'br');
  assert.equal(r.body.length, 0);
});

test('only single file names under /assets are rewritten', async () => {
  for (const path of ['/assets/../secret.js', '/assets/%2e%2e/secret.js', '/assets/sub/index-abc.js']) {
    const r = await get(path, { 'accept-encoding': 'br' });
    assert.notEqual(r.headers['content-encoding'], 'br', path);
    assert.ok(!r.body.toString().includes('outside assets'), path);
  }
});
