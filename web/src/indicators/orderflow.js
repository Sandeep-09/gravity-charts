import { resolveColor } from "../chart/theme-roles.js";
import { isDhanSymbol, isNseSymbol } from '../util.js';
// Order-flow indicators built from the per-bar aggressor split (bv = buy volume, sv = sell volume):
// Cumulative Volume Delta, Volume Delta, VWAP (session anchored) and Bar Statistics.

import { nan, sma, source } from "./lib/math.js";
import { alpha, pick } from "./lib/color.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { flowMissing, needing, volumeMissing } from "./availability.js";
import { colorList } from "./tone.js";
import { nyOffset, periodId } from "./lib/session.js";
import { anchoredPeriods, barStep } from "./lib/coverage.js";

const ANCHORS = { Session: "session", Week: "week", Month: "month", "UTC day": "utcday", Continuous: "none" };
const deltaOf = (b) => (Number.isFinite(b.bv) ? b.bv : 0) - (Number.isFinite(b.sv) ? b.sv : 0);

/**
 * Running CVD per bar, reset at each anchor period. Returns open/close of each bar's CVD step. A period
 * whose opening is not loaded is NaN; `anchored` is false when that is so for the newest one. Bars
 * without recorded flow are NaN and add nothing. "none" counts from the first loaded bar.
 */
export function cvdSeries(bars, anchor, symbol = '', chartTf) {
  const open = nan(bars.length), close = nan(bars.length);
  const periods = anchoredPeriods(bars, anchor, symbol, barStep(bars, chartTf));
  for (const p of periods) {
    if (!p.startKnown) continue;
    let acc = 0;
    for (let i = p.first; i <= p.last; i++) {
      if (i === p.mixedAt || bars[i].flowCoverage === 'unavailable') continue;
      open[i] = acc;
      acc += deltaOf(bars[i]);
      close[i] = acc;
    }
  }
  return { open, close, breaks: periods.slice(1).map(p => p.first), anchored: !periods.length || periods.at(-1).startKnown };
}

export const cvd = {
  id: "cvd", title: "Cumulative Volume Delta", group: "Order Flow", position: "pane", needs: ["bars"], titleInputs: ["anchor"],
  inputs: [
    colorList(["theme:up", "Rising"], ["theme:down", "Falling"], ["theme:line1", "Line style"]),
    inp.select("anchor", "Reset", "Session", ["Session", "Week", "Month", "Continuous"]),
    inp.select("style", "Style", "Candles", ["Candles", "Line"]),
    inp.width(),
  ],
  compute: needing(flowMissing, ({ bars, inputs, symbol, chartTf }) => {
    const n = bars.length;
    const anchor = ANCHORS[inputs.anchor] || "session";
    const { open, close, breaks, anchored } = cvdSeries(bars, anchor, symbol, chartTf);
    const up = pick(inputs.colors, 0);
    const down = pick(inputs.colors, 1);
    const r = emptyResult();
    if (!anchored) r.status = `${inputs.anchor} open not loaded · scroll back to load it`;
    if (inputs.style === "Line") {
      r.plots.push(line("cvd", "CVD", close, pick(inputs.colors, 2), inputs.width, { breaks }));
    } else {
      const high = new Float64Array(n);
      const low = new Float64Array(n);
      const colors = new Array(n);
      for (let i = 0; i < n; i++) {
        high[i] = Math.max(open[i], close[i]);
        low[i] = Math.min(open[i], close[i]);
        colors[i] = close[i] >= open[i] ? up : down;
      }
      r.plots.push({ id: "cvd", title: "CVD", type: "candles", color: up, width: inputs.width, values: close, open, high, low, close, colors });
    }
    r.levels.push({ value: 0, color: "theme:muted/70", dash: true });
    return r;
  }),
};

