// Trade-level overlays: Big Trades and Volume Bubbles. Both read ctx.trades,
// [[ts, price, size, side, aggId, oid], ...] ascending (side +1 = buy aggressor, -1 = sell).

import { sma, source, stdev } from "./lib/math.js";
import { alpha } from "./lib/color.js";
import { emptyResult, inp } from "./lib/common.js";
import { fmtSize, tickDecimals } from "./lib/format.js";
import { barInterval } from "./lib/session.js";

const f32 = Math.fround;

/**
 * Big-trade detection with MotiveWave's AggregateFilter rules:
 *  1. by order: consecutive fills with the same non-zero aggressor id merge (a zero or different id
 *     closes the open order group);
 *  2. by period: consecutive groups merge while side and price match and
 *     t - (time of the period group's first member) <= periodMs (0 disables the rule);
 *  3. keep merged trades with size >= minSize.
 * Sizes sum in float32 and the price is the float32 volume-weighted average, as MotiveWave does;
 * time, side and aggressor id come from the last fill.
 * Returns [{t, price, size, side, fills, aggId}] ascending.
 */
export function mergeBigTrades(trades, { minSize = 1, byOrder = true, periodMs = 100 } = {}) {
  const out = [];
  const min = f32(minSize);
  const single = (tr) => ({ t: tr[0], price: f32(tr[1]), size: f32(tr[2]), side: tr[3] >= 0 ? 1 : -1, aggId: tr[4] && tr[4] !== '0' ? tr[4] : 0, fills: 1, pv: NaN });
  const merge = (a, b) => {
    const pv = (Number.isNaN(a.pv) ? f32(a.price * a.size) : a.pv) + f32(b.price * b.size);
    const size = f32(a.size + b.size);
    return { t: b.t, price: f32(pv / size), size, side: b.side, aggId: b.aggId, fills: a.fills + b.fills, pv };
  };
  const emit = (g) => {
    if (g.size >= min) out.push({ t: g.t, price: g.price, size: g.size, side: g.side, fills: g.fills, aggId: g.aggId });
  };
  let group = null;
  let groupStart = 0;
  const byPeriod = (x) => {
    if (periodMs <= 0) { emit(x); return; }
    if (group && group.side === x.side && group.price === x.price && x.t - groupStart <= periodMs) group = merge(group, x);
    else {
      if (group) emit(group);
      group = x;
      groupStart = x.t;
    }
  };
  let order = null;
  for (const tr of trades) {
    const x = single(tr);
    if (!byOrder) { byPeriod(x); continue; }
    if (x.aggId === 0) {
      if (order) byPeriod(order);
      order = null;
      byPeriod(x);
    } else if (order && order.aggId === x.aggId) order = merge(order, x);
    else {
      if (order) byPeriod(order);
      order = x;
    }
  }
  if (order) byPeriod(order);
  if (group) emit(group);
  return out;
}

/** Index of the bar holding time ts (last bar with t <= ts, within one bar interval), or -1. */
export function barIndexer(bars) {
  const iv = barInterval(bars);
  let hint = 0;
  return (ts) => {
    const n = bars.length;
    if (!n || ts < bars[0].t) return -1;
    // Trades arrive ascending, so walk forward from the last hit; fall back to binary search.
    let i = hint;
    if (!(bars[i].t <= ts && (i + 1 >= n || bars[i + 1].t > ts))) {
      let lo = 0, hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (bars[mid].t <= ts) lo = mid; else hi = mid - 1;
      }
      i = lo;
    }
    hint = i;
    const end = i + 1 < n ? bars[i + 1].t : bars[i].t + iv;
    return ts < end ? i : -1;
  };
}

// ---------------------------------------------------------------- Big Trades

// Stored in saved charts, so the value never changes; optionLabels holds the text to show for it.
const COMBINE_SAME_PRICE = "One order + icebergs";

