// ShellCheck gate: node .github/scripts/shellcheck-gate.mjs
//
// Runs ShellCheck on every shell script in the repository (tracked *.sh files and files with a
// sh/bash shebang): the installer, the updater and the helpers run as root on customer servers.
// Every finding fails, at every severity. A finding that is wrong or intended is silenced on its line
// with `# shellcheck disable=SCnnnn  # reason`; a directive without a reason fails too, so no
// suppression goes unexplained. A ShellCheck that does not run, or finds no scripts, is an error,
// never a clean result. Roadmap SEC-13.
import { execFileSync } from 'node:child_process';
import { readFileSync, appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export class GateError extends Error {}

/** Text safe inside a Markdown table cell: backslashes first, then pipes. */
export const cell = (text) => String(text).replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

const SHEBANG = /^#!\s*(\/usr\/bin\/env\s+)?(\/\S*\/)?(ba|da|k)?sh(\s|$)/;

/** The shell scripts among `files` (repository paths); `firstLine(path)` reads a file's first line. */
export function shellFiles(files, firstLine) {
  return files.filter((f) => !f.split('/').includes('node_modules'))
    .filter((f) => f.endsWith('.sh') || (!/\.[a-z0-9]+$/i.test(f) && SHEBANG.test(firstLine(f) || '')))
    .sort();
}

/** `# shellcheck disable=...` directives in `text` that give no reason after a second `#`. */
export function unexplained(file, text) {
  const problems = [];
  text.split('\n').forEach((line, i) => {
    const m = line.match(/#\s*shellcheck\s+disable=([A-Z0-9,]+)(.*)$/);
    if (!m) return;
    const reason = m[2].match(/^\s*#\s*(.*\S)\s*$/)?.[1] || '';
    if (reason.length < 10) problems.push(`${file}:${i + 1}: shellcheck disable=${m[1]} needs a reason (# shellcheck disable=${m[1]}  # why)`);
  });
  return problems;
}

/** Findings from ShellCheck's json1 output; throws GateError if it is not json1. */
export function parseReport(raw) {
  let doc;
  try { doc = JSON.parse(raw); } catch { throw new GateError(`ShellCheck output is not JSON: ${String(raw).slice(0, 200)}`); }
  if (!doc || !Array.isArray(doc.comments)) throw new GateError('ShellCheck output is not in the json1 format');
  return doc.comments.map((c) => ({ file: c.file, line: c.line, column: c.column, level: c.level, code: `SC${c.code}`, message: c.message }));
}

function main() {
  const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const shellcheck = process.env.SHELLCHECK || 'shellcheck';
  let version;
  try {
    version = execFileSync(shellcheck, ['--version'], { encoding: 'utf8' }).match(/version:\s*(\S+)/)?.[1];
  } catch (err) { throw new GateError(`ShellCheck did not run: ${err.message}`); }
  if (!version) throw new GateError('ShellCheck did not report a version');

  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const firstLine = (f) => { try { return readFileSync(resolve(root, f), 'utf8').split('\n', 1)[0]; } catch { return ''; } };
  const files = shellFiles(tracked, firstLine);
  if (!files.length) throw new GateError('no shell scripts found');

  const problems = files.flatMap((f) => unexplained(f, readFileSync(resolve(root, f), 'utf8')));
  let raw;
  try {
    raw = execFileSync(shellcheck, ['-x', '--source-path=SCRIPTDIR', '--format=json1', ...files], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    if (err.status !== 1 || !err.stdout) throw new GateError(`ShellCheck failed (exit ${err.status}): ${err.stderr || err.message}`);
    raw = err.stdout; // exit 1: it ran and found something
  }
  const findings = parseReport(raw);

  for (const p of problems) console.log(`::error title=ShellCheck directive::${p}`);
  for (const f of findings) console.log(`::error file=${f.file},line=${f.line},col=${f.column},title=ShellCheck ${f.code} (${f.level})::${f.message}`);
  const summary = [
    `## ShellCheck ${version}: ${files.length} scripts`, '',
    findings.length || problems.length ? `**${findings.length} finding(s), ${problems.length} unexplained directive(s).**` : 'No findings.', '',
    ...(findings.length ? ['| Location | Code | Level | Message |', '|---|---|---|---|',
      ...findings.map((f) => `| ${f.file}:${f.line} | ${f.code} | ${f.level} | ${cell(f.message)} |`), ''] : []),
    ...problems.map((p) => `- ${p}`), '',
    `Scripts: ${files.join(', ')}`, '',
  ].join('\n');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  return findings.length || problems.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.log(`::error title=ShellCheck gate::${err.message}`);
    process.exitCode = 2;
  }
}
