// Volatility estimators, choppiness and average daily range.
//
// Every estimator works on natural logs of the bar prices and returns the variance of one bar. The
// studies show the annualised percentage: 100 * sqrt(variance * bars per year), where a year is the
// chosen number of trading days times the symbol's own session length (see barsPerYear).
//
// u = ln(H/O), d = ln(L/O), c = ln(C/O), g = ln(O / previous C), n = window length.

import { isNseSymbol, symbolMeta } from "../util.js";
import { isNseFutures, nseClose } from "../data/nse-hours.js";
import { pick } from "./lib/color.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { anchoredPeriods, barStep, sessionHistory } from "./lib/coverage.js";
import { fmtPrice } from "./lib/format.js";
import { highest, isNum, lowest, nan, sma, source, sum, trueRange } from "./lib/math.js";
import { DAY, tradingDay } from "./lib/session.js";

const IST = 19800000;
const LN2 = Math.log(2);

// ---- shared with statistics.js

/** Minutes the symbol trades in one session: NSE 09:15 to its close on that date, else the feed's own hours (CME 18:00-17:00). */
export function sessionMinutes(symbol, t) {
  const meta = symbolMeta(symbol);
  if (isNseSymbol(symbol)) {
    const root = String(symbol).replace(/^NIFTY[FGHJKMNQUVXZ]\d{1,2}$/, "NIFTY");
    return nseClose(new Date(t + IST).toISOString().slice(0, 10), isNseFutures({ root, ...meta })) - (9 * 60 + 15);
  }
  const clock = (text) => { const [h, m] = String(text).split(":").map(Number); return h * 60 + m; };
  const open = clock(meta?.session?.open || "18:00"), close = clock(meta?.session?.close || "17:00");
  return Number.isFinite(open + close) ? (close - open + 1440) % 1440 || 1440 : 1380;
}

/** Bars in a year of `days` sessions. A bar of a day or more counts as whole trading days. */
export function barsPerYear(bars, chartTf, symbol, days) {
  return bars.length ? annualPeriods(bars, chartTf, symbol, days)(bars.length - 1) : NaN;
}

// NSE futures hours can change between sessions. Keep each closed bar on its own schedule.
export function annualPeriods(bars, chartTf, symbol, days) {
  const seconds = barStep(bars, chartTf) / 1000;
  if (seconds >= 86400) return () => days * (86400 / seconds);
  const periods = t => days * (sessionMinutes(symbol, t) * 60 / seconds);
  if (!isNseSymbol(symbol)) {
    const year = periods(bars[0]?.t);
    return () => year;
  }
  let day, year;
  return i => {
    const t = bars[i].t, date = Math.floor((t + IST) / DAY);
    if (date !== day) { day = date; year = periods(t); }
    return year;
  };
}

/** 1 where a bar opens a new session, so its open follows a break in trading. Bar 0 is not marked. */
export function sessionOpens(bars, symbol) {
  const out = new Uint8Array(bars.length);
  for (let i = 1, day = bars.length ? tradingDay(bars[0].t, symbol) : 0; i < bars.length; i++) {
    const next = tradingDay(bars[i].t, symbol);
    if (next !== day) { out[i] = 1; day = next; }
  }
  return out;
}

export const daysInput = () => inp.num("tradingDays", "Trading days per year", 252, { min: 1, max: 366, step: 1, group: "Annualising" });
export const gapsInput = () => inp.bool("sessionGaps", "Count the gap between sessions", true, "Annualising");

/** An empty result that says why, both as the pane reason and as the plain status string. */
export function notDrawn(kind, text, detail = "") {
  return { ...emptyResult(), status: text, reason: { kind, text, detail } };
}

// ---- estimators: variance of one bar

const ln = (a, b) => (a > 0 && b > 0 ? Math.log(a / b) : NaN);
const perBar = (bars, f) => Float64Array.from(bars, f);
const positive = (x) => (x > 0 ? x : x <= 0 ? 0 : NaN); // running sums can end a hair below zero