export const volumeDelta = {
  id: "delta", title: "Volume Delta", group: "Order Flow", position: "pane", needs: ["bars"],
  inputs: [colorList(["theme:up", "More buying"], ["theme:down", "More selling"]), inp.width()],
  compute: needing(flowMissing, ({ bars, inputs }) => {
    const v = new Float64Array(bars.length);
    const colors = new Array(bars.length);
    const up = pick(inputs.colors, 0);
    const down = pick(inputs.colors, 1);
    for (let i = 0; i < bars.length; i++) {
      v[i] = bars[i].flowCoverage === 'unavailable' ? NaN : deltaOf(bars[i]);
      colors[i] = v[i] >= 0 ? up : down;
    }
    const r = emptyResult();
    r.plots.push({ id: "delta", title: "Delta", type: "histogram", color: up, width: inputs.width, values: v, colors });
    r.levels.push({ value: 0, color: "theme:muted/70", dash: true });
    return r;
  }),
};

/**
 * VWAP only where its anchor is loaded: bars of a period whose opening is missing are NaN.
 * `anchored` is false when that is so for the newest period.
 */
export function loadedVwapSeries(bars, src, anchor, symbol = '', chartTf) {
  return vwapOver(bars, src, anchoredPeriods(bars, anchor, symbol, barStep(bars, chartTf)));
}

/** VWAP measured afresh in each of `periods`; bars outside them, or in one with an unknown start, are NaN. */
function vwapOver(bars, src, periods) {
  const n = bars.length, vwap = nan(n), sd = nan(n), breaks = [];
  for (const p of periods) {
    if (p.first) breaks.push(p.first);
    if (!p.startKnown) continue;
    const part = vwapSeries(bars.slice(p.first, p.last + 1), src.subarray(p.first, p.last + 1), "none");
    vwap.set(part.vwap, p.first);
    sd.set(part.sd, p.first);
    if (p.mixedAt >= 0) vwap[p.mixedAt] = sd[p.mixedAt] = NaN;
  }
  return { vwap, sd, breaks, anchored: !periods.length || periods.at(-1).startKnown };
}

/** Anchored VWAP with the volume-weighted standard deviation of the source around it. */
export function vwapSeries(bars, src, anchor, symbol = '') {
  const n = bars.length;
  const vwap = nan(n);
  const sd = nan(n);
  const breaks = [];
  let pv = 0, v = 0, p2v = 0, pid = null;
  for (let i = 0; i < n; i++) {
    const id = periodId(bars[i].t, anchor, symbol);
    if (id !== pid) {
      pv = 0; v = 0; p2v = 0;
      if (pid !== null) breaks.push(i);
      pid = id;
    }
    const vol = Number.isFinite(bars[i].v) ? bars[i].v : 0;
    pv += src[i] * vol;
    p2v += src[i] * src[i] * vol;
    v += vol;
    if (v > 0) {
      const m = pv / v;
      vwap[i] = m;
      sd[i] = Math.sqrt(Math.max(p2v / v - m * m, 0));
    }
  }
  return { vwap, sd, breaks };
}

const CUSTOM = "Custom hours", TO_DATE = "Week to date";
const VWAP_ANCHORS = { Session: "session", Week: "week", Month: "month", Quarter: "quarter", Year: "year", [TO_DATE]: "week" };
const DAY_MINUTES = 1440;

/**
 * The same hours of every day as periods for vwapOver(), in minutes after midnight on the exchange's clock.
 * An end at or before the start runs past midnight; equal times mean a full day. A candle that runs over the start
 * also holds earlier trades, so that day's window stays unknown (`split`). One that runs over the end is left out and
 * the window is marked `cut`: its last value is not the final one.
 */
export function hourWindows(bars, startMinute, endMinute, symbol, step) {
  const length = (endMinute - startMinute + DAY_MINUTES) % DAY_MINUTES || DAY_MINUTES, stepMinutes = step / 60000;
  const windows = [];
  let split = false, blocked = null, seen = null;
  for (let i = 0; i < bars.length; i++) {
    const t = bars[i].t, local = (t + (isNseSymbol(symbol) ? 19800000 : nyOffset(t))) / 60000 - startMinute;
    const day = Math.floor(local / DAY_MINUTES), into = local - day * DAY_MINUTES;
    const cur = windows.at(-1);
    if (into + stepMinutes <= length) {
      if (cur?.id === day) cur.last = i;
      else windows.push({ id: day, first: i, last: i, startKnown: blocked !== day && (into === 0 || (i > 0 && seen !== day)), mixedAt: -1, cut: false });
    } else if (into < length && cur?.id === day) cur.cut = true;
    seen = day;
    if (into > 0 && into + stepMinutes > DAY_MINUTES) { blocked = day + 1; split = true; }
  }
  return { windows, split };
}

