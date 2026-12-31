// W3 parity indicators that read resting liquidity: order-book depth, resting-liquidity profile and
// the bid/ask imbalance oscillator. Live frames come from the shared hub (parity-live-browser),
// history from /api/heatmap through the host's request cache, and tests may pass ctx.book / ctx.heat.
import { alpha, pick } from "./lib/color.js";
import { emptyResult, inp, line, noteBox } from "./lib/common.js";
import { colorList } from "./tone.js";
import { nan, sma } from "./lib/math.js";
import { liveBook, liveBookFrames, liveHeatColumns, heatRange } from "./parity-live.js";

const sizeOf = row => Array.isArray(row) && Number.isFinite(row[1]) && row[1] > 0 ? row[1] : 0;
const ptOf = row => Array.isArray(row) ? Number(row[0]) : NaN;

/** Best bid/ask, mid and total size within `ticks` of the mid on each side. */
export function bookTotals(book, ticks) {
  const bids = Array.isArray(book?.bids) ? book.bids : [];
  const asks = Array.isArray(book?.asks) ? book.asks : [];
  let bidPt = -Infinity, askPt = Infinity;
  for (const row of bids) { const p = ptOf(row); if (Number.isFinite(p)) bidPt = Math.max(bidPt, p); }
  for (const row of asks) { const p = ptOf(row); if (Number.isFinite(p)) askPt = Math.min(askPt, p); }
  const mid = Number.isFinite(bidPt) && Number.isFinite(askPt) && bidPt <= askPt ? (bidPt + askPt) / 2 : NaN;
  if (!Number.isFinite(mid)) return { bid: NaN, ask: NaN, mid: NaN, bidPt: NaN, askPt: NaN };
  let bid = 0, ask = 0;
  for (const row of bids) { const p = ptOf(row); if (Number.isFinite(p) && mid - p <= ticks && p <= mid) bid += sizeOf(row); }
  for (const row of asks) { const p = ptOf(row); if (Number.isFinite(p) && p - mid <= ticks && p >= mid) ask += sizeOf(row); }
  return { bid, ask, mid, bidPt, askPt };
}

/** Same totals for a heatmap column {t, b:[[pt,size]], a:[[pt,size]]}. */
export function heatTotals(col, ticks) {
  return bookTotals({ bids: col?.b || [], asks: col?.a || [] }, ticks);
}

/** Imbalance in percent: +100 = only bids, -100 = only asks. */
export function imbalance(bid, ask) {
  const t = bid + ask;
  return t > 0 ? ((bid - ask) / t) * 100 : NaN;
}

function barSpan(bars, i) {
  if (i + 1 < bars.length) return Math.max(1, bars[i + 1].t - bars[i].t);
  return i > 0 ? Math.max(1, bars[i].t - bars[i - 1].t) : 1;
}

function barIndexAt(bars, t) {
  let a = 0, z = bars.length;
  while (a < z) { const m = (a + z) >> 1; if (bars[m].t <= t) a = m + 1; else z = m; }
  return a - 1;
}

/**
 * Per-bar average bid/ask depth. Heat columns cover history (one column per chart bar); live book
 * frames replace the current bar so the newest value is not a full bar behind.
 */
export function depthSeries(bars, { frames = [], columns = [], ticks = 25, from = 0 } = {}) {
  const n = bars.length;
  const bid = nan(n), ask = nan(n);
  const bidN = new Int32Array(n), askN = new Int32Array(n);
  const take = (i, t, totals) => {
    if (i < 0 || i >= n || !Number.isFinite(totals.bid) || !Number.isFinite(totals.ask)) return;
    if (!(bidN[i] + askN[i])) { bid[i] = 0; ask[i] = 0; }
    bid[i] += totals.bid; ask[i] += totals.ask;
    bidN[i]++; askN[i]++;
  };
  for (const col of columns) {
    const i = barIndexAt(bars, col.t);
    if (i < 0 || i < from) continue;
    if (col.t >= bars[i].t + barSpan(bars, i)) continue;
    take(i, col.t, heatTotals(col, ticks));
  }
  for (const f of frames) {
    const i = barIndexAt(bars, f.ts ?? f.t);
    if (i < 0 || i < from) continue;
    if ((f.ts ?? f.t) >= bars[i].t + barSpan(bars, i)) continue;
    if (i < n - 1) continue; // only the newest bar gets live frames; history comes from heat columns
    take(i, f.ts ?? f.t, bookTotals(f, ticks));
  }
  for (let i = 0; i < n; i++) {
    if (bidN[i]) bid[i] /= bidN[i];
    if (askN[i]) ask[i] /= askN[i];
  }
  return { bid, ask };
}

function heatColumnsFrom(ctx, symbol, bars, lookback, chartTf) {
  if (Array.isArray(ctx.heat)) return ctx.heat;
  if (Array.isArray(ctx.heat?.cols)) return ctx.heat.cols;
  if (!bars.length) return [];
  const tfms = Math.max(1000, (Number(chartTf) || 60) * 1000);
  const from = bars[Math.max(0, bars.length - Math.max(2, lookback))].t;
  const to = bars[bars.length - 1].t + tfms;
  const cached = heatRange(symbol, from, to, tfms, 15000);
  const cols = Array.isArray(cached?.value?.cols) ? cached.value.cols : [];
  const live = liveHeatColumns(symbol).filter(c => c.t >= from);
  return cols.length ? cols : live;
}