/** Parkinson (1980), J. Business 53: mean of ln(H/L)^2 / (4 ln 2). */
export function parkinson(bars, n) {
  return sma(perBar(bars, (b) => ln(b.h, b.l) ** 2 / (4 * LN2)), n).map(positive);
}

/** Garman & Klass (1980), J. Business 53: mean of 0.5 ln(H/L)^2 - (2 ln 2 - 1) ln(C/O)^2. */
export function garmanKlass(bars, n) {
  return sma(perBar(bars, (b) => 0.5 * ln(b.h, b.l) ** 2 - (2 * LN2 - 1) * ln(b.c, b.o) ** 2), n).map(positive);
}

/** Rogers & Satchell (1991), Ann. Appl. Prob. 1: mean of u(u - c) + d(d - c). Not biased by a trend. */
const rogersSatchellTerm = (b) => ln(b.h, b.o) * ln(b.h, b.c) + ln(b.l, b.o) * ln(b.l, b.c);
export const rogersSatchell = (bars, n) => sma(perBar(bars, rogersSatchellTerm), n).map(positive);

/** Rolling sample variance (n - 1). */
function sampleVariance(src, n) {
  const m = sma(src, n), sq = sma(src.map((x) => x * x), n);
  return m.map((mean, i) => positive((sq[i] - mean * mean) * n / (n - 1)));
}

/**
 * Yang & Zhang (2000), J. Business 73: var(g) + k var(c) + (1 - k) RogersSatchell, with sample
 * variances and k = 0.34 / (1.34 + (n + 1) / (n - 1)). `skip[i]` = 1 leaves that bar's opening gap out.
 */
export function yangZhang(bars, n, skip) {
  n = Math.max(2, n);
  const k = 0.34 / (1.34 + (n + 1) / (n - 1));
  const gap = perBar(bars, (b, i) => (i === 0 ? NaN : skip?.[i] ? 0 : ln(b.o, bars[i - 1].c)));
  const open = sampleVariance(gap, n), close = sampleVariance(perBar(bars, (b) => ln(b.c, b.o)), n);
  const rs = rogersSatchell(bars, n);
  return open.map((v, i) => v + k * close[i] + (1 - k) * rs[i]);
}

/**
 * EWMA, RiskMetrics Technical Document (1996): v = lambda * v + (1 - lambda) * r^2, r = ln(C / previous C).
 * Seeded with the mean of the first `seed` squared returns. A skipped or invalid return leaves v as it was.
 */
export function ewmaVariance(bars, lambda, seed, skip) {
  const out = nan(bars.length);
  let v = NaN, total = 0, count = 0;
  for (let i = 1; i < bars.length; i++) {
    const r = skip?.[i] ? NaN : ln(bars[i].c, bars[i - 1].c);
    if (isNum(r)) {
      if (count < seed) { total += r * r; if (++count === seed) v = total / seed; }
      else v = lambda * v + (1 - lambda) * r * r;
    }
    out[i] = v;
  }
  return out;
}

/** Choppiness, E. W. Dreiss: 100 * log10(sum of true range / (highest high - lowest low)) / log10(n). */
export function choppiness(bars, n) {
  n = Math.max(2, n);
  const tr = sum(trueRange(bars), n), hi = highest(source(bars, "high"), n), lo = lowest(source(bars, "low"), n);
  return tr.map((t, i) => (hi[i] > lo[i] ? (100 * Math.log10(t / (hi[i] - lo[i]))) / Math.log10(n) : NaN));
}

// ---- definitions

