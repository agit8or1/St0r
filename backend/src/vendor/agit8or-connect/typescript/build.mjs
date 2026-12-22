// Produce plain ESM so consumers never need to strip TypeScript inside node_modules.
import { stripTypeScriptTypes } from 'node:module';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const source = new URL('./src/',import.meta.url);
const output = new URL('./dist/',import.meta.url);
mkdirSync(output,{recursive:true});
for (const name of readdirSync(source).sort()) {
  if (!name.endsWith('.ts')) continue;
  const code = stripTypeScriptTypes(readFileSync(new URL(name,source),'utf8'))
    .replace(/(\bfrom\s+['"]\.\/[\w-]+)\.ts(['"])/g,'$1.js$2');
  if (/['"]\.\/[^'"\n]*\.ts['"]/.test(code)) throw new Error('Unconverted module reference in '+name);
  writeFileSync(new URL(name.slice(0,-3)+'.js',output),code);
}
