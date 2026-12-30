// W3 parity indicators: moving-average ribbon, cumulative session returns and key price levels.
import { alpha, pick } from "./lib/color.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { colorList } from "./tone.js";
import { movingAverage, nan, shiftBack, source } from "./lib/math.js";
import { anchoredPeriods, barOpens, barStep, fillWindow, priorPeriods, sessionHistory } from "./lib/coverage.js";
import { tickDecimals } from "./lib/format.js";
import { sessionProfileRange } from "../data/session-profile.js";
import { symbolMeta } from "../util.js";

const CYCLE = ["line7", "line2", "line3", "line5", "line1", "line4", "line6", "line8"];
const cycle = (name) => colorList(...CYCLE.map((role, k) => [`theme:${role}`, `${name} ${k + 1}`]));

// ------------------------------------------------------------------ MA Ribbon

export const maRibbon = {
  id: "maribbon", title: "MA Ribbon", group: "Moving Averages", position: "overlay", needs: ["bars"],
  titleInputs: ["type", "fast", "slow"],
  description: "A ladder of moving averages from the fast length to the slow length, drawn as a ribbon. Each line uses the same average type and source; the fill fades through the ribbon.",
  inputs: [
    cycle("Average"),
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
    cycle("Session"),
    inp.width(),
    inp.select("anchor", "Reset", "Session", ["Session", "Week"]),
    inp.select("mode", "Measure from", "Session open", ["Session open", "Prior close"]),
    inp.bool("showLabels", "Session start marks", false, "Display"),
  ],
  compute({ bars, inputs, symbol, chartTf }) {
    const n = bars.length;
    const r = emptyResult();
    const anchor = inputs.anchor === "Week" ? "week" : "session";
    const values = nan(n);
    const colors = new Array(n);
    const breaks = [];
    const periods = anchoredPeriods(bars, anchor, symbol, barStep(bars, chartTf));
    periods.forEach((p, session) => {
      if (session) breaks.push(p.first);
      // Without the period's first bar there is no opening price to measure from.
      const base = !p.startKnown ? NaN : inputs.mode === "Prior close" ? (session ? bars[p.first - 1].c : NaN) : p.o;
      for (let i = p.first; i <= p.last; i++) {
        const b = bars[i];
        colors[i] = pick(inputs.colors, session % Math.max(1, inputs.colors.length));
        if (i !== p.mixedAt && Number.isFinite(base) && Number.isFinite(b.c) && base !== 0) values[i] = (b.c / base - 1) * 100;
      }
      if (inputs.showLabels && session) {
        const i = p.first;
        r.shapes.push({ kind: "label", i, price: Number.isFinite(values[i]) ? values[i] : 0, text: "session", position: "below", color: colors[i], size: 9 });
      }
    });
    if (periods.length && !periods.at(-1).startKnown) r.status = `${anchor === "week" ? "Week" : "Session"} open not loaded`;
    // Shapes on a pane are uncommon; only add them when the user asks for session marks.
    if (!inputs.showLabels) r.shapes = [];
    r.plots.push(line("return", "Session return %", values, pick(inputs.colors, 0), inputs.width, { colors, breaks }));
    r.levels.push({ value: 0, color: "theme:muted/55", dash: true });
    return r;
  },
};

// ------------------------------------------------------------------ Key Levels

/**
 * Prior day/week/month, overnight range, regular open and initial balance per bar. A level is NaN
 * unless its whole source is known: from the chart's bars, or from `history` (see sessionHistory).
 * `missing` names what the newest session lacks.
 */
