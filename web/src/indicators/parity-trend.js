// W3 parity indicators: moving-average ribbon, cumulative session returns and key price levels.
import { alpha, pick } from "./lib/color.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { movingAverage, nan, shiftBack, source } from "./lib/math.js";
import { periodId, periodIds } from "./lib/session.js";
import { tickDecimals } from "./lib/format.js";
import { sessionProfileRange } from "../data/session-profile.js";
import { symbolMeta } from "../util.js";

const PALETTE = ["#d97757", "#e0af68", "#9ece6a", "#73daca", "#7aa2f7", "#bb9af7", "#f7768e", "#c0caf5"];

// ------------------------------------------------------------------ MA Ribbon

export const maRibbon = {
  id: "maribbon", title: "MA Ribbon", group: "Moving Averages", position: "overlay", needs: ["bars"],
  titleInputs: ["type", "fast", "slow"],
  description: "A ladder of moving averages from the fast length to the slow length, drawn as a ribbon. Each line uses the same average type and source; the fill fades through the ribbon.",
  inputs: [
    inp.colors(PALETTE, "Colors"),
    inp.width(),
    inp.select("type", "Average type", "EMA", ["SMA", "EMA", "WMA", "HMA", "RMA", "VWMA"]),
    inp.num("fast", "Fast length", 5, { min: 1, max: 500, step: 1, group: "Lengths" }),
    inp.num("slow", "Slow length", 50, { min: 2, max: 1000, step: 1, group: "Lengths" }),
    inp.num("step", "Length step", 5, { min: 1, max: 100, step: 1, group: "Lengths" }),
    inp.num("offset", "Offset", 0, { min: 0, max: 500, step: 1, group: "Lengths" }),
    { ...inp.source(), group: "Lengths" },
    inp.bool("fill", "Ribbon fill", true, "Display"),
    inp.num("fillOpacity", "Fill opacity", 6, { min: 0, max: 100, step: 1, group: "Display" }),
    inp.bool("smooth", "Smooth", false, "Display"),
  ],
  compute({ bars, inputs }) {
    const n = bars.length;
    const r = emptyResult();
    const src = source(bars, inputs.source);
    const fast = Math.max(1, Math.round(inputs.fast));
    const slow = Math.max(fast, Math.round(inputs.slow));
    const step = Math.max(1, Math.round(inputs.step));
    const lengths = [];
    for (let p = fast; p <= slow && lengths.length < 24; p += step) lengths.push(p);
    if (!lengths.length) lengths.push(fast);
    const offset = Math.max(0, Math.round(inputs.offset));
    const ids = [];
    lengths.forEach((period, k) => {
      const values = movingAverage(inputs.type, src, period, source(bars, "volume"));
      const id = `ma${period}`;
      ids.push(id);
      r.plots.push(line(id, `${inputs.type} ${period}`, offset ? shiftBack(values, offset) : values, pick(inputs.colors, k % Math.max(1, inputs.colors.length)), inputs.width, { smooth: inputs.smooth, priceLabel: false }));
    });
    if (inputs.fill && inputs.fillOpacity > 0 && ids.length > 1) {
      for (let k = 0; k < ids.length - 1; k++) {
        const c = pick(inputs.colors, (k + 1) % Math.max(1, inputs.colors.length));
        r.fills.push({ from: ids[k], to: ids[k + 1], color: alpha(c, inputs.fillOpacity) });
      }
    }
    if (!n) return r;
    return r;
  },
};

// ------------------------------------------------------------------ Cumulative Returns by Session

export const sessionReturns = {
  id: "sessionreturns", title: "Cumulative Returns by Session", group: "Momentum", position: "pane", needs: ["bars"],
  titleInputs: ["anchor"],
  description: "Percent return accumulated inside each trading period and reset when the next one starts. Colours cycle per session so consecutive sessions stay distinguishable.",
  inputs: [
    inp.colors(PALETTE, "Colors"),
    inp.width(),
    inp.select("anchor", "Reset", "Session", ["Session", "Week"]),
    inp.select("mode", "Measure from", "Session open", ["Session open", "Prior close"]),
    inp.bool("showLabels", "Session start marks", false, "Display"),
  ],
  compute({ bars, inputs, symbol }) {
    const n = bars.length;
    const r = emptyResult();
    const anchor = inputs.anchor === "Week" ? "week" : "session";
    const values = nan(n);
    const colors = new Array(n);
    const breaks = [];
    let period = null;
    let base = NaN;
    let session = -1;
    let prevClose = NaN;
    for (let i = 0; i < n; i++) {
      const b = bars[i];
      const id = periodId(b.t, anchor, symbol);
      if (id !== period) {
        if (period !== null) { breaks.push(i); session++; }
        else session = 0;
        period = id;
        base = inputs.mode === "Prior close" ? prevClose : b.o;
      }
      colors[i] = pick(inputs.colors, Math.max(0, session) % Math.max(1, inputs.colors.length));
      if (Number.isFinite(base) && Number.isFinite(b.c) && base !== 0) values[i] = (b.c / base - 1) * 100;
      prevClose = b.c;
      if (inputs.showLabels && i > 0 && id !== periodId(bars[i - 1].t, anchor, symbol)) {
        r.shapes.push({ kind: "label", i, price: Number.isFinite(values[i]) ? values[i] : 0, text: "session", position: "below", color: colors[i], size: 9 });
      }
    }
    // Shapes on a pane are uncommon; only add them when the user asks for session marks.
    if (!inputs.showLabels) r.shapes = [];
    r.plots.push(line("return", "Session return %", values, pick(inputs.colors, 0), inputs.width, { colors, breaks }));
    r.levels.push({ value: 0, color: "rgba(152,154,164,0.55)", dash: true });
    return r;
  },
};

