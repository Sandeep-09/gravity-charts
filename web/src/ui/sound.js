// Alert sounds: short synthesized Web Audio tones, one tab at a time.
//
// Browsers keep audio blocked until the user clicks or types on the page. The AudioContext is therefore created and
// resumed inside the first gesture. Until then a sound is dropped, never queued, so unlocking cannot replay old alerts.
// Among open tabs, the one holding the Web Lock plays; the others hand it their sounds over a BroadcastChannel.
import { Emitter } from '../util.js';

const LOCK = 'gravity-alert-sound';
const GAP_MS = 1500; // at most one sound in this time
const GESTURES = ['pointerdown', 'touchend', 'click', 'keydown'];

// [start s, frequency Hz, length s, level, wave]; a downward trigger plays the same tone a fourth lower
export const SOUND_NOTES = {
  chime: [[0, 784, 0.35, 0.8, 'sine'], [0.13, 1175, 0.55, 0.7, 'sine']],
  ping: [[0, 1319, 0.3, 0.8, 'sine']],
  bell: [[0, 660, 1.3, 0.6, 'sine'], [0, 1822, 0.8, 0.22, 'sine'], [0, 3550, 0.35, 0.1, 'sine']],
  pulse: [[0, 880, 0.09, 0.7, 'triangle'], [0.15, 880, 0.09, 0.7, 'triangle'], [0.3, 880, 0.14, 0.7, 'triangle']],
  sonar: [[0, 587, 0.55, 0.7, 'sine'], [0.06, 1175, 0.45, 0.28, 'sine'], [0.24, 587, 0.4, 0.22, 'sine']],
  chord: [[0, 523.25, 0.42, 0.55, 'sine'], [0.08, 659.25, 0.44, 0.52, 'sine'], [0.16, 783.99, 0.52, 0.55, 'sine']],
  beacon: [[0, 987.77, 0.14, 0.68, 'triangle'], [0.18, 1318.51, 0.24, 0.72, 'triangle']],
  soft: [[0, 440, 0.24, 0.65, 'sine'], [0.14, 554.37, 0.32, 0.55, 'sine']],
};

export class AlertSound extends Emitter {
  // settings() -> { muted, volume, tone }; wanted() -> whether any alert could need sound
  constructor({ settings, wanted = () => true, AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext, target = globalThis.document,
    locks = globalThis.navigator?.locks, channel = null, now = Date.now }) {
    super();
    Object.assign(this, { settings, wanted, AudioCtx, target, locks, channel, now });
    this.ctx = null; this.holder = false; this.asked = false; this.release = null;
    this.lastAt = -Infinity; this.keys = [];
    this.onGesture = () => { if (this.wanted() && !this.settings().muted) this.unlock(); };
    for (const type of GESTURES) target?.addEventListener(type, this.onGesture, { capture: true, passive: true });
    channel?.addEventListener('message', e => {
      if (e.data?.type === 'sound' && this.holder) this.playOnce(e.data.key, e.data.dir, e.data.tone ?? null);
    });
  }
  // 'unsupported' | 'muted' | 'blocked' (needs a click) | 'ready'
  get state() {
    if (!this.AudioCtx || this.failed) return 'unsupported';
    if (this.settings().muted) return 'muted';
    return this.running ? 'ready' : 'blocked';
  }
  get running() { return this.ctx?.state === 'running'; }
  // Call from a user gesture. Resolves to whether audio is running.
  async unlock() {
    if (this.running) return true;
    if (!this.AudioCtx || this.failed) return false;
    try {
      if (!this.ctx) { this.ctx = new this.AudioCtx(); this.ctx.onstatechange = () => this.changed(); }
      await this.ctx.resume();
    } catch { if (!this.ctx) this.failed = true; }
    this.changed();
    return this.running;
  }
  changed() {
    if (this.running) this.claim(); else { this.release?.(); this.release = null; }
    this.emit('state', this.state);
  }
  claim() {
    if (!this.locks || this.asked) return;
    this.asked = true;
    this.locks.request(LOCK, () => {
      if (!this.running) return undefined; // audio stopped while waiting in line: let the next tab have it
      this.holder = true;
      return new Promise(resolve => { this.release = resolve; });
    }).catch(() => { this.locks = null; }).finally(() => { this.holder = false; this.asked = false; if (this.running && this.locks) this.claim(); });
  }
  // A trigger with this key happened in this tab. Optional per-alert `toneOverride` ('silent' skips sound).
  request(key, dir = 1, toneOverride = null) {
    if (this.settings().muted || toneOverride === 'silent') return;
    if (this.holder || (!this.locks && this.running)) this.playOnce(key, dir, toneOverride); // without Web Locks (plain http) each tab plays its own
    else this.channel?.postMessage({ type: 'sound', key, dir, tone: toneOverride });
  }
  playOnce(key, dir, toneOverride = null) {
    const now = this.now();
    if (this.settings().muted || toneOverride === 'silent' || !this.running || this.keys.includes(key) || now - this.lastAt < GAP_MS) return false;
    this.keys.push(key); if (this.keys.length > 50) this.keys.shift();
    this.lastAt = now;
    return this.play(dir, toneOverride);
  }
  async preview(toneOverride = null) {
    if (toneOverride === 'silent') return false;
    return (await this.unlock()) && this.play(1, toneOverride);
  }
  play(dir = 1, toneOverride = null) {
    if (toneOverride === 'silent') return false;
    const { volume, tone } = this.settings();
    if (!this.running || !(volume > 0)) return false;
    const chosen = toneOverride && Object.hasOwn(SOUND_NOTES, toneOverride) ? toneOverride : tone;
    try {
      const ctx = this.ctx, t0 = ctx.currentTime + 0.01, out = ctx.createGain();
      out.gain.value = volume * volume * 0.5; out.connect(ctx.destination);
      let left = 0;
      for (const [start, freq, length, level, wave] of SOUND_NOTES[chosen] || SOUND_NOTES.chime) {
        const osc = ctx.createOscillator(), env = ctx.createGain(), t = t0 + start;
        osc.type = wave; osc.frequency.value = dir < 0 ? freq * 0.75 : freq;
        env.gain.setValueAtTime(0.0001, t);
        env.gain.exponentialRampToValueAtTime(level, t + 0.008);
        env.gain.exponentialRampToValueAtTime(0.0001, t + length);
        osc.connect(env); env.connect(out);
        left++; osc.onended = () => { env.disconnect(); if (!--left) out.disconnect(); };
        osc.start(t); osc.stop(t + length + 0.02);
      }
      return true;
    } catch (e) { console.warn('alert sound', e); return false; }
  }
}
