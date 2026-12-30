// W3 parity indicators: trade-size CVD buckets, flow dominance, delta profile, buy/sell ratio and
// relative volume. All of them read the aggressor split (bv/sv) or the raw tape that the host already
// loads; none of them infer volume from OHLC candles.
import { alpha, pick } from "./lib/color.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { colorList } from "./tone.js";
import { flowMissing, needing, volumeMissing } from "./availability.js";
import { nan, sma, source } from "./lib/math.js";
import { anchoredPeriods, periodStart } from "./lib/coverage.js";

/** Sorted, unique positive size edges from the three bucket limits. */
export function sizeEdges(b1, b2, b3) {
  const e = [Math.max(1, Math.round(b1)), Math.max(1, Math.round(b2)), Math.max(1, Math.round(b3))].sort((a, b) => a - b);
  return [...new Set(e)];
}

/** Bucket index of a print size: 0 = <= edges[0], last = > edges[last]. */
export function sizeBucket(size, edges) {
  for (let i = 0; i < edges.length; i++) if (size <= edges[i]) return i;
  return edges.length;
}

/** Index of the bar containing t (bars ascending). Returns -1 outside the loaded range. */
export function barIndexAt(bars, t) {
  let a = 0, z = bars.length;
  while (a < z) { const m = (a + z) >> 1; if (bars[m].t <= t) a = m + 1; else z = m; }
  const i = a - 1;
  if (i < 0 || t >= bars[i].t + barSpan(bars)) return -1;
  return i;
}

function barSpan(bars, chartTf) {
  if (Number.isFinite(chartTf) && chartTf > 0) return chartTf * 1000;
  let span = Infinity;
  for (let i = 1; i < bars.length; i++) if (bars[i].t > bars[i - 1].t) span = Math.min(span, bars[i].t - bars[i - 1].t);
  return Number.isFinite(span) ? span : 60000;
}

/**
 * True when the tape holds everything the bars of `period` recorded before and in the bar it starts in.
 * The tape can be shorter than the bars, and its first print alone cannot tell the open from a page edge.
 */
function tapeReachesOpen(bars, period, start, sizes) {
  if (start < bars[period.first].t) return true;
  for (let i = period.first; i <= period.last; i++) {
    const b = bars[i];
    const flow = b.flowCoverage === "unavailable" ? 0 : (b.bv || 0) + (b.sv || 0);
    if (sizes[i] < flow - 1e-6 * Math.max(1, flow)) return false;
    if (i === period.last || start < bars[i + 1].t) return true;
  }
  return true;
}

/**
 * Running CVD for each bucket, reset at each period boundary. A period is NaN unless its opening is in
 * both the bars and the tape; `missing` says which the newest one lacks ("bars", "tape" or null).
 */
export function cvdBuckets(bars, trades, edges, anchor, symbol, chartTf) {
  const n = bars.length, k = edges.length + 1;
  const delta = Array.from({ length: k }, () => new Float64Array(n));
  const sizes = new Float64Array(n);
  const hasTape = Array.isArray(trades) && trades.length > 0;
  let firstMatched = n;
  const span = barSpan(bars, chartTf);
  if (hasTape && n) {
    // One ascending pass over the tape: the bar pointer only moves forward, so no lookup per print.
    let j = 0;
    for (const tr of trades) {
      const ts = tr[0], size = tr[2];
      if (!Number.isFinite(ts) || !Number.isFinite(size) || !(size > 0) || ![1, -1].includes(tr[3])) continue;
      while (j + 1 < n && bars[j + 1].t <= ts) j++;
      if (j >= n || ts < bars[j].t || ts >= bars[j].t + span) continue;
      firstMatched = Math.min(firstMatched, j);
      sizes[j] += size;
      delta[sizeBucket(size, edges)][j] += tr[3] > 0 ? size : -size;
    }
  }
  const values = Array.from({ length: k }, () => nan(n));
  const breaks = [];
  if (firstMatched === n) return { values, breaks, hasTrades: false, missing: null };
  let missing = null;
  for (const p of anchoredPeriods(bars, anchor, symbol, span)) {
    if (p.last < firstMatched) continue;
    if (p.first > firstMatched) breaks.push(p.first);
    missing = anchor === "none" ? null : !p.startKnown ? "bars" : tapeReachesOpen(bars, p, trades[0][0], sizes) ? null : "tape";
    if (missing) continue;
    const acc = new Array(k).fill(0);
    for (let i = Math.max(p.first, firstMatched); i <= p.last; i++) {
      if (i === p.mixedAt) continue;
      for (let b = 0; b < k; b++) {
        acc[b] += delta[b][i];
        values[b][i] = acc[b];
      }
    }
  }
  return { values, breaks, hasTrades: true, missing };
}