export const bigTrades = {
  id: "bigtrades", title: "Big Trades", group: "Order Flow", position: "overlay", needs: ["bars", "trades"],
  description: "Large aggressive orders. Fills from one order are joined, then same-side fills at the same price inside a short window. Same-price fills are not proof of an iceberg: they can come from different orders.",
  inputs: [
    inp.num("min_size", "Min size", 10, { min: 1, max: 1e9, step: 1, group: "Detection" }),
    { ...inp.select("combine", "Combine fills", COMBINE_SAME_PRICE, ["Off", "One order", COMBINE_SAME_PRICE, "Same price · 1 ms", "Same price · 1000 ms"], "Detection"),
      optionLabels: { [COMBINE_SAME_PRICE]: "One order + same-price fills" } },
    inp.num("iceberg_ms", "Same-price fills window (ms)", 100, { min: 0, max: 5000, step: 10, group: "Detection" }),
    inp.num("max_per_bar", "Biggest per candle", 5, { min: 1, max: 200, step: 1, group: "Detection" }),
    inp.select("look", "Look", "Bubble", ["Bubble", "Soft dot", "Ring", "Square"], "Style"),
    inp.num("bubble_size", "Bubble size", 5, { min: 1, max: 10, step: 1, group: "Style" }),
    inp.num("opacity", "Opacity", 30, { min: 10, max: 80, step: 1, group: "Style" }),
    inp.select("show_size", "Show size", "Big bubbles", ["Off", "Big bubbles", "All"], "Style"),
    inp.color("buy_color", "theme:up", "Buy", "Style"),
    inp.color("sell_color", "theme:down", "Sell", "Style"),
    inp.select("position", "Position", "Candle center", ["Candle center", "Trade time"], "Style"),
  ],
  compute({ bars, inputs, trades, tick }) {
    const r = emptyResult();
    if (!bars.length || !Array.isArray(trades) || !trades.length) return r;
    const minSize = inputs.min_size;
    const windowMs = { "Same price · 1 ms": 1, "Same price · 1000 ms": 1000 }[inputs.combine];
    const merged = mergeBigTrades(trades, {
      minSize,
      byOrder: !windowMs && inputs.combine !== "Off",
      periodMs: windowMs ?? (inputs.combine === COMBINE_SAME_PRICE ? inputs.iceberg_ms : 0),
    });
    // Group by bar, keep each bar's biggest (a tie keeps the earlier trade), biggest first.
    const indexOf = barIndexer(bars);
    const perBar = new Map();
    for (const tr of merged) {
      const i = indexOf(tr.t);
      if (i < 0) continue;
      let list = perBar.get(i);
      if (!list) perBar.set(i, (list = []));
      list.push(tr);
    }
    const k = 0.5 + 0.1 * inputs.bubble_size;
    const smallest = 11 * k;
    const largest = Math.min(64, 50 * k);
    const look = inputs.look;
    const body = look === "Bubble" ? inputs.opacity : look === "Ring" ? 12 : Math.min(90, inputs.opacity + 25);
    const edge = look === "Bubble" ? 1.25 : look === "Ring" ? 1.5 : 0;
    const diameter = (q) => Math.round(Math.max(smallest, Math.min(largest, 11 * k * Math.sqrt(q / minSize))));
    const atTime = inputs.position === "Trade time";
    const dec = tickDecimals(tick);
    const fill = { 1: alpha(inputs.buy_color, body), [-1]: alpha(inputs.sell_color, body) };
    const stroke = edge > 0 ? { 1: alpha(inputs.buy_color, 95), [-1]: alpha(inputs.sell_color, 95) } : null;
    for (const [i, list] of perBar) {
      // biggest first; the sort is stable, so a tie keeps the earlier trade
      const kept = list.length > 1 ? list.sort((a, b) => b.size - a.size).slice(0, inputs.max_per_bar) : list;
      kept.forEach((tr, rank) => {
        const d = diameter(tr.size);
        const showText = inputs.show_size === "All" || (inputs.show_size === "Big bubbles" && rank === 0 && d >= 22);
        let tooltip = `${tr.side >= 0 ? "Buy" : "Sell"} ${fmtSize(tr.size)} at ${tr.price.toFixed(dec)}`;
        if (tr.fills > 1) tooltip += ` · ${tr.fills} fills`;
        r.shapes.push({
          kind: look === "Square" ? "square" : "circle",
          i, t: tr.t, atTime, price: tr.price, size: d,
          color: fill[tr.side],
          stroke: stroke ? stroke[tr.side] : undefined, strokeWidth: edge,
          text: showText ? fmtSize(tr.size) : "", textColor: "theme:text", textSize: Math.max(10, Math.min(13, Math.round(d * 0.32))),
          tooltip, side: tr.side, qty: tr.size, fills: tr.fills,
        });
      });
    }
    return r;
  },
};

