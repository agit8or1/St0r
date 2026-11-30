// node tests/no-browser-dialogs.test.mjs
// UX-4: St0r gives feedback inline. Browser alert/confirm/prompt dialogs can be suppressed (some
// HTTPS setups and "prevent this page from creating additional dialogs"), which silently turned
// confirmations into no-ops and hid errors. This keeps them out of the frontend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const src = join(import.meta.dirname, '..', 'src');
const files = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : /\.(tsx?|jsx?)$/.test(f) ? [p] : [];
});
// Drop comments and string contents so "confirm(" in text does not count.
const code = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1')
  .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');
const DIALOG = /(?<![\w.$])(?:window\.|globalThis\.)?(alert|confirm|prompt)\s*\(/;

test('the scanner finds dialogs and ignores comments and strings', () => {
  assert.ok(DIALOG.test(code("if (!confirm('Delete?')) return;")));
  assert.ok(DIALOG.test(code('window.alert(msg);')));
  assert.ok(!DIALOG.test(code("// alert('x')\nconst t = 'please confirm(it)';")));
  assert.ok(!DIALOG.test(code('setConfirm(true); handleConfirm(); api.prompt(x);')));
});

test('no browser alert, confirm or prompt dialogs in the frontend', () => {
  const found = [];
  for (const f of files(src)) {
    code(readFileSync(f, 'utf8')).split('\n').forEach((line, i) => {
      if (DIALOG.test(line)) found.push(`${relative(src, f)}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(found, [], 'use inline feedback instead');
});
