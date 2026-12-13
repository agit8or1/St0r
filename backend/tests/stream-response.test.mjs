// npm run build && node tests/stream-response.test.mjs
// Downloads (backup files, images, database backups, installers) stream through
// streamToResponse. With source.pipe(res) a client that disconnected left the
// source open (a file descriptor per aborted download) and a read error with no
// listener crashed the process; a res.write() loop ignored backpressure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, get } from 'node:http';
import { once } from 'node:events';
import { Readable, Writable } from 'node:stream';
import { streamToResponse, streamFetchBody, responseClosed } from '../dist/utils/streamResponse.js';

function endlessSource() {
  // Produces data for as long as it is read; records whether it was destroyed.
  const src = new Readable({ read() { this.push(Buffer.alloc(64 * 1024, 1)); } });
  return src;
}

test('a client disconnect destroys the source and resolves false', async () => {
  let source;
  let outcome;
  const server = createServer(async (_req, res) => {
    source = endlessSource();
    outcome = streamToResponse(source, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await new Promise((resolve) => {
      const req = get(`http://127.0.0.1:${server.address().port}/`, (res) => {
        res.once('data', () => { req.destroy(); resolve(); });
      });
      req.on('error', () => {});
    });
    assert.equal(await outcome, false);
    assert.equal(source.destroyed, true, 'the source is closed, not left paused');
  } finally {
    server.close();
  }
});

test('backpressure: a slow receiver keeps memory bounded', async () => {
  let produced = 0;
  const total = 64 * 1024 * 1024; // 64 MiB offered
  const src = new Readable({
    read() {
      if (produced >= total) return this.push(null);
      produced += 64 * 1024;
      this.push(Buffer.alloc(64 * 1024));
    },
  });
  let received = 0;
  const slow = new Writable({
    highWaterMark: 64 * 1024,
    write(chunk, _e, cb) { received += chunk.length; setImmediate(cb); },
  });
  const done = streamToResponse(src, slow);
  await new Promise((r) => setTimeout(r, 50));
  // Without backpressure the whole 64 MiB would be read up front.
  assert.ok(produced - received < 4 * 1024 * 1024, `read ahead ${produced - received} bytes`);
  assert.equal(await done, true);
  assert.equal(received, total);
});

test('a source error rejects and destroys the response instead of crashing', async () => {
  const src = new Readable({ read() { this.destroy(new Error('EIO')); } });
  const sink = new Writable({ write(_c, _e, cb) { cb(); } });
  await assert.rejects(streamToResponse(src, sink), /EIO/);
  assert.equal(sink.destroyed, true);
  assert.equal(responseClosed(sink), true);
});

test('fetch bodies stream through, and a missing body just ends the response', async () => {
  const chunks = [];
  const sink = new Writable({ write(c, _e, cb) { chunks.push(c); cb(); } });
  const body = new Response('installer-bytes').body;
  assert.equal(await streamFetchBody(body, sink), true);
  assert.equal(Buffer.concat(chunks).toString(), 'installer-bytes');
  const empty = new Writable({ write(_c, _e, cb) { cb(); } });
  assert.equal(await streamFetchBody(null, empty), true);
  assert.equal(empty.writableEnded, true);
});
