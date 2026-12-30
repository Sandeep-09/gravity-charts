// Market stats: how fast it trades now, who is trading, what rests near the price, and the last 24 hours in
// 30-minute steps. A step without a recording stays empty; it is never drawn as zero.
import { API } from '../data/hub.js';
import { T } from '../chart/theme.js';
import { SidePanel, PanelCanvas, setHTML, emptyState, symbolChip } from './panel-kit.js';
import { clamp, fmtHM, fmtSigned, fmtVol, isDhanSymbol, lowerBound, store } from '../util.js';

export const SLOT = 30 * 60000, SLOTS = 48;
const BAR = 5 * 60000, SAMPLE = 30000, RATE = 10000, FLOW = 60000, MAX_TICKS = 100;

/** The 48 half hours ending with the one `now` is in, oldest first. */
export function slots(now) { const last = Math.floor(now / SLOT) * SLOT; return Array.from({ length: SLOTS }, (_, i) => last - (SLOTS - 1 - i) * SLOT); }

/**
 * Buy and sell volume of each half hour from five-minute bars; null where no bar was recorded.
 * With `closed`, only bars that had ended by `now` count (replay: a later bar holds prints from the future).
 */
export function volumeSteps(bars, now, { closed = false } = {}) {
  const from = slots(now), out = from.map(t => ({ t, v: null }));
  for (const b of bars || []) {
    const s = out[Math.floor((b.t - from[0]) / SLOT)];
    if (!s || b.t < from[0] || b.t >= now || (closed && b.t + BAR > now) || !Number.isFinite(b.v)) continue;
    if (s.v == null) Object.assign(s, { v: 0, buy: 0, sell: 0, split: true });
    s.v += b.v; s.buy += b.bv || 0; s.sell += b.sv || 0; s.close = b.c; if (b.flowCoverage === 'unavailable') s.split = false;
  }
  return out;
}
/** Resting size on each side within `ticks` of the best price; null for a one-sided or empty book. */
export function nearDepth(bids, asks, ticks) {
  if (!bids?.length || !asks?.length) return null;
  const bb = Math.max(...bids.map(r => r[0])), ba = Math.min(...asks.map(r => r[0]));
  const sum = (rows, ok) => rows.reduce((s, r) => (ok(r[0]) ? s + r[1] : s), 0);
  return { bid: sum(bids, p => p > bb - ticks), ask: sum(asks, p => p < ba + ticks) };
}
/** Average near depth over the one-second book columns that were complete by `now`; null when there is none. */
export function depthOf(cols, ticks, now = Infinity) {
  let n = 0, bid = 0, ask = 0;
  for (const c of cols || []) { const d = c.t + 1000 <= now ? nearDepth(c.b, c.a, ticks) : null; if (d) { n++; bid += d.bid; ask += d.ask; } }
  return n ? { bid: bid / n, ask: ask / n, n } : null;
}
/** Trades a second over the last 10 s, the busiest 10 s of the last 5 min, and the buy share of the last minute. */
export function pulse(tape, now) {
  const recent = tape.slice(lowerBound(tape, now - 300000, r => r[0]), lowerBound(tape, now, r => r[0]));
  if (!recent.length) return null;
  const bins = new Array(30).fill(0); let buy = 0, sell = 0;
  for (const [ts, , size, side] of recent) { bins[Math.min(29, Math.floor((now - 1 - ts) / RATE))]++; if (ts >= now - FLOW) { if (side > 0) buy += size; else if (side < 0) sell += size; } }
  return { rate: bins[0] / (RATE / 1000), peak: Math.max(...bins) / (RATE / 1000), buy, sell, share: buy + sell ? buy / (buy + sell) : null };
}

