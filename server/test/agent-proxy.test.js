import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createAgentProxy } from '../src/agent-proxy.js';

async function fixture(t, opts = {}) {
  const calls = [];
  const target = http.createServer(async (req, res) => { let body = ''; for await (const c of req) body += c; calls.push({ url: req.url, token: req.headers['x-gravity-agent-token'], origin: req.headers.origin, body }); res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true}'); });
  target.listen(0, '127.0.0.1'); await once(target, 'listening');
  const proxy = createAgentProxy({ port: target.address().port, token: 'test-secret', ...opts });
  const server = http.createServer((q, s) => proxy(q, s, new URL(q.url, 'http://localhost')));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); target.closeAllConnections(); server.close(); target.close(); });
  return { base: `http://127.0.0.1:${server.address().port}`, calls };
}
test('proxy sends the server token and body, never a browser credential', async t => {
  const f = await fixture(t);
  const r = await fetch(f.base + '/api/agents/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: f.base, 'X-Gravity-Agent-Token': 'forged' }, body: '{"prompt":"rectangle"}' });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
  assert.deepEqual(f.calls, [{ url: '/api/agents/jobs', token: 'test-secret', origin: undefined, body: '{"prompt":"rectangle"}' }]);
});
test('cross-origin and simple form mutations never reach the runner', async t => {
  const f = await fixture(t);
  for (const headers of [{ 'Content-Type': 'application/json', Origin: 'https://evil.invalid' }, { 'Content-Type': 'text/plain' }, { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' }]) {
    const r = await fetch(f.base + '/api/agents/jobs', { method: 'POST', headers, body: '{}' });
    assert.ok([403,415].includes(r.status));
  }
  assert.equal(f.calls.length, 0);
});
test('missing runner configuration fails without touching chart routes', async t => {
  const f = await fixture(t, { token: '' });
  assert.equal((await fetch(f.base + '/api/agents/providers')).status, 503); assert.equal(f.calls.length, 0);
});
test('a rebinding Host and matching Origin cannot use the private runner token', async t => {
  const f = await fixture(t);
  const r = await fetch(f.base + '/api/agents/jobs', { method: 'POST', headers: { Host: 'attacker.example:8791', Origin: 'http://attacker.example:8791', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403); assert.equal(f.calls.length, 0);
});
test('body limit is enforced before forwarding', async t => {
  const f = await fixture(t, { maxBody: 10 });
  const r = await fetch(f.base + '/api/agents/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'x'.repeat(50) }) });
  assert.equal(r.status, 413); assert.equal(f.calls.length, 0);
});
