// Turns the lines of one DataProbe recording stream (one instance folder) into trades, an L3 book and
// 1-second heatmap columns. Shared by the live ingest worker and the gz backfill process.
import { Book } from './book.js';
import { sniffType, sniffReceived, T_TRADE, T_DIFF, T_PDIFF, T_CHECKPOINT, T_SEG_START, T_SEG_END } from './lines.js';
import { fastDiff, fastCheckpoint } from './fastdepth.js';

const MAX_FILL_SECONDS = 30; // repeat the last column across short gaps only

export class StreamProcessor {
  /**
   * @param {object} o
   * @param {string} o.contract  e.g. NQZ6
   * @param {number} o.tick
   * @param {number} o.heatRange  ticks around mid
   * @param {(col:object)=>void} [o.onColumn]  called with {t, lo, hi, b, a}
   * @param {boolean} [o.ring]  keep a ring of top-20 books for cross-checking with the probe snapshot
   */
  constructor(o) {
    this.contract = o.contract;
    this.book = new Book(o.tick);
    this.heatRange = o.heatRange;
    this.onColumn = o.onColumn || null;
    this.ring = o.ring ? [] : null;
    this.keepOrders = o.keepOrders !== false; // order queues are only needed live (/api/book?orders=1)
    this.fast = o.fast !== false;
    this.maxIdx = o.maxIdx || Infinity;         // heat-only backfill: store just the first rows of each side
    this.book.maxIdx = this.maxIdx;
    this.book.keepOrders = this.keepOrders;
    this.curSec = 0;
    this.lastMs = 0;
    this.trades = [];            // [ts, price, size, side, agg, oid, session, seq]
    this.segEnded = false;
    this.segment = 0;
    this.session = '';
    this.counts = { lines: 0, trades: 0, diffs: 0, checkpoints: 0, malformed: 0, replaySkipped: 0, columns: 0, slowPath: 0 };
    this.lastError = '';
  }

  /** Process one line. Returns the event type code. */
  line(buf, s, e) {
    this.counts.lines++;
    const ms = sniffReceived(buf, s, e);
    if (ms > 0) this._clock(ms);
    const type = sniffType(buf, s, e);
    if (type === 0) return 0;
    if (this.fast && (type === T_DIFF || type === T_CHECKPOINT)) {
      try {
        if (type === T_CHECKPOINT && this.ring && this.book.known) return this._checkedCheckpoint(buf, s, e, ms);
        const r = type === T_DIFF ? fastDiff(buf, s, e, this.book, ms, this.keepOrders, this.maxIdx) : fastCheckpoint(buf, s, e, this.book, ms, this.keepOrders, this.maxIdx);
        if (r === true) {
          if (type === T_DIFF) this.counts.diffs++; else this.counts.checkpoints++;
          this._afterDepth(ms);
          return type;
        }
        if (r === 'skip') return type;
      } catch { /* fall through to JSON.parse */ }
      this.counts.slowPath++;
    }
    let ev;
    try {
      ev = JSON.parse(buf.toString('utf8', s, e));
    } catch (err) {
      this.counts.malformed++;
      this.lastError = `malformed line: ${err.message}`;
      return 0;
    }
    if (!ev || typeof ev !== 'object') return 0;
    if (ev.session) this.session = ev.session;
    const d = ev.data;
    try {
      switch (type) {
        case T_TRADE: this._trade(ev, d); break;
        case T_DIFF:
          if (d) { this.book.applyDiff(d, ms); this.counts.diffs++; this._afterDepth(ms); }
          break;
        case T_PDIFF: // price-keyed diffs are small, so plain JSON.parse is fast enough
          if (d) { this.book.applyPriceDiff(d, ms); this.counts.diffs++; this._afterDepth(ms); }
          break;
        case T_CHECKPOINT:
          if (d && d.book && d.book_known !== false) { this.book.reset(d.book, ms); this.counts.checkpoints++; this._afterDepth(ms); }
          break;
        case T_SEG_START:
          this.segEnded = false;
          if (d && d.segment) this.segment = d.segment;
          break;
        case T_SEG_END:
          this.segEnded = true;
          break;
      }
    } catch (err) {
      this.counts.malformed++;
      this.lastError = `bad ${type} event: ${err.message}`;
    }
    return type;
  }

