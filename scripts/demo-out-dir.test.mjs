// node --test scripts/demo-out-dir.test.mjs
// Output directories of the demo scripts (issue #134, CodeQL js/insecure-temporary-file): no predictable shared
// /tmp path by default, and an existing --out must be a real directory owned by the caller (build-demo-data.mjs
// empties it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyOutDir, prepareOutDir } from './demo/out-dir.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'st0r-outdir-test-'));
test.after(() => rmSync(scratch, { recursive: true, force: true }));

test('without --out: a new private directory each time, never the old fixed path', () => {
  const a = prepareOutDir(undefined, 'st0r-demo');
  const b = prepareOutDir('', 'st0r-demo');
  try {
    assert.notEqual(a, b);
    assert.notEqual(a, '/tmp/st0r-demo');
    assert.match(a, /st0r-demo-[A-Za-z0-9]{6}$/);
    assert.equal(statSync(a).mode & 0o777, 0o700);
    assert.equal(statSync(a).uid, process.getuid());
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

test('--out that does not exist is created with mode 0700 (parents too)', () => {
  const dir = join(scratch, 'new', 'out');
  assert.equal(prepareOutDir(dir, 'x'), dir);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test('--out that exists: accepted when it is the caller\'s directory, and emptyOutDir keeps the directory', () => {
  const dir = join(scratch, 'mine');
  mkdirSync(dir);
  writeFileSync(join(dir, 'old.txt'), 'x');
  mkdirSync(join(dir, 'sub'));
  assert.equal(prepareOutDir(dir, 'x'), dir);
  emptyOutDir(dir);
  assert.ok(existsSync(dir));
  assert.deepEqual(readdirSync(dir), []);
});

test('--out that is a symbolic link, a file, or owned by someone else is refused', () => {
  const target = join(scratch, 'target');
  mkdirSync(target);
  writeFileSync(join(target, 'keep.txt'), 'x');
  const link = join(scratch, 'link');
  symlinkSync(target, link);
  assert.throws(() => prepareOutDir(link, 'x'), /symbolic link/);
  assert.ok(existsSync(join(target, 'keep.txt')), 'the link target is untouched');
  const file = join(scratch, 'file');
  writeFileSync(file, 'x');
  assert.throws(() => prepareOutDir(file, 'x'), /not a directory/);
  if (process.getuid() !== 0 && existsSync('/var/tmp') && statSync('/var/tmp').uid !== process.getuid()) {
    // A directory owned by another user (root owns /var/tmp on Linux runners).
    assert.throws(() => prepareOutDir('/var/tmp', 'x'), /belongs to another user/);
  }
});
