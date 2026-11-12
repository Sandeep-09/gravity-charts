import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createAgentServer } from '../server.js';

const token = 'test-token-012345678901234567890123456789';
async function service(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-agent-http-'));
  const app = createAgentServer({ token, dataDir, makeInvocation: () => ({ command: process.execPath, args: [], env: {} }),
    execute: async () => ({ stdout: JSON.stringify({ schemaVersion: 1, id: 'rectangle_test', name: 'Test rectangle', kind: 'drawing', base: 'rect' }) }) });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { ...app, base, headers: { 'x-gravity-agent-token': token, 'content-type': 'application/json' } };
}

test('HTTP service enforces proxy token, loopback Host, origin and JSON content-type', async t => {
  const { base, headers } = await service(t);
  assert.equal((await fetch(base + '/api/agents/jobs')).status, 401);
  const hostStatus = await new Promise((resolve, reject) => {
    const req = http.get(base + '/api/agents/jobs', { headers: { ...headers, host: 'attacker.example' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
  });
  assert.equal(hostStatus, 403);
  assert.equal((await fetch(base + '/api/agents/jobs', { headers: { ...headers, origin: 'https://attacker.example' } })).status, 403);
  assert.equal((await fetch(base + '/api/agents/jobs', { method: 'POST', headers: { 'x-gravity-agent-token': token }, body: '{}' })).status, 400);
  const valid = await fetch(base + '/api/agents/jobs', { method: 'POST', headers, body: JSON.stringify({ prompt: 'A rectangle', autoActivate: false }) });
  assert.equal(valid.status, 202); const { job } = await valid.json(); assert.equal(job.autoActivate, false);
  assert.equal((await fetch(base + '/api/agents/jobs/' + job.id, { headers })).status, 200);
  assert.equal((await fetch(base + '/api/agents/providers', { headers })).status, 200);
  assert.deepEqual(await (await fetch(base + '/api/agents/extensions', { headers })).json(), { extensions: [] });
});

test('oversized request cannot launch a job; missing action target returns 404', async t => {
  const { base, headers, runner } = await service(t);
  const large = await fetch(base + '/api/agents/jobs', { method: 'POST', headers, body: JSON.stringify({ prompt: 'x'.repeat(25000) }) });
  assert.equal(large.status, 400); assert.equal(runner.jobs().length, 0);
  const missing = await fetch(base + '/api/agents/jobs/00000000-0000-0000-0000-000000000000/cancel', { method: 'POST', headers, body: '{}' });
  assert.equal(missing.status, 404);
});

test('service refuses to start with a short or absent proxy secret', () => {
  assert.throws(() => createAgentServer({ token: '' }), /GC_AGENT_TOKEN/);
});