// ---------------------------------------------------------------- Volume Bubbles

const fmtVol = (v) => (v >= 1e9 ? `${Math.round(v / 1e8) / 10}B` : v >= 1e6 ? `${Math.round(v / 1e5) / 10}M` : v >= 1e3 ? `${Math.round(v / 100) / 10}K` : `${Math.round(v)}`);

const FLOOR_WINDOW = 200; // bars before the measured one
const FLOOR_MIN_BARS = 20;
const FLOOR_TIERS = [[0.9, 1.5], [0.97, 2.5], [0.99, 4]]; // [quantile, multiple of the median]

/**
 * Automatic volume floors per bar, [tier 1, tier 2, tier 3], in contracts. Each floor is the larger of a
 * quantile and a multiple of the median volume of up to 200 earlier bars, so it fits any symbol and interval.
 * Only earlier bars count: a closed bar's floors do not move when new bars arrive. NaN until 20 bars exist.
 */
export function autoVolumeFloors(vol) {
  const n = vol.length;
  const floors = FLOOR_TIERS.map(() => new Float64Array(n).fill(NaN));
  const sorted = [];
  const at = (v) => { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v) lo = m + 1; else hi = m; } return lo; };
  for (let i = 0; i < n; i++) {
    const len = sorted.length;
    if (len >= FLOOR_MIN_BARS) {
      const median = sorted[len >> 1];
      FLOOR_TIERS.forEach(([q, multiple], k) => { floors[k][i] = Math.max(1, sorted[Math.floor(q * (len - 1))], multiple * median); });
    }
    if (Number.isFinite(vol[i])) sorted.splice(at(vol[i]), 0, vol[i]);
    const old = i - FLOOR_WINDOW;
    if (old >= 0 && Number.isFinite(vol[old])) sorted.splice(at(vol[old]), 1);
  }
  return floors;
}

/** Per-bar volume buckets of `ticksPer` ticks: Map(barIndex -> Map(bucket -> [buy, sell])). */
function bucketVolumes(bars, trades, tick, ticksPer) {
  const out = new Map();
  const add = (i, pt, buy, sell) => {
    const key = Math.floor(pt / ticksPer);
    let m = out.get(i);
    if (!m) out.set(i, (m = new Map()));
    const cell = m.get(key);
    if (cell) { cell[0] += buy; cell[1] += sell; } else m.set(key, [buy, sell]);
  };
  if (Array.isArray(trades) && trades.length && tick > 0) {
    const indexOf = barIndexer(bars);
    for (const tr of trades) {
      const i = indexOf(tr[0]);
      if (i < 0) continue;
      const pt = Math.round(tr[1] / tick);
      if (tr[3] >= 0) add(i, pt, tr[2], 0); else add(i, pt, 0, tr[2]);
    }
  }
  // Bars the trade window does not cover, or covers only in part, use their footprint when loaded.
  for (let i = 0; i < bars.length; i++) {
    if (!Array.isArray(bars[i].fp) || bars[i].flowCoverage === "unavailable") continue;
    if (out.has(i)) {
      let taped = 0, recorded = 0;
      for (const [buy, sell] of out.get(i).values()) taped += buy + sell;
      for (const [, sell, buy] of bars[i].fp) recorded += buy + sell;
      if (!(recorded > taped)) continue;
      out.delete(i);
    }
    for (const [pt, sell, buy] of bars[i].fp) add(i, pt, buy, sell);
  }
  return out;
}

