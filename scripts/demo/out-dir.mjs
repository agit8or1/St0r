// Output directories for the demo scripts (issue #134, CodeQL js/insecure-temporary-file).
// Without --out a fresh private directory is made (mkdtemp, mode 0700), so nobody else on the machine can create
// it first or plant links in it. A given --out is created with mode 0700 when missing; an existing one must be a
// real directory (not a symbolic link) owned by the current user, because build-demo-data.mjs empties it.
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export function prepareOutDir(out, prefix) {
  if (!out) return mkdtempSync(join(tmpdir(), `${prefix}-`));
  const dir = resolve(out);
  mkdirSync(dirname(dir), { recursive: true });
  try {
    mkdirSync(dir, { mode: 0o700 });
    return dir;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  const st = lstatSync(dir);
  if (st.isSymbolicLink()) throw new Error(`${dir} is a symbolic link; give a real directory with --out`);
  if (!st.isDirectory()) throw new Error(`${dir} exists and is not a directory`);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
    throw new Error(`${dir} belongs to another user; give a directory you own with --out`);
  }
  return dir;
}

/** Removes everything inside a directory prepareOutDir returned, keeping the directory itself. */
export function emptyOutDir(dir) {
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true });
}