  /**
   * Live only: before resyncing from a checkpoint, compare our book with it. The checkpoint is the recorder's own
   * "last persisted observed SDK book", so equality proves our reconstruction of the recording is exact; differences
   * from the probe's SDK snapshot then come from callbacks the probe dropped.
   */
  _checkedCheckpoint(buf, s, e, ms) {
    const fresh = new Book(this.book.tick);
    const r = fastCheckpoint(buf, s, e, fresh, ms, this.keepOrders, this.maxIdx);
    if (r === 'skip') return T_CHECKPOINT;                       // recorder does not know the book: keep ours
    if (r !== true) { this.counts.slowPath++; return this._slowCheckpoint(buf, s, e, ms); }
    const top = (b, side) => JSON.stringify(b.levels(side, 50).map((l) => [l.pt, l.size, l.count]));
    const ok = top(this.book, 'bid') === top(fresh, 'bid') && top(this.book, 'ask') === top(fresh, 'ask');
    const c = this.checkpointCheck || (this.checkpointCheck = { checks: 0, ok: 0, mismatch: 0, last: null });
    c.checks++; if (ok) c.ok++; else { c.mismatch++; c.last = { at: ms, ours: top(this.book, 'bid').slice(0, 80), theirs: top(fresh, 'bid').slice(0, 80) }; }
    fresh.version = this.book.version + 1;
    this.book = fresh;
    this.book.maxIdx = this.maxIdx;
    this.book.keepOrders = this.keepOrders;
    this.counts.checkpoints++;
    this._afterDepth(ms);
    return T_CHECKPOINT;
  }

  _slowCheckpoint(buf, s, e, ms) {
    try {
      const ev = JSON.parse(buf.toString('utf8', s, e));
      const d = ev && ev.data;
      if (d && d.book && d.book_known !== false) { this.book.reset(d.book, ms); this.counts.checkpoints++; this._afterDepth(ms); }
    } catch { this.counts.malformed++; }
    return T_CHECKPOINT;
  }

  _trade(ev, d) {
    if (!d) return;
    if (ev.replay === true) { this.counts.replaySkipped++; return; }
    const price = +d.price;
    const size = +(d.volume_float ?? d.volume);
    if (!(price > 0) || !(size > 0)) return;
    const ts = +(d.source_at_ms || ev.received_at_ms);
    if (!(ts > 0)) return;
    this.trades.push([
      ts, price, size, d.is_ask_tick ? 1 : -1,
      d.aggregate_exchange_order_id != null ? String(d.aggregate_exchange_order_id) : null,
      d.exchange_order_id != null ? String(d.exchange_order_id) : null,
      String(ev.session || this.session), +ev.seq || 0,
    ]);
    this.counts.trades++;
  }

  _afterDepth(ms) {
    if (!this.ring) return;
    const r = this.ring;
    const top = (side) => this.book.levels(side, 20).map((l) => [l.pt, l.size, l.count]);
    r.push({ ms, bids: top('bid'), asks: top('ask') });
    if (r.length > 600) r.splice(0, r.length - 400);
  }

  /** Advance the 1 s clock. Columns describe the book at the END of each second (before the first event of the next). */
  _clock(ms) {
    if (ms > this.lastMs) this.lastMs = ms;
    const s = Math.floor(ms / 1000);
    if (this.curSec === 0) { this.curSec = s; return; }
    if (s <= this.curSec) return; // arrival regressions are ignored
    if (this.book.known && this.onColumn) {
      const last = Math.min(s - 1, this.curSec + MAX_FILL_SECONDS);
      const col = this.book.heatColumn(this.heatRange);
      if (col) for (let k = this.curSec; k <= last; k++) { this.onColumn({ t: k * 1000, ...col }); this.counts.columns++; }
    }
    this.curSec = s;
  }

  /** Emit the column for the current (last) second; used at the end of a closed segment in backfill. */
  flushColumn() {
    if (this.curSec && this.book.known && this.onColumn) {
      const col = this.book.heatColumn(this.heatRange);
      if (col) { this.onColumn({ t: this.curSec * 1000, ...col }); this.counts.columns++; }
    }
  }

  drainTrades() {
    const t = this.trades;
    this.trades = [];
    return t;
  }

  /**
   * The top-20 book as of `ms`: recorded after the last depth event received at or before `ms`.
   * Null when the ring does not reach back that far. (A depth callback that changed nothing writes no
   * depth_diff, so the probe's last_depth_received_at_ms often has no event of its own.)
   */
  ringAsOf(ms) {
    if (!this.ring || !this.ring.length || this.ring[0].ms > ms) return null;
    for (let i = this.ring.length - 1; i >= 0; i--) if (this.ring[i].ms <= ms) return this.ring[i];
    return null;
  }
}
