// node backend/tests/rsync-output.test.mjs (after `npm run build` in backend/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RsyncOutput } from '../dist/services/rsyncOutput.js';

// Captured from rsync 3.2.8 (-aHAX --info=progress2 --stats --bwlimit=1024, a 3 MB file). The progress
// line never reaches 100%: the last update says 75% although every byte was sent.
const real = '\r         32,768   1%    0.00kB/s    0:00:00  \r      1,212,416  40%    1.00MB/s    0:00:01  ' +
  '\r      2,260,992  75%    1.00MB/s    0:00:00  \n\nNumber of files: 4 (reg: 2, dir: 2)\n' +
  'Total file size: 3,000,003 bytes\nTotal transferred file size: 3,000,003 bytes\nLiteral data: 3,000,003 bytes\n' +
  'Total bytes sent: 3,000,945\nTotal bytes received: 65\n\nsent 3,000,945 bytes  received 65 bytes  857,431.43 bytes/sec\n' +
  'total size is 3,000,003  speedup is 1.00\n';

function feed(chunks) {
  const out = new RsyncOutput();
  const updates = chunks.filter((c) => out.push(c)).length;
  out.end();
  return { out, updates };
}

test('the bytes sent come from the --stats total, not the last progress line', () => {
  const { out } = feed([real]);
  assert.equal(out.bytesSent, 3000945);
  assert.equal(out.progressBytes, 2260992);
  assert.equal(out.percent, 75);
});

test('the result is the same wherever the output is split into chunks', () => {
  for (let i = 1; i < real.length; i++) {
    const { out } = feed([real.slice(0, i), real.slice(i)]);
    assert.equal(out.bytesSent, 3000945, `split at ${i}`);
    assert.equal(out.progressBytes, 2260992, `split at ${i}`);
  }
  const { out, updates } = feed([...real]); // one character at a time
  assert.equal(out.bytesSent, 3000945);
  assert.equal(updates, 3, 'each progress line is reported once');
});

test('every progress line in a chunk counts, not only the first', () => {
  const { out } = feed(['\r    100   1%  x\r  5,000  50%  x\r 9,000  90%  x\r']);
  assert.equal(out.progressBytes, 9000);
  assert.equal(out.percent, 90);
});

test('without --stats the last progress figure is the fallback; a run with nothing to send is 0', () => {
  assert.equal(feed(['\r  1,000  10%  x\r  4,096  40%  x']).out.bytesSent, 4096);
  assert.equal(feed(['\n']).out.bytesSent, 0);
  assert.equal(feed(['Total bytes sent: 42\n']).out.bytesSent, 42);
});

test('a never-ending partial line is capped', () => {
  const out = new RsyncOutput();
  out.push('x'.repeat(100000));
  out.push('\r  7,000  70%  x\r');
  assert.equal(out.progressBytes, 7000);
});
