// launchd entry point. Keep the proxy secret in a private configuration file, outside Git/plists.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const configPath = process.env.GC_AGENT_CONFIG || join(homedir(), '.config/gravity/agents.json');
const config = JSON.parse(readFileSync(configPath, 'utf8'));
for (const [key, value] of Object.entries(config)) if (!/^GC_AGENT_[A-Z_]+$/.test(key) || typeof value !== 'string') throw new Error('Invalid private agent configuration');
const repo = fileURLToPath(new URL('../', import.meta.url));
const child = spawn(process.execPath, ['agent/server.js'], { cwd: repo, env: { ...process.env, ...config }, stdio: 'inherit' });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