/** The last VWAP of the period before each of `periods`, held across it. NaN where that value is not final. */
export function previousVwap(bars, vwap, periods) {
  const out = nan(bars.length);
  for (let k = 1; k < periods.length; k++) {
    const { startKnown, mixedAt, cut, last } = periods[k - 1];
    if (startKnown && mixedAt < 0 && !cut) out.fill(vwap[last], periods[k].first, periods[k].last + 1);
  }
  return out;
}

const clock = (name, label, dflt, max) => inp.num(name, label, dflt, { min: 0, max, step: 1, group: CUSTOM });

export const vwap = {
  id: "vwap", title: "VWAP", group: "Order Flow", position: "overlay", needs: ["bars"], titleInputs: ["anchor"],
  description: "Average price weighted by volume, measured from the start of the chosen period. Week to date draws the current week only. Custom hours restart each day at the start time, on the exchange's clock: New York for CME, India for NSE. A period whose start is not loaded stays blank.",
  inputs: [
    colorList(["theme:line1", "VWAP"], ["theme:line3", "Band 1"], ["theme:line2", "Band 2"], ["theme:line6", "Band 3"], ["theme:line8", "Previous VWAP"]),
    inp.select("anchor", "Anchor", "Session", [...Object.keys(VWAP_ANCHORS), CUSTOM]),
    { ...inp.source(), default: "hlc3" },
    inp.width(),
    inp.bool("showPrevious", "Previous period's closing VWAP", false),
    clock("startHour", "Start hour (exchange time)", 9, 23), clock("startMinute", "Start minute", 30, 59),
    clock("endHour", "End hour (exchange time)", 16, 23), clock("endMinute", "End minute", 0, 59),
    inp.bool("band1", "Band 1", true, "Bands"), inp.num("mult1", "Band 1 Multiplier", 1, { min: 0, step: 0.1, group: "Bands" }),
    inp.bool("band2", "Band 2", false, "Bands"), inp.num("mult2", "Band 2 Multiplier", 2, { min: 0, step: 0.1, group: "Bands" }),
    inp.bool("band3", "Band 3", false, "Bands"), inp.num("mult3", "Band 3 Multiplier", 3, { min: 0, step: 0.1, group: "Bands" }),
    inp.num("bandOpacity", "Band Opacity", 6, { min: 0, max: 100, step: 1, group: "Bands" }),
  ],
  compute({ bars, inputs, symbol, chartTf }) {
    const n = bars.length, step = barStep(bars, chartTf), custom = inputs.anchor === CUSTOM;
    const hours = custom ? hourWindows(bars, inputs.startHour * 60 + inputs.startMinute, inputs.endHour * 60 + inputs.endMinute, symbol, step) : null;
    const periods = custom ? hours.windows : anchoredPeriods(bars, VWAP_ANCHORS[inputs.anchor], symbol, step);
    const { vwap: m, sd, breaks, anchored } = vwapOver(bars, source(bars, inputs.source), periods);
    const previous = inputs.showPrevious ? previousVwap(bars, m, periods) : null;
    if (inputs.anchor === TO_DATE && periods.length) for (const a of [m, sd, ...(previous ? [previous] : [])]) a.fill(NaN, 0, periods.at(-1).first);
    const r = emptyResult(), notes = [];
    if (volumeMissing(bars)) r.reason = volumeMissing(bars);
    else if (hours?.split || (custom && n && !periods.length)) r.reason = { kind: "interval", text: "These hours do not fit this interval", detail: "Pick times that fall on the edge of a candle, or a shorter interval." };
    if (!anchored) notes.push(custom ? "Start of the hours not loaded, or inside a candle" : `${inputs.anchor === TO_DATE ? "Week" : inputs.anchor} open not loaded · scroll back to load it`);
    if (previous && periods.length && !Number.isFinite(previous[periods.at(-1).last])) notes.push("Previous VWAP not fully loaded");
    if (notes.length) r.status = notes.join(" · ");
    r.plots.push(line("vwap", "VWAP", m, pick(inputs.colors, 0), inputs.width, { breaks }));
    if (previous) r.plots.push(line("previous", "Previous VWAP", previous, inputs.colors[4] ?? "theme:line8", inputs.width, { breaks, dash: true }));
    for (let k = 1; k <= 3; k++) {
      if (!inputs[`band${k}`]) continue;
      const mult = inputs[`mult${k}`];
      const up = new Float64Array(n);
      const dn = new Float64Array(n);
      for (let i = 0; i < n; i++) { up[i] = m[i] + mult * sd[i]; dn[i] = m[i] - mult * sd[i]; }
      const c = pick(inputs.colors, k);
      r.plots.push(line(`upper${k}`, `Upper Band #${k}`, up, c, 1, { breaks, priceLabel: false }));
      r.plots.push(line(`lower${k}`, `Lower Band #${k}`, dn, c, 1, { breaks, priceLabel: false }));
      if (inputs.bandOpacity > 0) r.fills.push({ from: `upper${k}`, to: `lower${k}`, color: alpha(c, inputs.bandOpacity) });
    }
    return r;
  },
};

