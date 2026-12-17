// .gitleaksignore check: node .github/scripts/gitleaks-ignore-check.mjs [file]
//
// Gitleaks itself accepts any fingerprint in .gitleaksignore. This holds each entry to the same rules
// as the other security exceptions: one finding per line (commit:file:rule:line, or file:rule:line;
// never a wildcard, a whole file or a whole rule), under a comment block that gives the reason, an
// `owner:` (who answers for it and reviews it) and an `expires: YYYY-MM-DD` date that has not passed.
// A line with only `#` ends a block. Roadmap SEC-16.
import { readFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FINDING = /^(?:[0-9a-f]{40}:)?[^\s:*?]+:[a-z0-9][a-z0-9-]*:\d+$/;

/** Problems in the text of a .gitleaksignore file; `today` is YYYY-MM-DD. */
export function check(text, today = new Date().toISOString().slice(0, 10)) {
  const problems = [];
  let block = [];
  let entries = 0;
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    const where = `.gitleaksignore:${i + 1}`;
    if (line === '' || line === '#') { block = []; return; }
    if (line.startsWith('#')) {
      if (block.findings) block = [];
      block.push(line.replace(/^#\s?/, ''));
      return;
    }
    entries++;
    block.findings = true;
    if (!FINDING.test(line)) { problems.push(`${where}: "${line}" is not one finding (commit:file:rule:line)`); return; }
    const notes = block.join(' ');
    const owner = notes.match(/\bowner:\s*([^;\s][^;]*?)\s*(;|$)/i)?.[1];
    const expires = notes.match(/\bexpires:\s*(\S+)/i)?.[1]?.replace(/[;,.]$/, '');
    const reason = notes.replace(/\b(owner|expires):[^;]*;?/gi, '').trim();
    if (reason.length < 20) problems.push(`${where}: the comment above needs a reason`);
    if (!owner) problems.push(`${where}: the comment above needs "owner: <who answers for it>"`);
    if (!expires || !/^\d{4}-\d{2}-\d{2}$/.test(expires)) problems.push(`${where}: the comment above needs "expires: YYYY-MM-DD"`);
    else if (expires < today) problems.push(`${where}: expired on ${expires}; review it again`);
  });
  return { problems, entries };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2] || join(resolve(fileURLToPath(import.meta.url), '../../..'), '.gitleaksignore');
  const { problems, entries } = check(readFileSync(file, 'utf8'));
  for (const p of problems) console.log(`::error title=.gitleaksignore::${p}`);
  const summary = `.gitleaksignore: ${entries} accepted finding(s), ${problems.length} problem(s).`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n\n${problems.map((p) => `- ${p}`).join('\n')}\n`);
  process.exitCode = problems.length ? 1 : 0;
}