export const volumeBubbles = {
  id: "volumebubbles", title: "Volume Bubbles", group: "Order Flow", position: "overlay", needs: ["bars", "trades"],
  description: "Marks the heaviest prices of unusually busy bars. Absolute floors set to -1 are chosen from the volume of up to 200 earlier bars of this symbol and interval; any other value is used as entered.",
  inputs: [
    inp.bool("use_absolute", "Use Absolute thresholds (off = Z-Score)", false, "0. Mode"),
    inp.num("lookback", "Lookback (bars)", 50, { min: 5, max: 500, step: 5, group: "1. Z-Score" }),
    inp.num("z1", "Tier 1 (Low)", 2.0, { min: 0, max: 6, step: 0.1, group: "1. Z-Score" }),
    inp.num("z2", "Tier 2 (Mid)", 3.0, { min: 0, max: 6, step: 0.1, group: "1. Z-Score" }),
    inp.num("z3", "Tier 3 (High)", 4.0, { min: 0, max: 6, step: 0.1, group: "1. Z-Score" }),
    inp.num("a1", "Candle Tier 1 floor (1K contracts, -1 = auto)", -1, { min: -1, max: 100000, step: 0.1, group: "2. Absolute Thresholds" }),
    inp.num("a2", "Candle Tier 2 floor (1K contracts, -1 = auto)", -1, { min: -1, max: 100000, step: 0.1, group: "2. Absolute Thresholds" }),
    inp.num("a3", "Candle Tier 3 floor (1K contracts, -1 = auto)", -1, { min: -1, max: 100000, step: 0.1, group: "2. Absolute Thresholds" }),
    inp.num("bucket_share", "Min Bucket Share of POC", 0.6, { min: 0, max: 1, step: 0.05, group: "3. Bucket Filter" }),
    inp.num("min_bucket", "Min Bubble Value (1K contracts, 0 = off)", 0, { min: 0, max: 100000, step: 0.5, group: "3. Bucket Filter" }),
    inp.num("max_pills", "Max Bubbles per Candle", 2, { min: 1, max: 20, step: 1, group: "3. Bucket Filter" }),
    inp.num("ticks_per_bar", "Ticks Per Bucket", 5, { min: 1, max: 100, step: 1, group: "3. Bucket Filter" }),
    inp.select("style", "Bubble Style", "circle", ["pill", "circle"], "4. Style"),
    inp.num("fill_op", "Fill Opacity", 0.55, { min: 0, max: 1, step: 0.05, group: "4. Style" }),
    inp.num("font_size", "Base Font Size", 11, { min: 1, max: 30, step: 1, group: "4. Style" }),
    inp.num("tier_scale", "Tier Size Multiplier", 1.6, { min: 1, max: 3, step: 0.1, group: "4. Style" }),
    inp.bool("use_glow", "Neon Glow (circle)", false, "4. Style"),
    inp.bool("flat_colors", "Flat Buy/Sell Colors (one per side, ignore tiers)", false, "4. Style"),
    inp.bool("show_table", "Show Stats Table", true, "4. Style"),
    inp.color("buy1", "theme:up/55", "Buy  Tier 1 (Low)", "5. Colors"),
    inp.color("buy2", "theme:up/78", "Buy  Tier 2 (Mid)", "5. Colors"),
    inp.color("buy3", "theme:up", "Buy  Tier 3 (High)", "5. Colors"),
    inp.color("sell1", "theme:down/55", "Sell Tier 1 (Low)", "5. Colors"),
    inp.color("sell2", "theme:down/78", "Sell Tier 2 (Mid)", "5. Colors"),
    inp.color("sell3", "theme:down", "Sell Tier 3 (High)", "5. Colors"),
  ],
  compute({ bars, inputs, trades, tick }) {
    const r = emptyResult();
    const n = bars.length;
    if (!n) return r;
    const unit = 1000; // CME volumes are contract counts: absolute floors are in 1K-contract steps
    const vol = source(bars, "volume");
    const mean = sma(vol, inputs.lookback);
    const sd = stdev(vol, inputs.lookback);
    // A negative floor (the default) is automatic; any other value is used exactly as given.
    const given = [inputs.a1, inputs.a2, inputs.a3];
    const auto = inputs.use_absolute && given.some((a) => a < 0) ? autoVolumeFloors(vol) : null;
    const floor = (k, i) => (given[k] < 0 ? (auto ? auto[k][i] : NaN) : given[k] * unit);
    const buckets = bucketVolumes(bars, trades, tick, inputs.ticks_per_bar);
    if (!buckets.size) r.reason = "needs-trades";
    const k = inputs.ticks_per_bar;
    const fillPct = Math.round(inputs.fill_op * 100);
    const tierInfo = (i) => {
      const z = (vol[i] - mean[i]) / (sd[i] > 0 ? sd[i] : 1);
      let total = 0;
      const m = buckets.get(i);
      if (m) for (const [b, s] of m.values()) total += b + s;
      let tier = 0;
      if (!inputs.use_absolute) {
        if (Number.isFinite(z)) tier = z >= inputs.z3 ? 3 : z >= inputs.z2 ? 2 : z >= inputs.z1 ? 1 : 0;
      } else tier = total >= floor(2, i) ? 3 : total >= floor(1, i) ? 2 : total >= floor(0, i) ? 1 : 0;
      return { z, total, tier };
    };
    for (let i = 0; i < n; i++) {
      const m = buckets.get(i);
      if (!m) continue;
      const { z, total, tier } = tierInfo(i);
      if (tier < 1) continue;
      const cells = [...m.entries()].map(([key, [buy, sell]]) => ({ key, buy, sell, v: buy + sell }));
      let poc = 0;
      for (const c of cells) if (c.v > poc) poc = c.v;
      const tierMult = 1 + (tier - 1) * ((inputs.tier_scale - 1) / 2);
      for (const c of cells) {
        const share = poc > 0 ? c.v / poc : 0;
        if (share < inputs.bucket_share || c.v < inputs.min_bucket * unit) continue;
        let rank = 0;
        for (const o of cells) if (o.v > c.v) rank++;
        if (rank >= inputs.max_pills) continue;
        const isBuy = c.buy >= c.sell;
        const color = inputs.flat_colors ? (isBuy ? inputs.buy1 : inputs.sell1) : inputs[`${isBuy ? "buy" : "sell"}${tier}`];
        const price = (c.key * k + (k - 1) / 2) * tick;
        const modeTxt = inputs.use_absolute ? fmtVol(total) : `z=${Math.round(z * 10) / 10}`;
        const tooltip = `${modeTxt}  ${isBuy ? "BUY" : "SELL"}  #${rank + 1}  ${Math.round(share * 100)}%`;
        const font = Math.round(inputs.font_size * tierMult);
        const common = { i, t: bars[i].t, price, text: fmtVol(c.v), textColor: "theme:text", textSize: font, tooltip, tier, side: isBuy ? 1 : -1, qty: c.v };
        if (inputs.style === "circle") {
          r.shapes.push({ ...common, kind: "circle", size: (6 + share * 22) * tierMult, color: alpha(color, fillPct), glow: inputs.use_glow ? 12 : 0 });
        } else {
          r.shapes.push({ ...common, kind: "label", size: font, color: "theme:text", background: alpha(color, fillPct), position: "center" });
        }
      }
    }
    if (inputs.show_table) {
      const last = n - 1;
      const { z, total, tier } = tierInfo(last);
      let delta = 0;
      const m = buckets.get(last);
      if (m) for (const [b, s] of m.values()) delta += b - s;
      r.table = {
        position: "top_right",
        rows: [
          ["Volume Bubbles", ""],
          ["Mode", inputs.use_absolute ? "absolute" : "z-score"],
          ["Bar Metric", inputs.use_absolute ? fmtVol(total) : Number.isFinite(z) ? `${Math.round(z * 10) / 10} sd` : "—"],
          ["Bar Status", tier === 0 ? "normal" : `tier ${tier}`],
          ["Bar Side", !(total > 0) ? "no flow" : delta >= 0 ? "buy" : "sell"],
          ["Bar Total", fmtVol(total)],
          ...(inputs.use_absolute ? [["Tier Floors", [0, 1, 2].map((k) => { const f = floor(k, last); return Number.isFinite(f) ? fmtVol(f) : "—"; }).join(" / ")]] : []),
        ],
      };
    }
    return r;
  },
};