// ------------------------------------------------------------------ Key Levels

/**
 * Prior-period H/L/C in one ascending pass per anchor: a bar keeps the completed stats of the period
 * before the one it belongs to, so the first loaded period has no level.
 */
function previousSeries(bars, keys, fields) {
  const n = bars.length;
  const values = {};
  for (const f of fields) values[f] = nan(n);
  const breaks = [];
  let curKey = null, cur = null, prev = null;
  for (let i = 0; i < n; i++) {
    const b = bars[i], key = keys[i];
    if (key !== curKey) {
      if (curKey !== null) { prev = cur; breaks.push(i); }
      curKey = key;
      cur = { h: b.h, l: b.l, c: b.c };
    } else {
      if (b.h > cur.h) cur.h = b.h;
      if (b.l < cur.l) cur.l = b.l;
      cur.c = b.c;
    }
    if (prev) for (const f of fields) values[f][i] = prev[f];
  }
  return { values, breaks };
}

export function keyLevelSeries(bars, symbol, opts = {}) {
  const n = bars.length;
  const out = {};
  const breaksOf = {};
  const add = (id, values, breaks) => { out[id] = values; if (breaks) breaksOf[id] = breaks; };
  const keys = { session: new Array(n), week: new Array(n), month: new Array(n) };
  for (let i = 0; i < n; i++) {
    const ids = periodIds(bars[i].t, symbol);
    keys.session[i] = ids.day; keys.week[i] = ids.week; keys.month[i] = ids.month;
  }
  // A pass is only worth its cost when at least one level from that anchor is switched on.
  const wantWeek = !(opts.showPWH === false && opts.showPWL === false && opts.showPWC === false);
  const wantMonth = !(opts.showPMH === false && opts.showPML === false);
  for (const [id, anchor, fields] of [
    ["pd", "session", ["h", "l", "c"]],
    ["pw", "week", ["h", "l", "c"]],
    ["pm", "month", ["h", "l"]],
  ]) {
    if (anchor === "week" && !wantWeek) continue;
    if (anchor === "month" && !wantMonth) continue;
    const s = previousSeries(bars, keys[anchor], fields);
    for (const f of fields) add(id + f, s.values[f], s.breaks);
  }

  const meta = symbolMeta(symbol) || { root: symbol };
  const onH = nan(n), onL = nan(n), rthOpen = nan(n), ibH = nan(n), ibL = nan(n);
  const sesBreaks = [];
  const cache = new Map();
  const ranges = (t, key) => {
    let r = cache.get(key);
    if (!r) {
      const eth = sessionProfileRange(t, meta, false);
      const rth = sessionProfileRange(t, meta, true);
      const ibEnd = rth.start + Math.max(5, Math.round(opts.ibMinutes || 60)) * 60000;
      r = { key, eth, rth, ibEnd };
      cache.set(key, r);
    }
    return r;
  };
  let state = null;
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const rg = ranges(b.t, keys.session[i]);
    if (!state || state.key !== rg.key) {
      if (state) sesBreaks.push(i);
      state = { key: rg.key, onH: -Infinity, onL: Infinity, rthOpen: NaN, ibH: -Infinity, ibL: Infinity, frozenOnH: NaN, frozenOnL: NaN };
    }
    const overnight = b.t < rg.rth.start;
    if (overnight) {
      state.onH = Math.max(state.onH, b.h);
      state.onL = Math.min(state.onL, b.l);
      state.frozenOnH = state.onH;
      state.frozenOnL = state.onL;
    }
    // A chart loaded midway through the session cannot establish the opening price.
    if (b.t === rg.rth.start && !Number.isFinite(state.rthOpen)) state.rthOpen = b.o;
    if (b.t >= rg.rth.start && b.t < rg.ibEnd) {
      state.ibH = Math.max(state.ibH, b.h);
      state.ibL = Math.min(state.ibL, b.l);
    }
    if (Number.isFinite(state.frozenOnH)) { onH[i] = state.frozenOnH; onL[i] = state.frozenOnL; }
    if (Number.isFinite(state.rthOpen)) rthOpen[i] = state.rthOpen;
    if (Number.isFinite(state.ibH)) { ibH[i] = state.ibH; ibL[i] = state.ibL; }
  }
  add("onh", onH, sesBreaks); add("onl", onL, sesBreaks); add("rtho", rthOpen, sesBreaks);
  add("ibh", ibH, sesBreaks); add("ibl", ibL, sesBreaks);
  return { series: out, breaks: breaksOf };
}