export const cvdBySize = {
  id: "cvdsize", title: "CVD by Size", group: "Order Flow", position: "pane", needs: ["bars", "trades"],
  titleInputs: ["b1", "b2", "b3"],
  description: "Separate cumulative delta lines for small, medium and large prints. Buckets use the raw trade size in contracts; a line only moves when the tape contains prints in its bucket.",
  inputs: [
    colorList(["theme:line5", "Small"], ["theme:line3", "Medium"], ["theme:line2", "Large"], ["theme:line7", "Largest"]),
    inp.width(),
    inp.num("b1", "Small up to", 1, { min: 1, max: 100000, step: 1, group: "Buckets" }),
    inp.num("b2", "Medium up to", 5, { min: 1, max: 100000, step: 1, group: "Buckets" }),
    inp.num("b3", "Large up to", 25, { min: 1, max: 100000, step: 1, group: "Buckets" }),
    inp.select("anchor", "Reset", "Session", ["Session", "Continuous"]),
  ],
  // the total starts at the session open, however little of the session is on screen
  tapeFrom: (bars, inputs, symbol) => (inputs.anchor === "Continuous" || !bars.length ? null : periodStart(bars[bars.length - 1].t, "session", symbol)),
  compute({ bars, inputs, trades, symbol, chartTf }) {
    const r = emptyResult();
    const edges = sizeEdges(inputs.b1, inputs.b2, inputs.b3);
    const anchor = inputs.anchor === "Continuous" ? "none" : "session";
    const { values, breaks, hasTrades, missing } = cvdBuckets(bars, trades, edges, anchor, symbol, chartTf);
    const names = [
      ...edges.map((e, i) => (i === 0 ? `≤${e}` : `${edges[i - 1] + 1}–${e}`)),
      `>${edges[edges.length - 1]}`,
    ];
    names.forEach((label, i) => {
      r.plots.push(line(`cvd${i}`, label, values[i], pick(inputs.colors, i), inputs.width, { breaks }));
    });
    r.levels.push({ value: 0, color: "theme:muted/50", dash: true });
    if (missing) r.status = missing === "bars" ? "Session open not loaded · scroll back to load it" : "Trade tape starts after the session open · Continuous shows the loaded part";
    else r.status = hasTrades ? `Trade-size buckets · ${anchor === 'none' ? 'continuous' : 'session reset'} · captured tape only; history may be partial` : "No tape loaded for these bars";
    return r;
  },
};

// ------------------------------------------------------------------ CVD flow dominance

function rollingSum(src, p) {
  const n = src.length, out = nan(n);
  let sum = 0, bad = 0;
  p = Math.max(1, Math.floor(p));
  for (let i = 0; i < n; i++) {
    const x = src[i];
    if (Number.isNaN(x)) bad++; else sum += x;
    if (i >= p) { const y = src[i - p]; if (Number.isNaN(y)) bad--; else sum -= y; }
    if (i >= p - 1 && bad === 0) out[i] = sum;
  }
  return out;
}

