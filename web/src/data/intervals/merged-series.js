// Intervals the server does not store, built from the longest stored one that divides them.
// The base series does the requests, live trades, reconnects and paging; this one only merges its bars.
import { DAY, Emitter, barTime, sessionStart, fmtDate, fmtHM, LOCAL_TZ } from '../../util.js';
import { mergeBars, sessionDelta } from './bars.js';

export class MergedSeries extends Emitter {
  constructor(hub, root, tf, baseTf) {
    super();
    this.hub = hub; this.root = root; this.tf = tf; this.tfms = tf * 1000;
    this.sym = hub.sym(root); this.refs = 0; this.bars = [];
    const base = this.base = hub.getSeries(root, baseTf);
    this._unsub = [
      base.on('reset', () => { this.bars = []; this.build(); this.emit('reset'); }),
      base.on('prepend', () => { const n = this.bars.length; this.build(); this.emit('prepend', this.bars.length - n); }),
      base.on('update', (appended, since) => { const n = this.bars.length; this.build(since); this.emit('update', this.bars.length > n, since); }),
      base.on('loading', () => this.emit('loading')),
      base.on('error', e => this.emit('error', e)),
    ];
    if (base.ready) this.build();
  }
  get ready() { return this.base.ready; }
  get error() { return this.base.error; }
  get loading() { return this.base.loading; }
  get buffer() { return this.base.buffer; }
  get hasMore() { return this.base.hasMore; }
  get loadingMore() { return this.base.loadingMore; }
  build(since) {
    const from = mergeBars(this.bars, this.base.bars, t => barTime(t, this.tf, this.root), since);
    if (this.tf >= 86400) sessionDelta(this.bars, from, () => 0, true); // whole sessions: one running total, as on 1D
    else sessionDelta(this.bars, from, t => sessionStart(t, this.root), this.fromOpen());
  }
  fromOpen() { const b = this.base.bars[0]; return !b || b.t <= sessionStart(b.t, this.root); }
  loadMore(want = 0) { return this.base.loadMore(want * Math.max(1, Math.round(this.tf / this.base.tf))); }
  resync() { return this.base.resync(); }
  /** Says when the oldest bar may be built from only part of its time, or null. */
  note(tz = LOCAL_TZ) {
    const first = this.base.bars[0];
    if (!first) return null;
    let open = this.bars[0].t;
    while (this.tf > 86400 && [0, 6].includes(new Date(open + DAY / 2).getUTCDay())) open += DAY; // a month can begin on a weekend
    if (first.t <= open) return null;
    return `The first bar may be incomplete: history is loaded from ${fmtDate(first.t, tz)} ${fmtHM(first.t, tz)}`;
  }
  release() {
    if (--this.refs > 0) return;
    for (const u of this._unsub) u();
    this.base.release(); this.hub.dropSeries(this);
  }
}
