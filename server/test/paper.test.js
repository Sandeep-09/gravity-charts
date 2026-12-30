import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createPaperApi, LEASE_MS, PROPOSAL_MS, PaperStore } from '../src/paper/index.js';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-paper-'));
const state = { v: 2, settings: { agent: { mode: 'confirm' } } };
const order = { symbol: 'nq', side: 'buy', type: 'limit', qty: 1, limit: 20000 };

test('only the tab with the lease can save, and a lease runs out', () => {
  const clock = { t: 1000 }, file = path.join(dir(), 'paper.json'), s = new PaperStore(file, { now: () => clock.t });
  assert.throws(() => s.act({ action: 'save', tab: 'a', rev: 0, state }), { status: 409 });
  assert.equal(s.act({ action: 'lease', tab: 'a' }).lease.mine, true);
  assert.equal(s.act({ action: 'lease', tab: 'b' }).lease.mine, false);
  assert.equal(s.act({ action: 'save', tab: 'a', rev: 0, state }).rev, 1);
  assert.throws(() => s.act({ action: 'save', tab: 'a', rev: 0, state }), { status: 409 });
  assert.equal(s.act({ action: 'lease', tab: 'b', takeover: true }).lease.mine, true);
  assert.throws(() => s.act({ action: 'save', tab: 'a', rev: 1, state }), { status: 409 });
  clock.t += LEASE_MS;
  assert.equal(s.act({ action: 'save', tab: 'b', rev: 1, state }).rev, 2, 'late, but nobody else took over');
  clock.t += LEASE_MS;
  assert.equal(s.act({ action: 'lease', tab: 'a' }).lease.mine, true);
  assert.deepEqual(new PaperStore(file).view().state, state);
});

test('an unreadable file is kept, not overwritten', () => {
  const d = dir(), file = path.join(d, 'paper.json');
  fs.writeFileSync(file, '{broken');
  assert.equal(new PaperStore(file, { now: () => 5 }).state, null);
  assert.equal(fs.readFileSync(file + '.unreadable-5', 'utf8'), '{broken');
});

test('agents can only propose; the owner decides; retries do not double', () => {
  const clock = { t: 1000 }, s = new PaperStore(path.join(dir(), 'paper.json'), { now: () => clock.t });
  const p = s.propose({ agent: 'scout', order, reason: 'test', key: 'k1' });
  assert.equal(p.status, 'waiting'); assert.equal(p.order.root, 'NQ');
  assert.equal(s.propose({ agent: 'scout', order, key: 'k1' }).id, p.id);
  assert.throws(() => s.act({ action: 'decide', tab: 'a', id: p.id, status: 'accepted' }), { status: 409 });
  s.act({ action: 'lease', tab: 'a' });
  s.act({ action: 'decide', tab: 'a', id: p.id, status: 'accepted', orderId: 'o1' });
  assert.deepEqual([p.status, p.decidedBy, p.orderId], ['accepted', 'owner', 'o1']);
  assert.throws(() => s.act({ action: 'decide', tab: 'a', id: p.id, status: 'refused' }), { status: 409 });
  const late = s.propose({ agent: 'scout', order });
  clock.t += PROPOSAL_MS; s.agentView();
  assert.equal(late.status, 'expired');
  s.act({ action: 'lease', tab: 'a' });
  s.act({ action: 'save', tab: 'a', rev: 0, state: { v: 2, settings: { agent: { mode: 'off' } } } });
  assert.throws(() => s.propose({ agent: 'scout', order }), { status: 403 });
});

test('bad proposals are refused', () => {
  const s = new PaperStore(path.join(dir(), 'paper.json'));
  for (const bad of [{}, { agent: 'a' }, { agent: '', order }, { agent: 'a', order: { ...order, qty: 1.5 } }, { agent: 'a', order: { ...order, limit: undefined } }, { agent: 'a', order: { ...order, type: 'scale' } }, { agent: 'a', order: { ...order, stopLoss: '5' } }])
    assert.throws(() => s.propose(bad), { status: 400 });
});

