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

/** A proxy in front of any upstream handler, with short limits. `silent` never sends a response. */
async function upstreamFixture(t, handler, opts = {}) {
  const target = http.createServer(handler);
  target.listen(0, '127.0.0.1'); await once(target, 'listening');
  const proxy = createAgentProxy({ port: target.address().port, token: 'test-secret', firstByteMs: 80, writeMs: 1000, ...opts });
  const server = http.createServer((q, s) => proxy(q, s, new URL(q.url, 'http://localhost')));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); target.closeAllConnections(); server.close(); target.close(); });
  return { base: `http://127.0.0.1:${server.address().port}/api/agents/`, target };
}
const post = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' };

test('an upstream that accepts and never replies gives a fast offline answer', async t => {
  let closed; const upstreamClosed = new Promise(resolve => { closed = resolve; });
  const f = await upstreamFixture(t, req => { req.socket.once('close', closed); });
  const started = Date.now();
  const r = await fetch(f.base + 'providers');
  assert.equal(r.status, 503); assert.ok(Date.now() - started < 900);
  const body = await r.json();
  assert.equal(body.offline, true); assert.equal(body.reason, 'timeout'); assert.match(body.error, /not responding/);
  await upstreamClosed; // The stuck connection is released, not leaked.
});
test('the default limit for reads is between three and five seconds', async t => {
  const f = await upstreamFixture(t, () => {}, { firstByteMs: undefined });
  const started = Date.now();
  assert.equal((await fetch(f.base + 'jobs')).status, 503);
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 2900 && elapsed < 5500, `took ${elapsed} ms`);
});
test('a silent event stream also fails instead of hanging', async t => {
  const f = await upstreamFixture(t, () => {});
  assert.equal((await fetch(f.base + 'events')).status, 503);
});
test('a refused connection reports the service as unreachable', async t => {
  const f = await upstreamFixture(t, () => {});
  f.target.close(); f.target.closeAllConnections();
  const r = await fetch(f.base + 'providers');
  assert.equal(r.status, 503); assert.equal((await r.json()).reason, 'unreachable');
});
test('a slow job request outlives the read limit', async t => {
  const f = await upstreamFixture(t, (_req, res) => setTimeout(() => { res.writeHead(202, { 'Content-Type': 'application/json' }); res.end('{"job":{"id":"a"}}'); }, 250));
  const r = await fetch(f.base + 'jobs', post);
  assert.equal(r.status, 202); assert.deepEqual(await r.json(), { job: { id: 'a' } });
});
test('an unconfirmed job request does not claim that it failed', async t => {
  const f = await upstreamFixture(t, () => {}, { writeMs: 80 });
  const r = await fetch(f.base + 'jobs', post);
  assert.equal(r.status, 503); assert.match((await r.json()).error, /did not confirm.*Build history/);
});
test('an open event stream and a slow response body survive past the read limit', async t => {
  const f = await upstreamFixture(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': req.url.endsWith('/events') ? 'text/event-stream' : 'application/json' });
    res.write(' '); setTimeout(() => res.end('{"late":true}'), 250);
  });
  for (const path of ['events', 'jobs']) { const r = await fetch(f.base + path); assert.equal(r.status, 200); assert.match(await r.text(), /late/); }
});