function volatilityStudy({ id, title, shortTitle, description, color, inputs = [], minBars, titleInputs = ["length"], variance }) {
  return {
    id, title, shortTitle, description, group: "Volatility", position: "pane", needs: ["bars"], titleInputs, minBars,
    inputs: [...inputs, daysInput(), inp.colors([color], "Line"), inp.width()],
    compute({ bars, inputs: x, symbol, chartTf }) {
      const r = emptyResult(), year = annualPeriods(bars, chartTf, symbol, x.tradingDays);
      const values = variance(bars, x, symbol, chartTf).map((v, i) => 100 * Math.sqrt(v * year(i)));
      r.plots.push(line("vol", `${title} % a year`, values, pick(x.colors, 0), x.width));
      return r;
    },
  };
}
const length = (dflt = 20) => inp.num("length", "Length", dflt, { min: 2, max: 500, step: 1 });
/** Session gaps matter on intraday bars only: a daily bar always follows one. */
const skipped = (bars, x, symbol, chartTf) => (x.sessionGaps || barStep(bars, chartTf) >= DAY ? null : sessionOpens(bars, symbol));

export const yangZhangVol = volatilityStudy({
  id: "vol_yangzhang", title: "Yang-Zhang Volatility", shortTitle: "Yang-Zhang", color: "theme:line1",
  description: "Volatility from open, high, low, close and the gap before each bar. Handles both trends and gaps.",
  inputs: [length(), gapsInput()], minBars: (x) => x.length + 1,
  variance: (bars, x, symbol, tf) => yangZhang(bars, x.length, skipped(bars, x, symbol, tf)),
});
export const garmanKlassVol = volatilityStudy({
  id: "vol_garmanklass", title: "Garman-Klass Volatility", shortTitle: "Garman-Klass", color: "theme:line2",
  description: "Volatility from open, high, low and close inside each bar. Gaps between bars are not counted.",
  inputs: [length()], variance: (bars, x) => garmanKlass(bars, x.length),
});
export const parkinsonVol = volatilityStudy({
  id: "vol_parkinson", title: "Parkinson Volatility", shortTitle: "Parkinson", color: "theme:line3",
  description: "Volatility from the high-low range of each bar. Gaps between bars are not counted.",
  inputs: [length()], variance: (bars, x) => parkinson(bars, x.length),
});
export const rogersSatchellVol = volatilityStudy({
  id: "vol_rogerssatchell", title: "Rogers-Satchell Volatility", shortTitle: "Rogers-Satchell", color: "theme:line4",
  description: "Volatility inside each bar that a steady trend does not inflate. Gaps between bars are not counted.",
  inputs: [length()], variance: (bars, x) => rogersSatchell(bars, x.length),
});
export const ewmaVol = volatilityStudy({
  id: "vol_ewma", title: "EWMA Volatility", shortTitle: "EWMA Vol", color: "theme:line5", titleInputs: ["lambda"],
  description: "Volatility of closing returns in which recent bars weigh more. 0.94 is the RiskMetrics daily decay.",
  inputs: [
    inp.num("lambda", "Decay", 0.94, { min: 0.5, max: 0.999, step: 0.01 }),
    inp.num("seedLength", "Starting average, bars", 20, { min: 1, max: 500, step: 1 }), gapsInput(),
  ],
  minBars: (x) => x.seedLength + 1,
  variance: (bars, x, symbol, tf) => ewmaVariance(bars, x.lambda, x.seedLength, skipped(bars, x, symbol, tf)),
});

export const choppinessIndex = {
  id: "choppiness", title: "Choppiness Index", shortTitle: "Choppiness", group: "Volatility", position: "pane", needs: ["bars"], titleInputs: ["length"],
  description: "Near 100 the market moves sideways, near 0 it moves in one direction. It says nothing about which direction.",
  inputs: [
    length(14),
    inp.num("choppy", "Sideways above", 61.8, { min: 0, max: 100, step: 0.1, group: "Levels" }),
    inp.num("trending", "Trending below", 38.2, { min: 0, max: 100, step: 0.1, group: "Levels" }),
    inp.bool("showZone", "Zone", true, "Levels"),
    { ...inp.colors(["theme:line1", "theme:muted/8"]), labels: ["Line", "Zone"] }, inp.width(),
  ],
  compute({ bars, inputs }) {
    const r = emptyResult();
    r.plots.push(line("chop", "Choppiness", choppiness(bars, inputs.length), pick(inputs.colors, 0), inputs.width));
    r.levels.push({ value: inputs.choppy, color: "theme:muted/45" }, { value: inputs.trending, color: "theme:muted/45" });
    if (inputs.showZone) r.fills.push({ from: inputs.choppy, to: inputs.trending, color: pick(inputs.colors, 1) });
    return r;
  },
};

