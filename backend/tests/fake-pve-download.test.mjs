import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { downloadArtifact } from './fixtures/fake-pve.mjs';

test('fake Proxmox downloads only from the drill server and never follows a redirect', async (t) => {
  const hits = [];
  const listen = async (handler) => {
    const server = createServer(handler);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    return server;
  };
  const path = '/api/recovery/artifacts/' + 'a'.repeat(64) + '/st0r-drill-0123456789ab-a1.raw';
  const other = await listen((req, res) => { hits.push('other'); res.end(); });
  const foreign = 'http://127.0.0.1:' + other.address().port + path;
  const server = await listen((req, res) => {
    hits.push(req.url);
    if (req.url.endsWith('.qcow2')) res.writeHead(302, { Location: foreign });
    res.end('disk');
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const url of [null, foreign, 'https://example.invalid' + path, base + '@example.invalid' + path,
    base + '/other', base + path + '?query', base + path + '/../other', base + path + '#fragment']) {
    await assert.rejects(downloadArtifact(url, server), /Unexpected drill artifact URL/);
  }
  await assert.rejects(downloadArtifact(base + path, null), /loopback/);
  assert.deepEqual(hits, []);
  assert.equal((await downloadArtifact(base + path, server)).toString(), 'disk');
  const redirect = path.replace('.raw', '.qcow2');
  await assert.rejects(downloadArtifact(base + redirect, server), /HTTP 302/);
  assert.deepEqual(hits, [path, redirect]);
});
