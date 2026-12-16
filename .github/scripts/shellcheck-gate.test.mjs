// node .github/scripts/shellcheck-gate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { shellFiles, unexplained, parseReport, cell, GateError } from './shellcheck-gate.mjs';

const root = join(import.meta.dirname, '..', '..');

test('finds *.sh files and extensionless files with a shell shebang, never node_modules', () => {
  const first = { 'bin/run': '#!/bin/bash', 'bin/envsh': '#!/usr/bin/env bash', 'bin/posix': '#!/bin/sh -e',
    'bin/node': '#!/usr/bin/env node', 'README': '# readme', 'tool.py': '#!/bin/sh' };
  const files = ['install.sh', 'setup/lib.sh', 'a/node_modules/x/y.sh', ...Object.keys(first)];
  assert.deepEqual(shellFiles(files, (f) => first[f]), ['bin/envsh', 'bin/posix', 'bin/run', 'install.sh', 'setup/lib.sh']);
});

test('a disable directive needs a reason after a second #', () => {
  const text = [
    'echo ok',
    '# shellcheck disable=SC2086  # the list is split on purpose',
    '# shellcheck disable=SC2016',
    'foo # shellcheck disable=SC1091,SC2034 #  short',
  ].join('\n');
  const problems = unexplained('x.sh', text);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /^x\.sh:3: shellcheck disable=SC2016 needs a reason/);
  assert.match(problems[1], /^x\.sh:4: shellcheck disable=SC1091,SC2034 needs a reason/);
});

test('reads json1 findings; anything else is an error, never a clean result', () => {
  const raw = JSON.stringify({ comments: [{ file: 'a.sh', line: 3, column: 5, level: 'warning', code: 2164, message: 'Use cd ... || exit' }] });
  assert.deepEqual(parseReport(raw), [{ file: 'a.sh', line: 3, column: 5, level: 'warning', code: 'SC2164', message: 'Use cd ... || exit' }]);
  assert.deepEqual(parseReport('{"comments":[]}'), []);
  assert.throws(() => parseReport(''), GateError);
  assert.throws(() => parseReport('[]'), /json1/);
});

test('the repository\'s shipped scripts are all covered, and every directive is explained', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const first = (f) => { try { return readFileSync(join(root, f), 'utf8').split('\n', 1)[0]; } catch { return ''; } };
  const files = shellFiles(tracked, first);
  for (const f of ['install.sh', 'deploy.sh', 'agent/install.sh', 'setup/auto-update.sh', 'setup/start-update.sh',
    'setup/st0r-helper.sh', 'setup/service-user.sh', 'scripts/sign-release.sh']) assert.ok(files.includes(f), f);
  assert.deepEqual(files.flatMap((f) => unexplained(f, readFileSync(join(root, f), 'utf8'))), []);
});

test('messages are escaped for the Markdown summary table', () => {
  assert.equal(cell('a | b \\| c'), 'a \\| b \\\\\\| c');
});