/**
 * Average daily range: the mean high - low of the `n` complete sessions before each session.
 * upper = session low so far + ADR, lower = session high so far - ADR. Sessions come from the chart's
 * bars, and from hourly history for those the chart does not hold in full. Nothing is drawn for a
 * session with fewer than `n` complete ones before it, or whose own opening is not loaded.
 */
export function dailyRanges(bars, n, symbol, chartTf, hours) {
  const step = barStep(bars, chartTf), count = bars.length;
  const upper = nan(count), lower = nan(count), breaks = [];
  const sessions = anchoredPeriods(bars, "session", symbol, step), known = new Map();
  for (const p of hours?.length ? anchoredPeriods(hours, "session", symbol, 3600000) : []) if (p.whole) known.set(p.id, p.h - p.l);
  for (const p of sessions) if (p.whole) known.set(p.id, p.h - p.l);
  const ids = [...known.keys()].sort((a, b) => a - b);
  let last = null, have = 0, k = 0;
  for (const p of sessions) {
    while (k < ids.length && ids[k] < p.id) k++;
    if (p.first > 0) breaks.push(p.first);
    last = null; have = k;
    if (k < n || !p.startKnown) continue;
    let adr = 0;
    for (let j = k - n; j < k; j++) adr += known.get(ids[j]) / n;
    let hi = -Infinity, lo = Infinity;
    for (let i = p.first; i <= p.last; i++) {
      hi = Math.max(hi, bars[i].h); lo = Math.min(lo, bars[i].l);
      upper[i] = lo + adr; lower[i] = hi - adr;
    }
    last = { adr, range: hi - lo };
  }
  return { upper, lower, breaks, last, have };
}

const hourly = sessionHistory({ hours: true });
export const averageDailyRange = {
  id: "adr", title: "Average Daily Range", shortTitle: "ADR", group: "Volatility", position: "overlay", needs: ["bars", "entryMinutes"], titleInputs: ["sessions"],
  description: "Where today's high and low would sit if the session travels its average range. The table shows how much of that range is used.",
  inputs: [
    inp.num("sessions", "Sessions to average", 14, { min: 1, max: 100, step: 1 }),
    inp.bool("showTable", "Range table", true, "Display"),
    { ...inp.colors(["theme:up", "theme:down"]), labels: ["Upper", "Lower"] }, inp.width(),
  ],
  entryMinutes: hourly,
  compute({ bars, inputs, symbol, chartTf, tick, entryMinutes }) {
    const n = inputs.sessions, a = dailyRanges(bars, n, symbol, chartTf, entryMinutes?.hours);
    if (!a.upper.some(isNum)) {
      if (!bars.length) return emptyResult();
      if (entryMinutes?.loading) return notDrawn("loading", "Loading session history");
      return notDrawn("history", "Not enough sessions", `It averages ${n} complete sessions and ${a.have} are available. Use fewer sessions, or scroll back to load more.`);
    }
    const r = emptyResult(), extra = { type: "step", breaks: a.breaks };
    r.plots.push(line("upper", "ADR upper", a.upper, pick(inputs.colors, 0), inputs.width, extra));
    r.plots.push(line("lower", "ADR lower", a.lower, pick(inputs.colors, 1), inputs.width, extra));
    if (inputs.showTable && a.last) {
      const used = a.last.adr > 0 ? `${Math.round((100 * a.last.range) / a.last.adr)}%` : "";
      r.table = { position: "top_right", rows: [[`ADR (${n})`, fmtPrice(a.last.adr, tick)], ["This session", fmtPrice(a.last.range, tick)], ["Used", used]] };
    }
    return r;
  },
};

export const volatilityRangeIndicators = [
  yangZhangVol, garmanKlassVol, parkinsonVol, rogersSatchellVol, ewmaVol, choppinessIndex, averageDailyRange,
];
