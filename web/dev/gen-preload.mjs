// Writes <link rel="modulepreload"> tags for every module under src/ into index.html (between the PRELOAD markers),
// so the browser fetches the whole module graph in parallel instead of level by level.
// src/indicators/ is left out: the indicator library loads after the first candles (chart/indicators.js loadRegistry).
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = [];
(function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== 'test' && p !== join(root, 'src', 'indicators')) walk(p); } else if (f.endsWith('.js')) files.push(relative(root, p)); } })(join(root, 'src'));
files.sort();
const tags = files.map(f => `  <link rel="modulepreload" href="${f}">`).join('\n');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const out = html.replace(/  <!-- PRELOAD -->[\s\S]*?<!-- \/PRELOAD -->/, `  <!-- PRELOAD -->\n${tags}\n  <!-- /PRELOAD -->`);
writeFileSync(join(root, 'index.html'), out);
console.log('preload', files.length, 'modules');
