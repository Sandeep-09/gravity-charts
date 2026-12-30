import test from 'node:test';
import assert from 'node:assert/strict';
import { AlertSound } from '../sound.js';

const flush = () => new Promise(r => setImmediate(r));
function audio({ allow = true } = {}) {
  const log = { made: 0, notes: 0, gains: [], allow };
  const node = () => ({ connect() {}, disconnect() {}, gain: { set value(v) { log.gains.push(v); }, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, frequency: {}, start() { log.notes++; }, stop() {} });
  log.Ctx = class { constructor() { log.made++; log.ctx = this; this.state = 'suspended'; this.currentTime = 0; }
    async resume() { if (!log.allow) throw new Error('blocked'); this.state = 'running'; this.onstatechange?.(); }
    createGain() { return node(); } createOscillator() { return node(); } };
  return log;
}
function lockManager() { // one exclusive lock, first come first served
  const queue = []; let busy = false;
  const next = () => { if (busy || !queue.length) return; busy = true; const { fn, resolve } = queue.shift(); Promise.resolve(fn()).then(v => { busy = false; resolve(v); next(); }); };
  return { request: (_, fn) => new Promise(resolve => { queue.push({ fn, resolve }); queueMicrotask(next); }) };
}
function make(o = {}) {
  const a = o.audio || audio(), target = new EventTarget(), clock = { t: 10000 }, settings = { muted: false, volume: 0.5, tone: 'ping', ...o.settings };
  const s = new AlertSound({ settings: () => settings, AudioCtx: a.Ctx, target, locks: o.locks || lockManager(), channel: o.channel || null, now: () => clock.t, wanted: o.wanted });
  return { s, a, target, clock, settings, click: async () => { target.dispatchEvent(new Event('pointerdown')); await flush(); await flush(); } };
}

test('blocked until a gesture; sounds before it are dropped, not replayed', async () => {
  const x = make(); assert.equal(x.s.state, 'blocked'); assert.equal(x.a.made, 0);
  for (let i = 0; i < 5; i++) x.s.request('k' + i);
  const states = []; x.s.on('state', v => states.push(v));
  await x.click(); assert.equal(x.s.state, 'ready'); assert.ok(states.includes('ready')); assert.equal(x.a.notes, 0);
  x.s.request('new'); assert.equal(x.a.notes, 1);
});
test('a refused resume stays blocked without throwing, and a later gesture works', async () => {
  const a = audio({ allow: false }), x = make({ audio: a });
  await x.click(); assert.equal(x.s.state, 'blocked'); assert.equal(await x.s.preview(), false);
  a.allow = true; await x.click(); assert.equal(x.s.state, 'ready'); assert.equal(a.made, 1);
});
test('muted or unused: no audio is opened; zero volume and mute play nothing', async () => {
  const off = make({ settings: { muted: true } }); await off.click(); assert.equal(off.a.made, 0); assert.equal(off.s.state, 'muted');
  const idle = make({ wanted: () => false }); await idle.click(); assert.equal(idle.a.made, 0);
  const x = make(); await x.click();
  x.settings.muted = true; x.s.request('a'); assert.equal(x.a.notes, 0);
  x.settings.muted = false; x.settings.volume = 0; x.s.request('b'); assert.equal(x.a.notes, 0);
  x.clock.t += 5000; x.settings.volume = 1; x.s.request('c'); x.clock.t += 5000; x.settings.volume = 0.5; x.s.request('d');
  assert.deepEqual(x.a.gains, [0.5, 0.125]);
});
test('repeated keys and bursts make one sound', async () => {
  const x = make(); await x.click();
  x.s.request('a'); x.s.request('b'); assert.equal(x.a.notes, 1);
  x.clock.t += 2000; x.s.request('a'); assert.equal(x.a.notes, 1);
  x.s.request('c'); assert.equal(x.a.notes, 2);
});
test('no Web Audio is reported, never thrown', async () => {
  const s = new AlertSound({ settings: () => ({ muted: false, volume: 1, tone: 'ping' }), AudioCtx: null, target: new EventTarget(), locks: null });
  assert.equal(s.state, 'unsupported'); s.request('a'); assert.equal(await s.preview(), false);
});
test('one of two tabs sounds, and the other takes over when its audio stops', async () => {
  const locks = lockManager(), ends = [new EventTarget(), new EventTarget()];
  ends.forEach((end, i) => { end.postMessage = data => ends[1 - i].dispatchEvent(new MessageEvent('message', { data })); });
  const a = make({ locks, channel: ends[0] }), b = make({ locks, channel: ends[1] });
  await a.click(); await b.click(); assert.deepEqual([a.s.holder, b.s.holder], [true, false]);
  a.s.request('x'); b.s.request('x'); assert.deepEqual([a.a.notes, b.a.notes], [1, 0]);
  a.clock.t += 5000; b.s.request('only-b'); assert.deepEqual([a.a.notes, b.a.notes], [2, 0]);
  a.a.ctx.state = 'suspended'; a.a.ctx.onstatechange(); await flush(); await flush();
  assert.deepEqual([a.s.holder, b.s.holder], [false, true]); b.s.request('y'); assert.equal(b.a.notes, 1);
});