// ---------------------------------------------------------------- Bar Statistics

const ROWS = [
  // [input name, label, default, row title, format, polarity, priority]
  ["show_volume", "Volume", true, "Volume", "si", "magnitude", 1],
  ["show_delta", "Delta", true, "Delta", "signedSi", "diverging", 1],
  ["show_delta_pct", "Delta %", true, "Delta %", "percent", "diverging", 2],
  ["show_cvd", "CVD", true, "CVD", "signedSi", "diverging", 2],
  ["show_buy", "Buy Volume", false, "Buy Vol", "si", "magnitude", 3],
  ["show_sell", "Sell Volume", false, "Sell Vol", "si", "magnitude", 3],
  ["show_buy_pct", "Buy %", false, "Buy %", "percent", "none", 3],
  ["show_trades", "Trades", false, "Trades", "si", "magnitude", 3],
  ["show_vol_chg", "Volume change %", false, "Vol Δ%", "percent", "diverging", 3],
  ["show_rvol", "Relative Volume", false, "rVol", "raw", "none", 3],
  ["show_range", "Range %", false, "Range %", "percent", "magnitude", 3],
  ["show_vwap_dist", "VWAP distance %", false, "VWAP Δ%", "percent", "diverging", 2],
  ["show_poc", "POC price", false, "POC", "price", "none", 3],
];

/** Left alone, the volume row takes its heat from the table theme; the default theme grades it in this colour. */
const VOLUME_HEAT = "theme:up";

/** Highest-volume price of a bar's footprint ([[pt, sellVol, buyVol], ...]); NaN without recorded flow, as on the chart. */
function barPoc(b, tick) {
  if (b.flowCoverage === 'unavailable' || !Array.isArray(b.fp) || !(tick > 0)) return NaN;
  let best = 0, at = NaN;
  for (const [pt, s, bu] of b.fp) {
    const v = s + bu;
    if (v > best) { best = v; at = pt; }
  }
  return at * tick;
}