export function keyLevelSeries(bars, symbol, opts = {}, { chartTf, history } = {}) {
  const n = bars.length;
  const out = {};
  const breaksOf = {};
  const missing = [];
  if (!n) return { series: out, breaks: breaksOf, missing };
  const step = barStep(bars, chartTf);
  const layout = barOpens(bars, step, symbol);
  const sessions = anchoredPeriods(bars, "session", symbol, step, layout);
  // A pass is only worth its cost when at least one level from that anchor is switched on.
  const wantWeek = !(opts.showPWH === false && opts.showPWL === false && opts.showPWC === false);
  const wantMonth = !(opts.showPMH === false && opts.showPML === false);
  for (const [id, anchor, fields, want, label] of [
    ["pd", "session", ["h", "l", "c"], true, "prior day"],
    ["pw", "week", ["h", "l", "c"], wantWeek, "prior week"],
    ["pm", "month", ["h", "l"], wantMonth, "prior month"],
  ]) {
    if (!want) continue;
    const periods = anchor === "session" ? sessions : anchoredPeriods(bars, anchor, symbol, step, layout);
    const prior = priorPeriods(periods, anchor, symbol, history?.hours);
    for (const f of fields) {
      const values = nan(n);
      periods.forEach((p, k) => { if (prior[k]) values.fill(prior[k][f], p.first, p.last + 1); });
      out[id + f] = values;
      breaksOf[id + f] = periods.slice(1).map(p => p.first);
    }
    if (!prior.at(-1)) missing.push(label);
  }

  const meta = symbolMeta(symbol) || { root: symbol };
  const ibMs = Math.max(5, Math.round(opts.ibMinutes || 60)) * 60000;
  for (const id of ["onh", "onl", "rtho", "ibh", "ibl"]) { out[id] = nan(n); breaksOf[id] = sessions.slice(1).map(p => p.first); }
  sessions.forEach((period, k) => {
    const rth = sessionProfileRange(period.t, meta, true);
    const common = { bars, layout, step, period, minutes: history?.minutes?.get(rth.sessionStart) };
    const newest = k === sessions.length - 1, end = bars[period.last].t + step;
    if (rth.start > rth.sessionStart) {
      const night = fillWindow({ ...common, from: rth.sessionStart, to: rth.start, high: out.onh, low: out.onl });
      if (newest && !night.range) missing.push("overnight range");
    }
    const day = fillWindow({ ...common, from: rth.start, to: rth.start + ibMs, high: out.ibh, low: out.ibl, open: out.rtho });
    if (newest && end > rth.start) {
      if (!day.open) missing.push("regular open");
      if (!day.range) missing.push("initial balance");
    }
  });
  return { series: out, breaks: breaksOf, missing };
}

export const keyLevels = {
  id: "keylevels", title: "Key Levels", group: "Trend", position: "overlay", needs: ["bars", "entryMinutes"],
  titleInputs: ["ibMinutes"],
  description: "Prior day, week and month high/low/close, the overnight high and low, the regular-session open and the initial balance. Levels develop from observed bars only and never use future data. Where the chart's bars cannot show a level exactly it is read from 1-minute or hourly history, or left out.",
  entryMinutes: sessionHistory({ minutes: true, hours: true }),
  inputs: [
    colorList(["theme:line7", "Prior highs"], ["theme:line1", "Prior lows"], ["theme:line4", "Prior closes"], ["theme:line2", "Overnight range"], ["theme:line3", "Regular open"], ["theme:line5", "Initial balance"]),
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
  compute({ bars, inputs, symbol, tick, chartTf, entryMinutes: history }) {
    const r = emptyResult();
    if (!bars.length) return r;
    const { series, missing } = keyLevelSeries(bars, symbol, inputs, { chartTf, history });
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
    const shown = {
      "prior day": inputs.showPDH || inputs.showPDL || inputs.showPDC, "prior week": inputs.showPWH || inputs.showPWL || inputs.showPWC,
      "prior month": inputs.showPMH || inputs.showPML, "overnight range": inputs.showONH || inputs.showONL,
      "regular open": inputs.showRTHOpen, "initial balance": inputs.showIB,
    };
    const absent = missing.filter(name => shown[name]);
    r.status = !absent.length ? "Prior periods · overnight · RTH open · initial balance · observed history only"
      : `${history?.loading ? "Loading" : "Not available from loaded history"}: ${absent.join(", ")}`;
    return r;
  },
};

export const trendParityIndicators = [maRibbon, sessionReturns, keyLevels];
