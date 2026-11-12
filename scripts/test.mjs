import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const roots = process.argv[2] ? [process.argv[2]] : ['web/src', 'server/test', 'agent/test'];
const files = [];
function visit(dir) {
  let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  for (const e of entries) { const p = join(dir, e.name); if (e.isDirectory() && e.name !== 'node_modules') visit(p); else if (e.isFile() && /\.test\.(?:m?js)$/.test(e.name)) files.push(p); }
}
for (const root of roots) visit(root);
if (!files.length) throw new Error('No tests found');
const run = spawnSync(process.execPath, ['--test', '--test-concurrency=4', ...files.sort()], { stdio: 'inherit' });
process.exit(run.status ?? 1);
