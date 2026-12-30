// Live series of tick or range bars. History is the recorded trades, loaded in pages and bounded.
import { Emitter, LOCAL_TZ, fmtDate, fmtHM, isDhanSymbol, sessionStart, tradeInterval } from '../../util.js';
import { sessionDelta } from './bars.js';
import { TradeBarBuilder, joinOlder, unseen } from './trade-bars.js';

export const TRADE_LIMITS = { first: 10000, page: 50000, trades: 200000, bars: 20000 };

export class TradeSeries extends Emitter {
  constructor(hub, root, tf, api, limits = TRADE_LIMITS) {
    super();
    this.hub = hub; this.root = root; this.tf = tf; this.api = api; this.limits = limits;
    this.interval = tradeInterval(tf);
    this.sym = hub.sym(root); this.refs = 0; this.bars = [];
    this.first = null; this.fromOpen = false;
    this.reset();
    this._unsub = [
      this.sym.on('trades', d => this.onTrades(d)),
      hub.feed.on('reconnect', () => { if (this.ready) this.load(); }),
      hub.feed.on('provider_reconnect', m => { if (this.ready && m.provider === 'Dhan' && isDhanSymbol(root)) this.load(); }),
    ];
    this.load();
  }
  reset() { this.rows = []; this.buffer = []; this.hasMore = true; this.loadingMore = false; this.limited = false; }
  /** Average bar length in ms: these bars have no fixed one, but the time axis needs a scale. */
  get tfms() {
    const b = this.bars, n = Math.min(b.length, 500);
    return n > 1 ? Math.max(1, (b[b.length - 1].t - b[b.length - n].t) / (n - 1)) : 60000;
  }
  async load() {
    const gen = this.gen = (this.gen || 0) + 1, again = this.ready, limited = this.limited;
    this.reset(); this.error = null;
    if (!again) this.ready = false;
    this.loading = 'bars'; this.emit('loading');
    try {
      if (this.sym.meta.kind === 'INDEX' || this.sym.meta.volumeAvailable === false) this.hasMore = false; // no trades exist
      else await this.page();
      if (gen !== this.gen) return;
      const late = unseen(this.buffer, this.rows);
      this.buffer = null; this.rows.push(...late);
      this.build();
      this.ready = true; this.loading = null;
      this.emit('reset'); this.emit('loading');
      this.fill(gen);
    } catch (e) {
      if (gen !== this.gen) return;
      if (again) { const live = this.buffer; this.buffer = null; this.rows = null; this.hasMore = false; this.limited = limited; if (live?.length) this.onTrades(live); }
      this.loading = null; this.error = String(e.message || e); this.emit('error', this.error); this.emit('loading');
      setTimeout(() => { if (gen === this.gen && this.refs > 0) this.load(); }, 3000);
    }
  }
  // Older trades up to and including the first loaded instant, so that trades sharing it are not lost.
  async page() {
    const first = this.rows[0]?.[0], limit = first == null && this.limits.first || this.limits.page; // a small first page draws sooner
    const page = (await this.api('trades', { symbol: this.root, to: first, limit })).trades || [];
    const gained = page.length && (first == null || page[0][0] < first);
    if (gained) this.rows = joinOlder(page, this.rows);
    if (!gained || page.length < limit) this.hasMore = false;
    else if (this.rows.length >= this.limits.trades) { this.rows = this.rows.slice(-this.limits.trades); this.hasMore = false; this.limited = true; }
  }
  build() {
    const { kind, size } = this.interval, root = this.root;
    const sessionOf = this.sessionOf = t => sessionStart(t, root);
    this.builder = new TradeBarBuilder({ kind, size, tick: this.sym.tick, sessionOf, coverage: isDhanSymbol(root) ? 'estimated' : undefined });
    for (const r of this.rows) this.builder.add(r);
    this.bars = this.builder.bars;
    this.first = this.rows.length ? this.rows[0][0] : null;
    // the oldest session is whole only when nothing older was left out; its first trade can come a moment after the open
    this.fromOpen = this.first != null && !this.hasMore && !this.limited && this.first < sessionOf(this.first) + 60000;
    this.trim(0);
    sessionDelta(this.bars, 0, sessionOf, this.fromOpen);
    if (!this.hasMore) this.rows = null; // only needed to add older trades in front
  }
  trim(slack) {
    const extra = this.bars.length - this.limits.bars;
    if (extra <= slack) return false;
    this.bars.splice(0, extra);
    this.first = this.bars[0].t; this.fromOpen = false; this.limited = true; this.hasMore = false; this.rows = null;
    return true;
  }
  /** Pages back to the open of the current session, one page at a time. */
  async fill(gen) {
    while (gen === this.gen && this.refs > 0 && this.hasMore && this.bars.length && !this.reached()) {
      const before = this.first; await this.loadMore();
      if (this.first === before) return;
    }
  }
  reached() { return this.first < this.sessionOf(this.bars[this.bars.length - 1].t); }
  async loadMore() {
    if (!this.ready || !this.hasMore || this.loadingMore || this.buffer || Date.now() < (this.holdUntil || 0)) return;
    const gen = this.gen, n = this.bars.length;
    this.loadingMore = true; this.emit('loading');
    try {
      await this.page();
      if (gen !== this.gen) return;
      this.build();
      this.emit('prepend', Math.max(0, this.bars.length - n));
    } catch (e) { console.warn('trades', e); this.holdUntil = Date.now() + 15000; }
    finally { if (gen === this.gen) { this.loadingMore = false; this.emit('loading'); } }
  }
  onTrades(data) {
    if (this.buffer) { this.buffer.push(...data); return; }
    if (!this.ready) return;
    const n = this.bars.length;
    for (const r of data) { this.builder.add(r); if (this.rows) this.rows.push(r); }
    if (this.first == null && data.length) this.first = data[0][0];
    if (this.rows && this.rows.length > this.limits.trades * 1.25) { this.rows = null; this.hasMore = false; this.limited = true; }
    const appended = this.bars.length > n;
    if (this.trim(this.limits.bars / 10)) { sessionDelta(this.bars, 0, this.sessionOf, false); this.emit('prepend', 0); }
    else sessionDelta(this.bars, Math.max(0, n - 1), this.sessionOf, this.fromOpen);
    this.emit('update', appended);
  }
  /** Why the bars start where they do, when that is after the session open; else null. */
  note(tz = LOCAL_TZ) {
    if (!this.ready) return null;
    if (this.sym.meta.kind === 'INDEX' || this.sym.meta.volumeAvailable === false) return 'This symbol has no recorded trades, so it has no tick or range bars';
    if (this.first == null) return 'No recorded trades yet: bars start with the next trade';
    if (this.fromOpen || this.first < this.sessionOf(this.bars[this.bars.length - 1].t)) return null;
    const at = `${fmtDate(this.first, tz)} ${fmtHM(this.first, tz)}`;
    if (this.limited) return `Bars start at ${at}: only the latest trades are kept (at most ${this.limits.trades.toLocaleString('en-US')} trades and ${this.limits.bars.toLocaleString('en-US')} bars)`;
    return this.hasMore ? `Bars start at ${at}: older trades are still loading` : `Bars start at ${at}, after the session open: earlier trades were not recorded`;
  }
  release() {
    if (--this.refs > 0) return;
    this.gen++; for (const u of this._unsub) u();
    this.hub.dropSeries(this);
  }
}