function bookFramesFrom(ctx, symbol) {
  if (Array.isArray(ctx.book)) return ctx.book;
  if (ctx.book && Array.isArray(ctx.book.bids)) return [ctx.book];
  const frames = liveBookFrames(symbol);
  return frames.length ? frames : liveBook(symbol) ? [liveBook(symbol)] : [];
}

export const orderBookDepth = {
  id: "orderbookdepth", title: "Order Book Depth", group: "Order Flow", position: "pane",
  needs: ["bars", "book"],
  titleInputs: ["ticks"],
  description: "Total resting bid and ask size within a tick band around the mid, one value per bar. Bids are drawn above zero and asks below; history comes from /api/heatmap and the newest bar from the live book.",
  inputs: [
    colorList(["theme:up", "Bids"], ["theme:down", "Asks"]),
    inp.width(),
    inp.num("ticks", "Depth band (ticks)", 25, { min: 1, max: 400, step: 1 }),
    inp.num("lookback", "Bars of history", 300, { min: 10, max: 2000, step: 10 }),
    inp.select("source", "Source", "Auto", ["Auto", "Live book", "Heat history"]),
  ],
  compute({ bars, inputs, symbol, chartTf, book, heat }) {
    const r = emptyResult();
    const n = bars.length;
    if (!n) return r;
    const from = Math.max(0, n - Math.max(2, Math.round(inputs.lookback)));
    const columns = inputs.source === "Live book" ? [] : heatColumnsFrom({ heat }, symbol, bars, inputs.lookback, chartTf);
    const frames = inputs.source === "Heat history" ? [] : bookFramesFrom({ book }, symbol);
    const { bid, ask } = depthSeries(bars, { frames, columns, ticks: inputs.ticks, from });
    const neg = new Float64Array(n);
    for (let i = 0; i < n; i++) neg[i] = Number.isFinite(ask[i]) ? -ask[i] : NaN;
    r.plots.push(line("bid", "Bid depth", bid, pick(inputs.colors, 0), inputs.width, { priceLabel: false }));
    r.plots.push(line("ask", "Ask depth", neg, pick(inputs.colors, 1), inputs.width, { priceLabel: false }));
    r.levels.push({ value: 0, color: "theme:muted/50", dash: true });
    r.status = columns.length || frames.length ? "Resting liquidity within band" : "Order book history unavailable";
    if (!columns.length && !frames.length) noteBox(r, "Order Book Depth", r.status);
    return r;
  },
};

function profileBins(pairs, tick, rowTicks) {
  const g = Math.max(1, Math.round(rowTicks));
  const bins = new Map();
  for (const [pt, size, side] of pairs) {
    if (!Number.isFinite(pt) || !(size > 0)) continue;
    const key = Math.floor(pt / g) * g;
    let e = bins.get(key);
    if (!e) bins.set(key, e = { bid: 0, ask: 0 });
    if (side > 0) e.bid += size; else e.ask += size;
  }
  return [...bins.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([pt, e]) => ({ strike: (pt + (g - 1) / 2) * tick, value: e.bid - e.ask, bid: e.bid, ask: e.ask }));
}

export function bookProfileRows(book, tick, depth = 60, rowTicks = 1) {
  const pairs = [];
  for (const row of (book?.bids || []).slice(0, depth)) pairs.push([ptOf(row), sizeOf(row), 1]);
  for (const row of (book?.asks || []).slice(0, depth)) pairs.push([ptOf(row), sizeOf(row), -1]);
  return profileBins(pairs, tick, rowTicks);
}

export function heatProfileRows(columns, tick, depth = 60, rowTicks = 1) {
  const bid = new Map(), ask = new Map();
  for (const col of columns) {
    for (const [pt, size] of col.b || []) if (size > (bid.get(pt) || 0)) bid.set(pt, size);
    for (const [pt, size] of col.a || []) if (size > (ask.get(pt) || 0)) ask.set(pt, size);
  }
  const pairs = [];
  for (const [pt, size] of [...bid.entries()].sort((a, b) => b[0] - a[0]).slice(0, depth)) pairs.push([pt, size, 1]);
  for (const [pt, size] of [...ask.entries()].sort((a, b) => a[0] - b[0]).slice(0, depth)) pairs.push([pt, size, -1]);
  return profileBins(pairs, tick, rowTicks);
}