export const barStats = {
  id: "barstats", title: "Bar Statistics", group: "Order Flow", position: "pane", needs: ["bars"], display: "table",
  inputs: [
    ...ROWS.map(([name, label, dflt]) => inp.bool(name, label, dflt, "1. Rows")),
    inp.select("cvd_anchor", "CVD anchor", "Session", ["Session", "UTC day", "Continuous"], "2. Data"),
    inp.num("rvol_len", "Relative Volume lookback", 20, { min: 2, max: 200, step: 1, group: "2. Data" }),
    inp.color("vol_color", VOLUME_HEAT, "Volume", "3. Colors"),
    inp.select("statsGrading", "Grade heat against", "Rolling", ["Rolling", "Daily", "Weekly", "Visible range", "Whole chart"], "4. Display"),
    inp.select("statsLabelSide", "Labels side", "Left", ["Left", "Right"], "4. Display"),
    inp.select("statsTheme", "Theme", "Candle colors", ["Candle colors", "Reference", "Teal / Rose", "Viridis", "Inferno", "Blue / Red", "Monochrome"], "4. Display"),
  ],
  compute({ bars, inputs, tick, symbol, chartTf }) {
    const n = bars.length;
    const series = {};
    const mk = () => nan(n);
    const vol = source(bars, "volume");
    const volMean = sma(vol, inputs.rvol_len);
    const { close: cvdClose, anchored: cvdAnchored } = cvdSeries(bars, ANCHORS[inputs.cvd_anchor] || "session", symbol, chartTf);
    const { vwap: vw, anchored: vwapAnchored } = loadedVwapSeries(bars, source(bars, "hlc3"), "session", symbol, chartTf);
    for (const [name] of ROWS) series[name] = mk();
    for (let i = 0; i < n; i++) {
      const b = bars[i];
      const hasSplit = b.flowCoverage !== 'unavailable' && Number.isFinite(b.bv) && Number.isFinite(b.sv);
      const total = hasSplit ? b.bv + b.sv : NaN;
      const delta = hasSplit ? b.bv - b.sv : NaN;
      series.show_volume[i] = b.v;
      series.show_delta[i] = delta;
      const ratioVolume = isDhanSymbol(symbol) ? b.v : total;
      series.show_delta_pct[i] = ratioVolume > 0 ? delta / ratioVolume : NaN;
      series.show_cvd[i] = cvdClose[i];
      series.show_buy[i] = hasSplit ? b.bv : NaN;
      series.show_sell[i] = hasSplit ? b.sv : NaN;
      series.show_buy_pct[i] = total > 0 ? b.bv / total : NaN;
      series.show_trades[i] = Number.isFinite(b.n) ? b.n : NaN;
      series.show_vol_chg[i] = i > 0 && bars[i - 1].v !== 0 ? (b.v - bars[i - 1].v) / bars[i - 1].v : NaN;
      series.show_rvol[i] = volMean[i] > 0 ? b.v / volMean[i] : NaN;
      series.show_range[i] = b.c > 0 ? (b.h - b.l) / b.c : NaN;
      series.show_vwap_dist[i] = vw[i] > 0 ? (b.c - vw[i]) / vw[i] : NaN;
      series.show_poc[i] = barPoc(b, tick);
    }
    // Without trade sides or volume a row of zeros would look measured.
    const noFlow = flowMissing(bars), noVolume = volumeMissing(bars);
    if (noFlow) for (const name of ["show_delta", "show_cvd", "show_buy", "show_sell"]) series[name].fill(NaN);
    if (noVolume) series.show_volume.fill(NaN);
    const r = emptyResult();
    r.rows = [];
    if (noFlow && noVolume) r.reason = noVolume;
    for (const [name, , , title, format, polarity, priority] of ROWS) {
      if (!inputs[name]) continue;
      const row = { id: name.slice(5), title, format, polarity, priority, values: series[name] };
      if (name === "show_volume" && inputs.vol_color !== VOLUME_HEAT && inputs.vol_color !== resolveColor(VOLUME_HEAT)) row.color = inputs.vol_color;
      r.rows.push(row);
    }
    if (isDhanSymbol(symbol)) {
      const order = ['volume', 'cvd', 'delta_pct', 'delta'];
      r.rows.sort((a, b) => (order.indexOf(a.id) < 0 ? 100 : order.indexOf(a.id)) - (order.indexOf(b.id) < 0 ? 100 : order.indexOf(b.id)));
      for (const row of r.rows) {
        if (row.id === 'cvd') row.title = 'CVD captured';
        if (row.id === 'delta_pct') { row.title = 'Delta/Vol'; row.format = 'raw'; }
        if (row.id === 'trades') row.title = 'Quote updates';
      }
    }
    const waiting = [];
    if (inputs.show_cvd && !cvdAnchored) waiting.push(`${inputs.cvd_anchor} open not loaded: CVD`);
    if (inputs.show_vwap_dist && !vwapAnchored) waiting.push(waiting.length && inputs.cvd_anchor === "Session" ? "VWAP distance" : "Session open not loaded: VWAP distance");
    if (waiting.length) r.status = waiting.join(", ");
    r.display = { grading: inputs.statsGrading, labelSide: inputs.statsLabelSide, theme: inputs.statsTheme };
    return r;
  },
};
