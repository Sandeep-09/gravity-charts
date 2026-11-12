import { sessionProfileRange } from '../data/session-profile.js';

export class SessionProfileLayer {
  constructor(store, changed) {
    this.store = store; this.changed = changed; this.handle = null;
    this.status = 'off'; this.profile = null;
  }

  update({ ts, meta, tf, svpOn, svpInputs = {} }) {
    if (!svpOn || tf >= 86400 || !Number.isFinite(ts)) {
      this.close(); this.status = tf >= 86400 && svpOn ? 'unsupported' : 'off'; return;
    }
    const range = sessionProfileRange(ts, meta, svpInputs.rthOnly);
    const spec = { ...range, symbol: meta.symbol || meta.root, va: svpInputs.va ?? 70 };
    const key = JSON.stringify([spec.symbol, spec.start, spec.end, spec.mode, spec.va]);
    if (key !== this.key) {
      this.close(); this.key = key; this.range = range; this.status = 'loading';
      this.handle = this.store.subscribe(spec, () => { this.receive(); this.changed(); });
    }
    this.receive();
  }

  receive() {
    const profile = this.handle?.snapshot();
    if (!profile) return;
    this.profile = profile; this.status = profile.status;
  }

  label() {
    if (this.status === 'off') return '';
    if (this.status === 'unsupported') return 'Intraday charts only';
    if (this.status === 'loading') return 'Loading session';
    if (this.status === 'waiting') return 'Session not started';
    if (this.status === 'stale') return 'Stale · reconnecting';
    if (this.status === 'error') return 'Session unavailable';
    return `${this.profile?.developing ? 'developing' : 'recorded'} · ${this.range.mode}`;
  }

  close() {
    this.handle?.release(); this.handle = null; this.key = null;
    this.profile = null; this.status = 'off';
  }
}