test('the route checks host, origin, method and content type', async () => {
  const handle = createPaperApi({ dataDir: dir() });
  const server = http.createServer(async (q, r) => { if (!await handle(q, r, new URL(q.url, 'http://x'))) { r.writeHead(404); r.end(); } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`, json = { 'Content-Type': 'application/json' };
  const code = async (p, o) => { const r = await fetch(base + p, o); await r.text(); return r.status; };
  try {
    assert.equal(await code('/api/paper'), 200);
    assert.equal(await code('/api/other'), 404);
    assert.equal(await code('/api/paper', { method: 'DELETE' }), 405);
    assert.equal(await code('/api/paper', { method: 'POST', body: '{}' }), 415);
    assert.equal(await code('/api/paper', { method: 'POST', headers: json, body: '{' }), 400);
    assert.equal(await code('/api/paper', { method: 'POST', headers: { ...json, Origin: 'http://evil.example' }, body: '{}' }), 403);
    assert.equal(await code('/api/paper/agent/orders', { method: 'POST', headers: json, body: JSON.stringify({ agent: 'a', order }) }), 202);
  } finally { server.close(); }
});

// ---- no way to a broker ---------------------------------------------------------------------
const repo = path.resolve(import.meta.dirname, '../..');
const filesIn = d => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (e.name === 'test' ? [] : filesIn(path.join(d, e.name))) : [path.join(d, e.name)])) : []);
const own = () => [...filesIn(path.join(repo, 'server/src/paper')), ...filesIn(path.join(repo, 'web/src/ui/paper'))].filter(f => /\.m?js$/.test(f));
// Every file a paper module can load, directly or through another module, must be one of these.
const HELPERS = ['web/src/util.js', 'web/src/icons.js', 'web/src/ui/popover.js', 'web/src/chart/theme.js', 'web/src/ui/themes/store.js', 'web/src/ui/themes/color-math.js', 'web/src/ui/themes/palettes.js', 'web/src/indicators/lib/color.js'];

test('paper code cannot reach a broker: every import is on a short list', () => {
  const seen = new Set(), queue = own(); assert.ok(queue.length >= 2);
  const ours = new Set(queue);
  while (queue.length) {
    const file = queue.pop(); if (seen.has(file)) continue; seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(ours.has(file) || HELPERS.includes(path.relative(repo, file)), `${file} is not allowed in paper trading`);
    assert.doesNotMatch(src, /\bimport\s*\(|\brequire\s*\(|createRequire|\beval\s*\(|new Function/, file);
    for (const [, spec] of src.matchAll(/^\s*(?:import|export)\b(?:[^'";]*?\bfrom)?\s*['"]([^'"]+)['"]/gm)) {
      if (spec.startsWith('.')) queue.push(path.resolve(path.dirname(file), spec));
      else assert.ok(['node:fs', 'node:path'].includes(spec), `${file} imports ${spec}`);
    }
  }
  assert.deepEqual([...seen].filter(f => !ours.has(f)).map(f => path.relative(repo, f)).sort(), [...HELPERS].sort(), 'the walk really followed the imports');
});

test('paper code has no network use besides its own route, and no live-trading setting', () => {
  for (const file of own()) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /https?:\/\/(?!x\b|'\s*\+\s*host)[a-z0-9]/i, `${file} names an outside address`);
    assert.doesNotMatch(src, /WebSocket|XMLHttpRequest|EventSource|sendBeacon|process\.env|access-token|credentials|dhan/i, file);
    for (const [, target] of src.matchAll(/\bfetch\w*\(([^,)]*)/g)) assert.match(target, /^(API|API \+ .*)$/, `${file} fetches ${target}`);
    for (const [, v] of src.matchAll(/\bAPI\s*=\s*([^;]+);/g)) assert.equal(v, "'/api/paper'");
  }
});
