// node scripts/bundle-size.mjs [--dist dist] [--budget bundle-budget.json] [--json]
//
// Build-size check (PERF-1), run by CI after `npm run build`. It reads dist/index.html to find the
// JavaScript every visitor downloads before the first page renders (the entry script and its
// modulepreload links), measures it raw, gzip and Brotli, lists every chunk, and fails when:
//   - the initial JavaScript exceeds bundle-budget.json's entryJsGzipBytes,
//   - any chunk exceeds maxChunkBytes (Vite's own 500 kB warning size; the warning limit is not raised),
//   - the build has no precompressed copies (frontend/scripts/precompress.mjs did not run).
// The page itself (the dashboard, a few more chunks) is measured in a browser by tests/performance.test.mjs.
// With GITHUB_STEP_SUMMARY set it writes a Markdown table to the job summary.
import { readFileSync, readdirSync, statSync, existsSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';

export function measure(distDir) {
  const html = readFileSync(join(distDir, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/<script[^>]+type="module"[^>]+src="([^"]+)"|<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)]
    .map((m) => (m[1] || m[2]).replace(/^\//, ''));
  const size = (rel) => {
    const data = readFileSync(join(distDir, rel));
    return {
      file: rel, raw: data.length, gzip: gzipSync(data, { level: 9 }).length,
      brotli: brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
    };
  };
  const assets = join(distDir, 'assets');
  const chunks = readdirSync(assets).filter((f) => f.endsWith('.js')).map((f) => size(`assets/${f}`)).sort((a, b) => b.raw - a.raw);
  const initial = [...new Set(refs)].map(size);
  const sum = (list, k) => list.reduce((a, x) => a + x[k], 0);
  return {
    initial,
    initialRaw: sum(initial, 'raw'), initialGzip: sum(initial, 'gzip'), initialBrotli: sum(initial, 'brotli'),
    chunks,
    totalRaw: sum(chunks, 'raw'), totalGzip: sum(chunks, 'gzip'),
    precompressed: readdirSync(assets).filter((f) => f.endsWith('.br')).length,
  };
}

export function check(m, budget) {
  const failures = [];
  if (m.initialGzip > budget.entryJsGzipBytes) {
    failures.push(`initial JavaScript is ${kb(m.initialGzip)} KB gzip, budget ${kb(budget.entryJsGzipBytes)} KB`);
  }
  for (const c of m.chunks) {
    if (c.raw > budget.maxChunkBytes) failures.push(`${c.file} is ${kb(c.raw)} KB, limit ${kb(budget.maxChunkBytes)} KB`);
  }
  if (m.precompressed === 0) failures.push('no precompressed (.br) assets: the build did not run scripts/precompress.mjs');
  return failures;
}

const kb = (n) => (n / 1024).toFixed(1);

function report(m, budget, failures) {
  const lines = [
    '## Frontend bundle size', '',
    `| Measure | Size | Budget |`, '|---|---:|---:|',
    `| Initial JavaScript (${m.initial.length} files), raw | ${kb(m.initialRaw)} KB | |`,
    `| Initial JavaScript, gzip | ${kb(m.initialGzip)} KB | ${kb(budget.entryJsGzipBytes)} KB |`,
    `| Initial JavaScript, Brotli (what St0r sends) | ${kb(m.initialBrotli)} KB | |`,
    `| Largest chunk | ${m.chunks[0] ? `${m.chunks[0].file} ${kb(m.chunks[0].raw)} KB` : '-'} | ${kb(budget.maxChunkBytes)} KB |`,
    `| All JavaScript (${m.chunks.length} chunks), raw / gzip | ${kb(m.totalRaw)} / ${kb(m.totalGzip)} KB | |`,
    '', failures.length ? `**Over budget:**\n${failures.map((f) => `- ${f}`).join('\n')}` : 'Within budget.', '',
    '<details><summary>Chunks</summary>', '', '| Chunk | Raw | Gzip | Initial |', '|---|---:|---:|:---:|',
    ...m.chunks.map((c) => `| ${c.file} | ${kb(c.raw)} KB | ${kb(c.gzip)} KB | ${m.initial.some((i) => i.file === c.file) ? 'yes' : ''} |`),
    '', '</details>', '',
  ];
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
  const root = resolve(import.meta.dirname, '..');
  const dist = resolve(root, arg('--dist', 'dist'));
  const budget = JSON.parse(readFileSync(resolve(root, arg('--budget', 'bundle-budget.json')), 'utf8'));
  if (!existsSync(join(dist, 'index.html')) || !statSync(join(dist, 'assets')).isDirectory()) {
    console.error(`no build in ${dist}: run npm run build first`);
    process.exit(2);
  }
  const m = measure(dist);
  const failures = check(m, budget);
  if (process.argv.includes('--json')) console.log(JSON.stringify({ ...m, failures }, null, 2));
  else console.log(report(m, budget, failures));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report(m, budget, failures));
  for (const f of failures) console.log(`::error title=Bundle size::${f}`);
  process.exit(failures.length ? 1 : 0);
}