export class StatsPanel extends SidePanel {
  constructor(dock) {
    super(dock, 'stats', 'Market stats'); this.ticks = clamp(+store.get('statsTicks', 10) || 10, 1, MAX_TICKS); this.depths = new Map(); this.bars = null;
    this.body.innerHTML = `<div class="sp-scroll"><div class="st-top"><span class="st-sym"></span><label>Near price <input type="number" min="1" max="${MAX_TICKS}" value="${this.ticks}" aria-label="Ticks from the best price"> ticks</label></div>
      <div class="st-now"></div>
      <section class="st-day" aria-label="Volume, last 24 hours"><h3>Volume, last 24 hours</h3><div class="st-sum num" data-k="v"></div><div class="st-chart" data-c="v"></div></section>
      <section class="st-day" aria-label="Depth near the price, last 24 hours"><h3>Depth near the price, last 24 hours</h3><div class="st-sum num" data-k="d"></div><div class="st-chart" data-c="d"></div><p class="sp-note">Average size resting within the chosen ticks over the last 30 seconds of each half hour. Gaps were not recorded.</p></section></div>`;
    this.$ = s => this.body.querySelector(s);
    const input = this.$('input'); input.onchange = () => { this.ticks = clamp(Math.round(+input.value) || 10, 1, MAX_TICKS); input.value = this.ticks; store.set('statsTicks', this.ticks); this.render(); };
    this.at = {};
    this.boxes = ['v', 'd'].map(k => {
      const host = this.$(`[data-c=${k}]`), box = new PanelCanvas(host, (x, w, h) => this.paint(k, x, w, h), k === 'v' ? 'Buy and sell volume for each half hour' : 'Bid and ask depth for each half hour');
      host.onpointermove = e => { const r = host.getBoundingClientRect(); this.at[k] = clamp(Math.floor((e.clientX - r.left) / r.width * SLOTS), 0, SLOTS - 1); this.schedule(); };
      host.onpointerleave = () => { this.at[k] = undefined; this.schedule(); };
      return box;
    });
    this.timers.push(setInterval(() => this.schedule(), 1000), setInterval(() => this.load(), 60000));
  }
  get replayed() { return this.sym === this.app.replay?.symFor?.(this.root); }
  get now() { return this.replayed ? this.app.replay.cutoff : Date.now(); }
  get hasVolume() { return this.sym.meta.kind !== 'INDEX' && this.sym.meta.volumeAvailable !== false; }
  bind() {
    this.gen = (this.gen || 0) + 1; this.bars = null; this.error = null; this.loadedAt = 0; if (this.shown !== this.root) { this.depths.clear(); this.shown = this.root; }
    for (const ev of ['trades', 'tapeload', 'book']) this.offs.push(this.sym.on(ev, () => this.schedule()));
    this.load();
  }
  async load() {
    if (!this.sym || !this.hasVolume || this.destroyed) return;
    const gen = this.gen, now = this.now, closed = this.replayed, from = slots(now)[0], stale = () => gen !== this.gen || this.destroyed;
    this.loadedAt = now;
    try { const r = await API('bars', { symbol: this.root, tf: BAR / 1000, from, to: Math.round(now) - 1, limit: 600 }); if (stale()) return; this.bars = r.bars || []; this.error = null; }
    catch (e) { if (!stale()) { this.error = e.message; this.schedule(); } return; }
    this.schedule();
    // The book is sampled at the end of each half hour, only where bars say the market traded.
    const todo = volumeSteps(this.bars, now, { closed }).filter(s => s.v != null && !this.depths.get(s.t)?.done).reverse();
    const next = async () => {
      for (let s; (s = todo.shift()) && !stale();) {
        const end = Math.min(s.t + SLOT, now), mid = Math.round(s.close / this.sym.tick);
        try {
          const r = await API('heatmap', { symbol: this.root, from: Math.max(s.t, Math.round(end - SAMPLE)), to: Math.round(end) - 1, res: 1000, lo: mid - 3 * MAX_TICKS, hi: mid + 3 * MAX_TICKS });
          if (stale()) return; this.depths.set(s.t, { cols: (r.cols || []).filter(c => c.t < end), end, done: end === s.t + SLOT }); this.schedule();
        } catch { /* stays empty and is asked for again at the next refresh */ }
      }
    };
    await Promise.all([next(), next(), next()]);
  }
  day() {
    const now = this.now, vol = volumeSteps(this.bars, now, { closed: this.replayed });
    return { vol, depth: vol.map(s => { const e = this.depths.get(s.t); return e && e.end <= now ? depthOf(e.cols, this.ticks, now) : null; }) };
  }
  render() {
    if (!this.sym) return; setHTML(this.$('.st-sym'), symbolChip(this.sym)); const days = this.body.querySelectorAll('.st-day');
    if (!this.hasVolume) { for (const d of days) d.hidden = true; return setHTML(this.$('.st-now'), emptyState('An index has no trades or order book', 'Open the future or a stock to see its stats.')); }
    for (const d of days) d.hidden = false;
    if (this.replayed && Math.abs(this.now - this.loadedAt) >= BAR) this.load();
    const p = pulse(this.sym.tape || [], this.now), book = this.sym.book, d = book ? nearDepth(book.bids, book.asks, this.ticks) : null, share = d && d.bid + d.ask ? d.bid / (d.bid + d.ask) : null;
    const pct = v => Math.round(v * 100), gauge = (name, value, fill, detail, two) => `<div class="st-g"><span>${name}</span><b>${value}</b><div class="st-bar${two ? ' two' : ''}" role="meter" aria-label="${name}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${fill == null ? 0 : pct(fill)}" aria-valuetext="${detail}">${fill == null ? '' : `<i style="width:${pct(fill)}%"></i>`}</div><em>${detail}</em></div>`;
    const est = isDhanSymbol(this.root) ? ' (estimated)' : '';
    setHTML(this.$('.st-now'), gauge('Trades a second', p ? p.rate.toFixed(1) : '—', p ? p.rate / p.peak || 0 : null, p ? `Busiest 10 s in 5 min: ${p.peak.toFixed(1)}` : 'No trades received in the last 5 minutes')
      + gauge('Flow, last minute' + est, p?.share == null ? '—' : pct(p.share) + '% buy', p?.share ?? null, p?.share == null ? 'No trades in the last minute' : `Buy ${fmtVol(p.buy)} · Sell ${fmtVol(p.sell)}`, true)
      + gauge('Depth near the price', share == null ? '—' : pct(share) + '% bid', share, d ? `Bid ${fmtVol(d.bid)} · Ask ${fmtVol(d.ask)}` : 'No order book for this moment', true));
    this.data = this.day(); const { vol, depth } = this.data, label = i => `${fmtHM(vol[i].t, this.app.tz)} to ${fmtHM(vol[i].t + SLOT, this.app.tz)}`;
    const known = vol.filter(s => s.v != null), split = known.length && known.every(s => s.split), sum = k => known.reduce((t, s) => t + s[k], 0), i = this.at.v, j = this.at.d;
    const flow = (s, ok) => (ok ? `<span>Buy <b class="up">${fmtVol(s.buy)}</b></span><span>Sell <b class="down">${fmtVol(s.sell)}</b></span><span>Delta${est} <b>${fmtSigned(s.buy - s.sell, 0)}</b></span>` : '<span>Buy and sell not recorded</span>');
    setHTML(this.$('[data-k=v]'), i != null ? `<span>${label(i)}</span>` + (vol[i].v == null ? '<span>Not recorded</span>' : `<span>Volume <b>${fmtVol(vol[i].v)}</b></span>` + flow(vol[i], vol[i].split))
      : known.length ? `<span>Volume <b>${fmtVol(sum('v'))}</b></span>` + flow({ buy: sum('buy'), sell: sum('sell') }, split) + `<span>${known.length} of ${SLOTS} half hours</span>` : `<span>${this.error ? 'Volume could not be loaded' : this.bars ? 'Nothing recorded in these 24 hours' : 'Loading…'}</span>`);
    const got = depth.filter(Boolean).length;
    setHTML(this.$('[data-k=d]'), j != null ? `<span>${label(j)}</span>` + (depth[j] ? `<span>Bid <b class="up">${fmtVol(depth[j].bid)}</b></span><span>Ask <b class="down">${fmtVol(depth[j].ask)}</b></span>` : '<span>Not recorded</span>') : `<span>${got ? `${got} of ${SLOTS} half hours recorded` : 'No order book recorded yet'}</span>`);
    for (const b of this.boxes) b.paint();
  }
  /** Both charts: first side up, second side down, on one scale. */
  paint(kind, x, w, h) {
    if (!this.data) return; const { vol, depth } = this.data, rows = kind === 'v' ? vol.map(s => (s.v == null ? null : s.split ? [s.buy, s.sell] : [s.v, 0, true])) : depth.map(d => d && [d.bid, d.ask]);
    const H = h - 16, mid = Math.round(H / 2), css = getComputedStyle(this.el), up = css.getPropertyValue('--up'), down = css.getPropertyValue('--down'), max = Math.max(1e-9, ...rows.flatMap(r => (r ? [r[0], r[1]] : []))), step = w / SLOTS, bw = Math.max(1, step - 1.5);
    x.fillStyle = T.border; x.fillRect(0, mid, w, 1);
    rows.forEach((r, i) => {
      if (!r) return; const a = r[0] / max * (mid - 3), b = r[1] / max * (H - mid - 3); x.globalAlpha = this.at[kind] == null || this.at[kind] === i ? 1 : .45;
      x.fillStyle = r[2] ? T.text2 : up; x.fillRect(i * step, mid - a, bw, a); x.fillStyle = down; x.fillRect(i * step, mid + 1, bw, b);
    });
    x.globalAlpha = 1; x.fillStyle = T.text2; x.font = '10px Inter, sans-serif'; x.textBaseline = 'middle';
    for (const i of [0, 12, 24, 36]) { x.textAlign = 'left'; x.fillText(fmtHM(vol[i].t, this.app.tz), i * step, h - 6); }
  }
  destroy() { this.gen++; for (const b of this.boxes) b.destroy(); super.destroy(); }
}