export const keyLevels = {
  id: "keylevels", title: "Key Levels", group: "Trend", position: "overlay", needs: ["bars"],
  titleInputs: ["ibMinutes"],
  description: "Prior day, week and month high/low/close, the overnight high and low, the regular-session open and the initial balance. Levels develop from observed bars only and never use future data.",
  inputs: [
    inp.colors(["#d6a45c", "#7aa2f7", "#bb9af7", "#e0af68", "#9ece6a", "#73daca"], "Colors"),
    inp.width(),
    inp.bool("showPDH", "Prior day high", true, "Prior periods"),
    inp.bool("showPDL", "Prior day low", true, "Prior periods"),
    inp.bool("showPDC", "Prior day close", true, "Prior periods"),
    inp.bool("showPWH", "Prior week high", true, "Prior periods"),
    inp.bool("showPWL", "Prior week low", true, "Prior periods"),
    inp.bool("showPWC", "Prior week close", false, "Prior periods"),
    inp.bool("showPMH", "Prior month high", false, "Prior periods"),
    inp.bool("showPML", "Prior month low", false, "Prior periods"),
    inp.bool("showONH", "Overnight high", true, "Session"),
    inp.bool("showONL", "Overnight low", true, "Session"),
    inp.bool("showRTHOpen", "Regular open", true, "Session"),
    inp.bool("showIB", "Initial balance", true, "Session"),
    inp.num("ibMinutes", "Initial balance (minutes)", 60, { min: 5, max: 240, step: 5, group: "Session" }),
    inp.bool("showLabels", "Price labels", true, "Display"),
    inp.bool("showValues", "Show values", true, "Display"),
  ],
  compute({ bars, inputs, symbol, tick }) {
    const r = emptyResult();
    if (!bars.length) return r;
    const { series } = keyLevelSeries(bars, symbol, inputs);
    const defs = [
      ["pdh", "showPDH", "PDH", 0], ["pdl", "showPDL", "PDL", 1], ["pdc", "showPDC", "PDC", 2],
      ["pwh", "showPWH", "PWH", 0], ["pwl", "showPWL", "PWL", 1], ["pwc", "showPWC", "PWC", 2],
      ["pmh", "showPMH", "PMH", 0], ["pml", "showPML", "PML", 1],
      ["onh", "showONH", "ONH", 3], ["onl", "showONL", "ONL", 3],
      ["rtho", "showRTHOpen", "RTH open", 4],
      ["ibh", "showIB", "IB high", 5], ["ibl", "showIB", "IB low", 5],
    ];
    const w = inputs.width;
    const last = bars.length - 1;
    const dec = tickDecimals(tick);
    // Labels are ~12 px tall; drop one when another label would sit on top of it. The series range is
    // the best price-per-pixel proxy available inside a pure compute().
    let span = 0;
    for (const b of bars) span = Math.max(span, b.h - b.l);
    const minGap = span > 0 ? span * 0.035 : 0;
    const placed = [];
    for (const [id, flag, title, ci] of defs) {
      const values = series[id];
      if (!inputs[flag] || !values || !values.some(Number.isFinite)) continue;
      const color = pick(inputs.colors, ci);
      const width = id === "ibh" || id === "ibl" ? Math.max(1, w + 0.5) : w;
      // One segment per stretch of equal value, so a level that steps at a new session stays exact.
      const segments = [];
      for (let i = 0; i < values.length;) {
        if (!Number.isFinite(values[i])) { i++; continue; }
        const v = values[i];
        let j = i;
        while (j + 1 < values.length && values[j + 1] === v) j++;
        segments.push({ a: i, z: j, v });
        i = j + 1;
      }
      segments.forEach((seg, k) => {
        const newest = k === segments.length - 1;
        r.shapes.push({
          kind: "line", i: seg.a, t: bars[seg.a].t, price: seg.v,
          i2: seg.z, t2: bars[seg.z].t, price2: seg.v,
          color, width, dash: true, extend: newest,
        });
        if (!newest || !(inputs.showLabels || inputs.showValues)) return;
        if (placed.some(p => Math.abs(p - seg.v) < minGap)) return;
        placed.push(seg.v);
        const text = (inputs.showLabels ? title : "") + (inputs.showLabels && inputs.showValues ? " " : "") + (inputs.showValues ? seg.v.toFixed(dec) : "");
        r.shapes.push({ kind: "label", i: last, t: bars[last].t, price: seg.v, text, color, size: 10, position: "left" });
      });
    }
    r.status = "Prior periods · overnight · RTH open · initial balance · observed history only";
    return r;
  },
};

export const trendParityIndicators = [maRibbon, sessionReturns, keyLevels];
