// Compares the reviewed statements in security/trust-inputs.json with the code in this checkout: changed enforcement
// code, defaults that no longer hold, outside addresses nobody listed, and links to files that are gone.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

const PRODUCT = /^(backend\/src|frontend\/src|agent\/src|desktop\/src|setup)\/|^(install|deploy|agent\/install)\.sh$/;
const VENDORED = /\/vendor\//;
const TEXT = /\.(ts|tsx|js|mjs|sh|cpp|h|nsi|svg|css|sha256)$/;
// What opens a connection or starts a program that does. A new file with one of these must be placed in the inventory.
const CALLER = /(?:await|return) fetch\((?!found)|\bhttps?\.(request|get)\(|\b(tls|net)\.connect\(|\btlsConnect\(|createTransport\(|new SshClient\(|spawn\('(ssh|rsync)'|execFile\('(ssh|rsync)'|sendBeacon\(|new WebSocket\(|EventSource\(/;

export const digest = (body) => createHash('sha256').update(body).digest('hex');
const read = (root, file) => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null);

export const watchedFiles = (inputs) => [...new Set(inputs.claims.flatMap((c) => c.watch ?? []))].sort();

/** Enforcement code that changed since the claims about it were last read against it. */
export function unreviewed(root, inputs) {
  return watchedFiles(inputs).flatMap((file) => {
    const claims = inputs.claims.filter((c) => c.watch?.includes(file)).map((c) => c.id).join(', ');
    const body = read(root, file);
    if (body === null) return [`${file} is gone, but these claims rest on it: ${claims}`];
    return inputs.reviewed.find((r) => r.file === file)?.sha256 === digest(body) ? [] : [`${file} changed since these claims were reviewed: ${claims}. Read them against the code, correct them, then run: node scripts/trust.mjs --reviewed ${file}`];
  });
}

/** Defaults named in the inventory must still be what the code says. */
export function wrongDefaults(root, inputs) {
  return [...inputs.claims, ...inputs.connections].flatMap((item) => (item.defaults ?? [])
    .filter((d) => !read(root, d.file)?.includes(d.text)).map((d) => `${item.id}: ${d.file} no longer contains "${d.text}"`));
}

export function outsideAddresses(root, files, inputs) {
  const out = [];
  const seen = new Set();
  for (const file of files.filter((f) => PRODUCT.test(f) && !VENDORED.test(f) && TEXT.test(f))) {
    const body = read(root, file);
    if (body === null) continue;
    for (const [, host] of body.matchAll(/https?:\/\/([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g)) {
      const name = host.toLowerCase();
      if (/^(127\.|0\.0\.0\.0$)/.test(name) || /\.(invalid|test|example)$|(^|\.)example\.(com|org|net)$/.test(name)) continue;
      seen.add(name);
      if (!(name in inputs.hosts)) out.push(`${file} names ${name}, which is not in security/trust-inputs.json (hosts)`);
    }
    // The browser's own calls go to St0r's API; an outside address there is caught above.
    if (!file.startsWith('frontend/') && CALLER.test(body) && !(file in inputs.callers)) out.push(`${file} opens connections, but is not in security/trust-inputs.json (callers)`);
  }
  const ids = new Set(inputs.connections.map((c) => c.id));
  for (const [host, use] of Object.entries(inputs.hosts)) {
    if (!seen.has(host)) out.push(`hosts lists ${host}, which the code no longer names`);
    if (use !== 'link' && use !== 'not-contacted' && !ids.has(use)) out.push(`hosts: ${host} points to the unknown connection ${use}`);
  }
  for (const [file, uses] of Object.entries(inputs.callers)) {
    if (!CALLER.test(read(root, file) ?? '')) out.push(`callers lists ${file}, which no longer opens connections`);
    for (const id of uses) if (!ids.has(id)) out.push(`callers: ${file} points to the unknown connection ${id}`);
  }
  return [...new Set(out)];
}

const slug = (heading) => heading.trim().toLowerCase().replace(/[`*]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-');

/** Relative links in the public security documents must lead to a file, and to a heading when they name one. */
export function brokenLinks(root, documents) {
  const out = [];
  for (const doc of documents) {
    const body = read(root, doc);
    if (body === null) { out.push(`${doc} is missing`); continue; }
    for (const [, target] of body.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/i.test(target)) continue;
      const [path, anchor] = target.split('#');
      const file = path ? normalize(join(dirname(doc), path)) : doc;
      if (!existsSync(join(root, file))) { out.push(`${doc} links to ${target}, which does not exist`); continue; }
      if (!anchor || !file.endsWith('.md')) continue;
      const anchors = [...read(root, file).matchAll(/^#{1,6}\s+(.*)$/gm)].map((m) => slug(m[1]));
      if (!anchors.includes(anchor)) out.push(`${doc} links to ${target}, but there is no such heading`);
    }
  }
  return out;
}
