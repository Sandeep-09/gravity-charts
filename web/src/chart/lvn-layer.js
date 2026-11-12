// Today's LVN zones for the session of the right-most visible bar, computed on the server with the
// MotiveWave "LVN Zones" rules (/api/lvn). Zones are locked once found, so they never move.
import { sessionProfileRange } from '../data/session-profile.js';
import { isNseSymbol } from '../util.js';

export async function requestLvn(args, { signal } = {}) {
  const response = await fetch('/api/lvn?' + new URLSearchParams(args), { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`LVN zones: HTTP ${response.status}`);
  return response.json();
}

export class LvnLayer {
  constructor(changed, { fetchLvn = requestLvn, now = Date.now, intervalMs = 15000 } = {}) {
    Object.assign(this, { changed, fetchLvn, now, intervalMs });
    this.status = 'off'; this.data = null; this.key = null; this.gen = 0;
  }

  update({ ts, meta = {}, tf, on }) {
    if (!on || tf >= 86400 || !Number.isFinite(ts) || isNseSymbol(meta) || isNseSymbol(meta.root)) {
      const status = !on ? 'off' : tf >= 86400 ? 'unsupported' : isNseSymbol(meta) || isNseSymbol(meta.root) ? 'cme-only' : 'off';
      if (this.key || this.status !== status) { this.close(); this.status = status; }
      return;
    }
    const range = sessionProfileRange(ts, meta, false);
    const symbol = meta.symbol || meta.root;
    const key = `${symbol}:${range.sessionStart}`;
    if (key === this.key) return;
    this.close();
    Object.assign(this, { key, symbol, range, status: 'loading' });
    void this.poll();
  }

  async poll() {
    const gen = ++this.gen;
    clearTimeout(this.timer);
    this.controller?.abort();
    const controller = this.controller = new AbortController();
    try {
      const data = await this.fetchLvn({ symbol: this.symbol, at: this.range.sessionStart }, { signal: controller.signal });
      if (gen !== this.gen) return;
      this.data = data; this.status = 'ready';
    } catch (e) {
      if (gen !== this.gen || controller.signal.aborted) return;
      this.status = this.data ? 'stale' : 'error';
    }
    this.changed();
    if (gen === this.gen && this.now() < this.range.sessionEnd) this.timer = setTimeout(() => this.poll(), this.intervalMs);
  }

  zones() { return this.status === 'ready' || this.status === 'stale' ? this.data?.zones || [] : []; }

  label() {
    switch (this.status) {
      case 'off': return '';
      case 'unsupported': return 'Intraday charts only';
      case 'cme-only': return 'NQ / GC only';
      case 'loading': return 'Loading';
      case 'error': return 'Unavailable';
    }
    const n = this.data?.zones?.length || 0, stale = this.status === 'stale' ? ' · stale' : '';
    if (!n && !this.data?.scans) return `first scan 30 min after open${stale}`;
    return `${n} today${stale}`;
  }

  close() {
    this.gen++; clearTimeout(this.timer); this.controller?.abort(); this.controller = null;
    this.key = null; this.data = null; this.status = 'off';
  }
}
