import test from 'node:test';
import assert from 'node:assert/strict';
import { AlertSound, SOUND_NOTES } from '../sound.js';
import { TONES } from '../../data/alerts.js';

const flush = () => new Promise(r => setImmediate(r));

function mockAudio() {
  const log = { oscs: [], gains: [] };
  const Ctx = class {
    constructor() { this.state = 'suspended'; this.currentTime = 1; }
    async resume() { this.state = 'running'; this.onstatechange?.(); }
    createGain() {
      const g = { connect() {}, disconnect() {}, gain: { set value(v) { log.gains.push(v); }, setValueAtTime() {}, exponentialRampToValueAtTime() {} } };
      return g;
    }
    createOscillator() {
      const o = { type: 'sine', frequency: { value: 0 }, connect() {}, disconnect() {}, start(t) { o.startedAt = t; log.oscs.push(o); }, stop(t) { o.stoppedAt = t; } };
      return o;
    }
  };
  return { Ctx, log };
}

test('every tone in TONES has valid SOUND_NOTES and downward shift multiplies frequency by 0.75', async () => {
  for (const tone of Object.keys(TONES)) {
    assert.ok(Array.isArray(SOUND_NOTES[tone]) && SOUND_NOTES[tone].length > 0, `notes for ${tone}`);
    const { Ctx, log } = mockAudio();
    const s = new AlertSound({ settings: () => ({ muted: false, volume: 0.8, tone }), AudioCtx: Ctx, target: new EventTarget(), locks: null });
    await s.unlock();
    assert.equal(s.play(1), true);
    const upFreqs = log.oscs.map(o => o.frequency.value);
    assert.deepEqual(upFreqs, SOUND_NOTES[tone].map(n => n[1]), `${tone} up frequencies`);

    log.oscs.length = 0;
    assert.equal(s.play(-1), true);
    const dnFreqs = log.oscs.map(o => o.frequency.value);
    assert.deepEqual(dnFreqs, SOUND_NOTES[tone].map(n => n[1] * 0.75), `${tone} down frequencies`);
  }
});

test('per-alert tone override and silent override work locally and across tabs', async () => {
  const { Ctx, log } = mockAudio();
  const clock = { t: 10000 };
  const s = new AlertSound({ settings: () => ({ muted: false, volume: 0.6, tone: 'ping' }), AudioCtx: Ctx, target: new EventTarget(), locks: null, now: () => clock.t });
  await s.unlock();

  // Silent override plays nothing
  s.request('k1', 1, 'silent');
  assert.equal(log.oscs.length, 0);
  assert.equal(await s.preview('silent'), false);

  // Override to 'chord' (3 notes) instead of default 'ping' (1 note)
  s.request('k2', 1, 'chord');
  assert.equal(log.oscs.length, SOUND_NOTES.chord.length);
  assert.deepEqual(log.oscs.map(o => o.frequency.value), SOUND_NOTES.chord.map(n => n[1]));

  // Tab hand-off preserves tone override over BroadcastChannel
  const ends = [new EventTarget(), new EventTarget()];
  ends.forEach((end, i) => { end.postMessage = data => ends[1 - i].dispatchEvent(new MessageEvent('message', { data })); });
  const aAudio = mockAudio();
  const holder = new AlertSound({ settings: () => ({ muted: false, volume: 0.6, tone: 'ping' }), AudioCtx: aAudio.Ctx, target: new EventTarget(), locks: null, channel: ends[0], now: () => clock.t });
  await holder.unlock(); holder.holder = true;
  const sender = new AlertSound({ settings: () => ({ muted: false, volume: 0.6, tone: 'ping' }), AudioCtx: null, target: new EventTarget(), locks: { request: () => new Promise(() => {}) }, channel: ends[1], now: () => clock.t });
  clock.t += 5000;
  sender.request('k3', -1, 'beacon');
  await flush();
  assert.equal(aAudio.log.oscs.length, SOUND_NOTES.beacon.length);
  assert.deepEqual(aAudio.log.oscs.map(o => o.frequency.value), SOUND_NOTES.beacon.map(n => n[1] * 0.75));
});