export const orderBookProfile = {
  id: "orderbookprofile", title: "Order Book Profile", group: "Order Flow", position: "overlay",
  needs: ["bars", "book"],
  titleInputs: ["mode", "depth"],
  description: "Resting liquidity by price at the right edge: bids extend one way, asks the other. Live mode uses the newest book frame; history aggregates the maximum resting size per price from /api/heatmap.",
  inputs: [
    inp.select("mode", "Source", "Live book", ["Live book", "History"], "Source"),
    inp.num("depth", "Levels per side", 60, { min: 5, max: 400, step: 5, group: "Source" }),
    inp.num("lookback", "History bars", 300, { min: 10, max: 2000, step: 10, group: "Source" }),
    inp.num("rowTicks", "Row size (ticks)", 1, { min: 1, max: 100, step: 1, group: "Display" }),
    inp.bool("showTable", "Totals box", false, "Display"),
  ],
  compute({ bars, inputs, tick, symbol, chartTf, book, heat }) {
    const r = emptyResult();
    let rows = [];
    let mid = NaN;
    if (inputs.mode === "Live book") {
      const frame = Array.isArray(book) ? book[book.length - 1] : book || liveBook(symbol);
      rows = bookProfileRows(frame, tick, inputs.depth, inputs.rowTicks);
      const totals = bookTotals(frame, 1e9);
      mid = totals.mid * tick;
      r.status = rows.length ? "Live resting liquidity" : "Order book feed unavailable";
    } else {
      const columns = heatColumnsFrom({ heat }, symbol, bars, inputs.lookback, chartTf);
      rows = heatProfileRows(columns, tick, inputs.depth, inputs.rowTicks);
      if (columns.length) {
        const last = columns[columns.length - 1];
        mid = heatTotals(last, 1e9).mid * tick;
      }
      r.status = rows.length ? "Resting liquidity from heat history" : "Order book history unavailable";
    }
    let bid = 0, ask = 0;
    for (const row of rows) { bid += row.bid; ask += row.ask; }
    r.optionsProfile = { rows, levels: Number.isFinite(mid) ? { Mid: mid } : {}, units: "contracts" };
    if (!rows.length) noteBox(r, "Order Book Profile", r.status);
    if (inputs.showTable) {
      r.table = {
        position: "top_right",
        rows: [
          ["Resting bid", Math.round(bid).toLocaleString("en-US")],
          ["Resting ask", Math.round(ask).toLocaleString("en-US")],
          ["Imbalance", Number.isFinite(imbalance(bid, ask)) ? `${imbalance(bid, ask).toFixed(1)}%` : "—"],
        ],
      };
    }
    return r;
  },
};

export const orderBookPressure = {
  id: "orderbookpressure", title: "Order Book Pressure", group: "Order Flow", position: "pane",
  needs: ["bars", "book"],
  titleInputs: ["ticks"],
  description: "Resting bid minus ask size inside a tick band, as a percentage of both sides. Positive bars mean more liquidity is queued on the bid; negative bars mean the offer is heavier.",
  inputs: [
    colorList(["theme:up", "More bids"], ["theme:down", "More asks"], ["theme:line2", "Average"]),
    inp.width(),
    inp.num("ticks", "Depth band (ticks)", 25, { min: 1, max: 400, step: 1 }),
    inp.num("lookback", "Bars of history", 300, { min: 10, max: 2000, step: 10 }),
    inp.num("smooth", "Smoothing", 3, { min: 1, max: 50, step: 1 }),
    inp.num("threshold", "Strong imbalance", 20, { min: 1, max: 100, step: 1, group: "Levels" }),
    inp.select("source", "Source", "Auto", ["Auto", "Live book", "Heat history"]),
  ],
  compute({ bars, inputs, symbol, chartTf, book, heat }) {
    const r = emptyResult();
    const n = bars.length;
    if (!n) return r;
    const from = Math.max(0, n - Math.max(2, Math.round(inputs.lookback)));
    const columns = inputs.source === "Live book" ? [] : heatColumnsFrom({ heat }, symbol, bars, inputs.lookback, chartTf);
    const frames = inputs.source === "Heat history" ? [] : bookFramesFrom({ book }, symbol);
    const { bid, ask } = depthSeries(bars, { frames, columns, ticks: inputs.ticks, from });
    const raw = nan(n);
    for (let i = 0; i < n; i++) raw[i] = imbalance(bid[i], ask[i]);
    const values = inputs.smooth > 1 ? sma(raw, Math.round(inputs.smooth)) : raw;
    const colors = new Array(n);
    for (let i = 0; i < n; i++) colors[i] = values[i] >= 0 ? pick(inputs.colors, 0) : pick(inputs.colors, 1);
    r.plots.push({ id: "pressure", title: "Book pressure %", type: "histogram", color: pick(inputs.colors, 0), width: inputs.width, values, colors, priceLabel: false });
    r.plots.push(line("smooth", "Pressure average", sma(values, Math.max(1, Math.round(inputs.smooth))), pick(inputs.colors, 2), inputs.width + 0.5, { priceLabel: false }));
    r.levels.push({ value: 0, color: "theme:muted/55", dash: true },
      { value: inputs.threshold, color: alpha(pick(inputs.colors, 0), 55), style: "dotted" },
      { value: -inputs.threshold, color: alpha(pick(inputs.colors, 1), 70), style: "dotted" });
    r.status = columns.length || frames.length ? "Resting bid/ask imbalance" : "Order book history unavailable";
    if (!columns.length && !frames.length) noteBox(r, "Order Book Pressure", r.status);
    return r;
  },
};

export const orderBookParityIndicators = [orderBookDepth, orderBookPressure];