export const cvdDominance = {
  id: "cvddominance", title: "CVD Flow Dominance", group: "Order Flow", position: "pane", needs: ["bars"],
  titleInputs: ["length"],
  description: "Buyers' share of classified aggressor volume over a rolling window, in percent. Above zero means buy-side initiative dominates; the line is a short average of the bars.",
  inputs: [
    colorList(["theme:up", "Buyers lead"], ["theme:down", "Sellers lead"], ["theme:line2", "Average"]),
    inp.width(),
    inp.num("length", "Dominance window", 20, { min: 1, max: 500, step: 1 }),
    inp.num("smooth", "Line smoothing", 5, { min: 1, max: 100, step: 1 }),
    inp.num("threshold", "Strong flow level", 25, { min: 1, max: 100, step: 1, group: "Levels" }),
    inp.bool("showZone", "Zone", true, "Levels"),
  ],
  compute: needing(flowMissing, ({ bars, inputs }) => {
    const n = bars.length;
    const r = emptyResult();
    const buy = new Float64Array(n), sell = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const b = bars[i];
      const ok = b.flowCoverage !== "unavailable" && Number.isFinite(b.bv) && Number.isFinite(b.sv);
      buy[i] = ok ? b.bv : NaN;
      sell[i] = ok ? b.sv : NaN;
    }
    const sb = rollingSum(buy, inputs.length);
    const ss = rollingSum(sell, inputs.length);
    const dom = nan(n);
    for (let i = 0; i < n; i++) {
      const t = sb[i] + ss[i];
      if (Number.isFinite(sb[i]) && Number.isFinite(ss[i]) && t > 0) dom[i] = ((sb[i] - ss[i]) / t) * 100;
    }
    const colors = new Array(n);
    for (let i = 0; i < n; i++) colors[i] = dom[i] >= 0 ? pick(inputs.colors, 0) : pick(inputs.colors, 1);
    r.plots.push({ id: "dominance", title: "Flow dominance %", type: "histogram", color: pick(inputs.colors, 0), width: inputs.width, values: dom, colors });
    const smooth = sma(dom, Math.max(1, Math.round(inputs.smooth)));
    r.plots.push(line("line", "Dominance average", smooth, pick(inputs.colors, 2), inputs.width + 0.5));
    r.levels.push({ value: 0, color: "theme:muted/55", dash: true },
      { value: inputs.threshold, color: alpha(pick(inputs.colors, 2), 55), style: "dotted" },
      { value: -inputs.threshold, color: alpha(pick(inputs.colors, 1), 70), style: "dotted" });
    if (inputs.showZone) r.fills.push({ from: inputs.threshold, to: -inputs.threshold, color: alpha(pick(inputs.colors, 2), 4) });
    r.status = "Rolling aggressor share · captured flow";
    return r;
  }),
};

// ------------------------------------------------------------------ Volume ratio

export const volumeRatio = {
  id: "volratio", title: "Volume Ratio", group: "Volume", position: "pane", needs: ["bars"],
  titleInputs: ["length"],
  description: "Each bar's volume divided by its rolling average. A value of 1.00 (or 100%) is normal; spikes above it mark participation expanding against the recent baseline.",
  inputs: [
    colorList(["theme:accent", "Above average"], ["theme:muted", "Below average"], ["theme:line2", "Ratio average"]),
    inp.width(),
    inp.num("length", "Average length", 20, { min: 2, max: 500, step: 1 }),
    inp.num("smooth", "Line smoothing", 5, { min: 1, max: 100, step: 1 }),
    inp.select("mode", "Mode", "Ratio", ["Ratio", "Percent"]),
    inp.bool("showZone", "Highlight below average", true, "Display"),
  ],
  compute: needing(volumeMissing, ({ bars, inputs }) => {
    const n = bars.length;
    const r = emptyResult();
    const vol = source(bars, "volume");
    const avg = sma(vol, Math.max(2, Math.round(inputs.length)));
    const percent = inputs.mode === "Percent";
    const values = nan(n);
    const colors = new Array(n);
    for (let i = 0; i < n; i++) {
      if (!(avg[i] > 0)) continue;
      const v = (vol[i] / avg[i]) * (percent ? 100 : 1);
      values[i] = v;
      colors[i] = v >= (percent ? 100 : 1) ? pick(inputs.colors, 0) : pick(inputs.colors, 1);
    }
    r.plots.push({ id: "ratio", title: "Volume ratio", type: "histogram", color: pick(inputs.colors, 0), width: inputs.width, values, colors, priceLabel: false });
    const lineVals = sma(values, Math.max(1, Math.round(inputs.smooth)));
    r.plots.push(line("smooth", "Ratio average", lineVals, pick(inputs.colors, 2), inputs.width + 0.5, { priceLabel: false }));
    const one = percent ? 100 : 1;
    r.levels.push({ value: one, color: "theme:muted/55", dash: true });
    if (inputs.showZone) r.fills.push({ from: one, to: 0, color: alpha(pick(inputs.colors, 1), 4) });
    return r;
  }),
};

export const flowParityIndicators = [cvdBySize, cvdDominance, volumeRatio];
