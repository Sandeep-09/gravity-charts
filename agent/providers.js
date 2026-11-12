import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,149}$/;
export const PROVIDERS = Object.freeze([
  { id: 'codex', name: 'Codex', command: 'codex', modelHint: 'Use the configured Codex model, or enter a model id.' },
  { id: 'claude', name: 'Claude Code', command: 'claude', modelHint: 'Use the configured Claude model, or enter a model id.' },
  { id: 'opencode', name: 'OpenCode', command: 'opencode', modelHint: 'provider/model#variant, e.g. your configured DeepSeek model.' },
  { id: 'gemini', name: 'Gemini CLI', command: 'gemini', modelHint: 'Use the configured Gemini model, or enter a model id.' },
]);

export function validateModel(model) {
  if (model == null || model === '') return '';
  if (typeof model !== 'string' || !MODEL.test(model)) throw new Error('Invalid model id. Use letters, numbers and model-id punctuation only.');
  return model;
}

function executable(command, env = process.env) {
  if (path.isAbsolute(command)) {
    try { fs.accessSync(command, fs.constants.X_OK); return command; } catch { return null; }
  }
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    const candidate = path.join(dir, command);
    try { fs.accessSync(candidate, fs.constants.X_OK); if (fs.statSync(candidate).isFile()) return candidate; } catch { /* Continue PATH search. */ }
  }
  return null;
}

export function safeEnvironment(source = process.env) {
  const names = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME',
    'CODEX_HOME', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
    'CLAUDE_CODE_OAUTH_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT',
    'GOOGLE_CLOUD_LOCATION', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'];
  const env = Object.fromEntries(names.filter(n => typeof source[n] === 'string').map(n => [n, source[n]]));
  env.TERM = 'dumb'; env.NO_COLOR = '1';
  return env;
}

export function providerList({ env = process.env, commands = {} } = {}) {
  return PROVIDERS.map(provider => ({ ...provider, available: !!executable(commands[provider.id] || provider.command, env),
    authentication: 'Uses this worker account’s existing CLI login. Availability does not verify authentication.' }));
}

export function invocation(providerId, { model = '', cwd, commands = {}, env = process.env, sourceMode = false, outputPath = path.join(cwd, 'response.txt') } = {}) {
  const provider = PROVIDERS.find(p => p.id === providerId);
  if (!provider) throw new Error('Unknown agent provider.');
  model = validateModel(model);
  const command = executable(commands[providerId] || provider.command, env);
  if (!command) throw new Error(`${provider.name} is not installed on this worker. Install and authenticate its CLI on the worker first.`);
  let args;
  const childEnv = safeEnvironment(env);
  switch (providerId) {
    case 'codex': args = ['exec', '--ignore-user-config', '--ignore-rules', '--sandbox', sourceMode ? 'workspace-write' : 'read-only', ...(!sourceMode ? ['-c', 'features.shell_tool=false'] : []), '-c', 'web_search="disabled"', '--skip-git-repo-check', '--ephemeral', '--color', 'never', '-o', outputPath, ...(model ? ['--model', model] : []), '-']; break;
    case 'claude': args = ['--print', '--restricted', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', '', '--permission-prompts', 'none', '--no-session-persistence', '--output-format', 'json', ...(model ? ['--model', model] : [])]; break;
    case 'opencode':
      args = ['--standalone', 'run', '--format', 'json', ...(model ? ['--model', model] : [])];
      childEnv.OPENCODE_CONFIG_CONTENT = JSON.stringify({ permission: { '*': 'deny' }, mcp: {} });
      break;
    case 'gemini': args = ['--approval-mode', 'plan', '--policy', fileURLToPath(new URL('./no-tools.toml', import.meta.url)), '--admin-policy', fileURLToPath(new URL('./no-tools.toml', import.meta.url)), '--output-format', 'json', ...(model ? ['--model', model] : []), '--prompt', 'Return the requested Gravity extension JSON from the specification on stdin. Do not use tools.']; break;
  }
  return { command, args, env: childEnv };
}

export function runChild({ command, args, cwd, env, prompt, signal, timeoutMs = 180000, maxBytes = 256000, onProgress = () => {} }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('Build cancelled.')); return; }
    const child = spawn(command, args, { cwd, env, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', bytes = 0, failure = null, settled = false, forceTimer = null;
    const kill = () => {
      if (!child.pid) return;
      try { process.platform === 'win32' ? child.kill('SIGTERM') : process.kill(-child.pid, 'SIGTERM'); } catch { /* Already exited. */ }
      forceTimer = setTimeout(() => { try { process.platform === 'win32' ? child.kill('SIGKILL') : process.kill(-child.pid, 'SIGKILL'); } catch { /* Already exited. */ } }, 1000);
      forceTimer.unref();
    };
    const abort = () => { failure = new Error('Build cancelled.'); kill(); };
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => { failure = new Error(`The agent exceeded the ${Math.round(timeoutMs / 1000)} second build limit.`); kill(); }, timeoutMs);
    const finish = (error, result) => {
      if (settled) return; settled = true;
      clearTimeout(timer); signal?.removeEventListener('abort', abort);
      error ? reject(error) : resolve(result);
    };
    const take = (chunk, stream) => {
      bytes += chunk.length;
      if (bytes > maxBytes) { failure = new Error('The agent exceeded the output limit.'); kill(); return; }
      if (stream === 'stdout') stdout += chunk.toString(); else stderr += chunk.toString();
      // Status is intentionally content-free; agent transcripts can contain private information.
      onProgress({ bytes, stream });
    };
    child.stdout.on('data', chunk => take(chunk, 'stdout'));
    child.stderr.on('data', chunk => take(chunk, 'stderr'));
    child.stdin.on('error', () => {});
    child.on('error', error => finish(error));
    child.on('close', (code, exitSignal) => {
      // A completed CLI must not leave background subprocesses behind in its owned group.
      if (process.platform !== 'win32' && child.pid) kill();
      finish(failure || (code !== 0 ? new Error(`Agent exited with ${exitSignal || code}. ${stderr.slice(-1200)}`) : null), { stdout, stderr, code });
    });
    child.stdin.end(prompt);
  });
}
