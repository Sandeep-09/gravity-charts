import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AgentRunner, publicError } from './runner.js';

const PREFIX = '/api/agents';
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function equalSecret(given, expected) {
  const a = Buffer.from(typeof given === 'string' ? given : ''); const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
function json(res, code, value) {
  const body = JSON.stringify(value);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new Error('Use Content-Type: application/json.');
  let bytes = 0, chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 24000) throw new Error('The request exceeds 24 KB.');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new Error('The request must contain valid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('The request must contain a JSON object.');
  return body;
}

export function createAgentServer({ token, runner, dataDir, env = process.env, ...runnerOptions } = {}) {
  if (typeof token !== 'string' || token.length < 24) throw new Error('GC_AGENT_TOKEN must be a private random value of at least 24 characters.');
  runner ||= new AgentRunner({ dataDir, env, ...runnerOptions });
  const streams = new Set();
  const update = value => { for (const res of streams) res.write(`event: update\ndata: ${JSON.stringify(value)}\n\n`); };
  runner.on('update', update);
  const heartbeat = setInterval(() => { for (const res of streams) res.write(': heartbeat\n\n'); }, 15000); heartbeat.unref();
  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || '';
      if (!LOOPBACK.has(req.socket.remoteAddress) || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host)) return json(res, 403, { error: 'The agent service accepts loopback requests only.' });
      if (!equalSecret(req.headers['x-gravity-agent-token'], token)) return json(res, 401, { error: 'The agent service requires its proxy token.' });
      if (req.headers.origin && req.headers.origin !== `http://${host}` && req.headers.origin !== `https://${host}`) return json(res, 403, { error: 'Cross-origin requests are not allowed.' });
      const url = new URL(req.url, `http://${host}`);
      const route = url.pathname;
      if (req.method === 'GET' && route === PREFIX + '/providers') return json(res, 200, { providers: runner.providers() });
      if (req.method === 'GET' && route === PREFIX + '/jobs') return json(res, 200, { jobs: runner.jobs() });
      if (req.method === 'GET' && route === PREFIX + '/extensions') return json(res, 200, { extensions: runner.extensions() });
      if (req.method === 'GET' && route === PREFIX + '/events') {
        if (streams.size >= 16) return json(res, 429, { error: 'Too many event subscribers.' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(`event: connected\ndata: ${JSON.stringify({ jobs: runner.jobs() })}\n\n`);
        streams.add(res); req.on('close', () => streams.delete(res)); return;
      }
      if (req.method === 'POST' && route === PREFIX + '/jobs') return json(res, 202, { job: runner.submit(await readBody(req)) });
      const detail = route.match(/^\/api\/agents\/jobs\/([a-f\d-]{36})$/);
      if (detail && req.method === 'GET') {
        const job = runner.getJob(detail[1]); return json(res, job ? 200 : 404, job ? { job } : { error: 'Build not found.' });
      }
      const action = route.match(/^\/api\/agents\/jobs\/([a-f\d-]{36})\/(cancel|retry|activate)$/);
      if (action && req.method === 'POST') {
        await readBody(req);
        if (action[2] === 'activate') {
          const result = await runner.activate(action[1]); return json(res, result ? 200 : 404, result || { error: 'Build not found.' });
        }
        const job = action[2] === 'cancel' ? runner.cancel(action[1]) : runner.retry(action[1]);
        return json(res, job ? 200 : 404, job ? { job } : { error: 'Build not found.' });
      }
      const rollback = route.match(/^\/api\/agents\/extensions\/([a-z][a-z\d_-]{2,63})\/rollback$/);
      if (rollback && req.method === 'POST') {
        const body = await readBody(req); const extensions = await runner.rollback(rollback[1], body.version);
        return json(res, extensions ? 200 : 404, extensions ? { extensions } : { error: 'Extension not found.' });
      }
      return json(res, 404, { error: 'Agent endpoint not found.' });
    } catch (error) { if (!res.headersSent) json(res, 400, { error: publicError(error) }); else res.end(); }
  });
  server.requestTimeout = 30000; server.headersTimeout = 10000;
  async function close() {
    clearInterval(heartbeat); runner.off('update', update); runner.close();
    for (const res of streams) res.end(); streams.clear();
    server.closeIdleConnections();
    await new Promise(resolve => server.close(resolve));
  }
  return { server, runner, close };
}

export function acquireLock(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lock = path.join(dataDir, 'worker.pid');
  if (fs.existsSync(lock)) {
    const pid = Number(fs.readFileSync(lock, 'utf8'));
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); throw new Error(`An agent worker is already running (PID ${pid}).`); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    fs.unlinkSync(lock);
  }
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
  return () => { try { if (fs.readFileSync(lock, 'utf8') === String(process.pid)) fs.unlinkSync(lock); } catch { /* Already removed. */ } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dataDir = path.resolve(process.env.GC_AGENT_DATA_DIR || path.join(os.homedir(), '.local/share/gravity-agents'));
  let unlock;
  try {
    unlock = acquireLock(dataDir);
    const port = Number(process.env.GC_AGENT_PORT || 8794);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('GC_AGENT_PORT must be a valid TCP port.');
    const commands = Object.fromEntries(['codex', 'claude', 'opencode', 'gemini'].flatMap(id => {
      const command = process.env[`GC_AGENT_${id.toUpperCase()}_COMMAND`];
      if (command && !path.isAbsolute(command)) throw new Error(`GC_AGENT_${id.toUpperCase()}_COMMAND must be an absolute executable path.`);
      return command ? [[id, command]] : [];
    }));
    const service = createAgentServer({ token: process.env.GC_AGENT_TOKEN, dataDir, commands,
      timeoutMs: Math.max(10000, Math.min(900000, Number(process.env.GC_AGENT_TIMEOUT_MS) || 180000)) });
    service.server.on('error', error => { console.error(publicError(error)); unlock(); process.exitCode = 1; });
    service.server.listen(port, '127.0.0.1', () => console.log(`Gravity agent runner listening on http://127.0.0.1:${port}`));
    let stopping = false;
    const stop = async () => { if (stopping) return; stopping = true; await service.close(); unlock(); };
    process.on('SIGTERM', stop); process.on('SIGINT', stop);
  } catch (error) { unlock?.(); console.error(publicError(error)); process.exitCode = 1; }
}
