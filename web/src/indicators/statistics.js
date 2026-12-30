// Statistics: correlation, cointegration spread, Hurst, autocorrelation, change points, R-squared,
// Sharpe, Kelly, risk of ruin and volume by hour.
//
// Every value uses only the bars up to and including its own. Studies of a second symbol read its
// candles from the chart's shared request cache (no subscription), or from `ctx.compare` when a host
// passes { symbol, bars } itself. They compare candles that open at the same instant and have closed.

import { isNseSymbol } from "../util.js";
import { CLEAR, pick } from "./lib/color.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { barStep } from "./lib/coverage.js";
import { fmtSi } from "./lib/format.js";
import { isNum, nan, sma } from "./lib/math.js";
import { DAY, nyOffset, tradingDay, tradingDayStart } from "./lib/session.js";
import { annualPeriods, daysInput, gapsInput, notDrawn, sessionOpens } from "./volatility-range.js";

const HOUR = 3600000;
const colors = (dflt, labels) => ({ ...inp.colors(dflt), labels });
const constant = (bars, v) => new Float64Array(bars.length).fill(v);

// ---- returns

/** Close-to-close returns, log or simple. Bar 0, invalid prices and skipped bars give NaN. */
export function returns(bars, { log = false, skip = null } = {}) {
  const out = nan(bars.length);
  for (let i = 1; i < bars.length; i++) {
    const a = bars[i - 1].c, b = bars[i].c;
    if (a > 0 && b > 0 && !skip?.[i]) out[i] = log ? Math.log(b / a) : b / a - 1;
  }
  return out;
}
/** Bars whose return spans a session break, when the user leaves those out. Daily bars always do. */
const gapSkip = (bars, x, symbol, chartTf) => (x.sessionGaps || barStep(bars, chartTf) >= DAY ? null : sessionOpens(bars, symbol));

// ---- a second symbol

const SECOND = { NIFTY: "NIFTY_SPOT", NIFTY_SPOT: "NIFTY", NQ: "GC", GC: "NQ" };
const rootOf = (symbol) => String(symbol || "").replace(/^(NIFTY|[A-Z]{1,4})[FGHJKMNQUVXZ]\d{1,2}$/, "$1");
const secondInput = () => ({
  ...inp.select("second", "Second symbol", "Auto", ["Auto", "NIFTY", "NIFTY_SPOT", "NQ", "GC"]), perSymbol: true,
  optionLabels: { NIFTY: "NIFTY futures", NIFTY_SPOT: "NIFTY index" },
});
export function secondSymbol(symbol, choice) {
  if (choice !== "Auto") return choice;
  return SECOND[rootOf(symbol)] || (isNseSymbol(symbol) ? "NIFTY" : null);
}

/** `entryMinutes` hook: lets compute() ask the chart's cache for one other symbol on the same interval. */
export function secondHistory(sources, bars, tf) {
  return {
    get(symbol) {
      const limit = [500, 1000, 2000].find((n) => n >= bars.length + 50) || 5000;
      const query = new URLSearchParams({ symbol, tf, limit });
      const e = sources.get(`second:${symbol}:${tf}:${limit}`, "/api/bars?" + query, Math.max(10000, Math.min(60000, tf * 250)), 20000);
      const got = e.value?.bars;
      // The newest candle was still forming when it was read.
      return { status: e.status, bars: Array.isArray(got) ? got.slice(0, -1) : null };
    },
  };
}

/** Bars of both symbols that open at the same time: { at: index in `bars`, a: closes, b: second closes }. */
export function matchBars(bars, second) {
  const at = [], a = [], b = [];
  for (let i = 0, j = 0; i < bars.length; i++) {
    while (j < second.length && second[j].t < bars[i].t) j++;
    if (j < second.length && second[j].t === bars[i].t && bars[i].c > 0 && second[j].c > 0) { at.push(i); a.push(bars[i].c); b.push(second[j].c); }
  }
  return { at, a, b };
}

/** The matched pair for a study, or { result } explaining why there is none. */
function pairFor({ bars, symbol, inputs, compare, entryMinutes }, needed) {
  if (!bars.length) return { result: emptyResult() };
  const name = compare?.symbol || secondSymbol(symbol, inputs.second);
  if (!name) return { result: notDrawn("unavailable", "Choose a second symbol") };
  if (rootOf(name) === rootOf(symbol)) return { result: notDrawn("unavailable", "Choose a different second symbol") };
  const got = compare || entryMinutes?.get?.(name);
  if (!got?.bars) {
    return { result: got?.status === "loading" ? notDrawn("loading", `Loading ${name} candles`) : notDrawn("unavailable", `${name} candles are not available here`) };
  }
  const pair = matchBars(bars, got.bars);
  if (!pair.at.length) return { result: notDrawn("unavailable", `No ${name} candles at the same times`) };
  if (pair.at.length < needed) {
    return { result: notDrawn("history", "", `It needs ${needed} candles shared with ${name} and ${pair.at.length} are loaded.`) };
  }
  return { name, pair };
}

/** Means and centred sums of x and y over the `n` values ending at k. */
function moments(x, y, k, n) {
  let mx = 0, my = 0, sxx = 0, syy = 0, sxy = 0;
  for (let i = k - n + 1; i <= k; i++) { mx += x[i]; my += y[i]; }
  mx /= n; my /= n;
  for (let i = k - n + 1; i <= k; i++) { const p = x[i] - mx, q = y[i] - my; sxx += p * p; syy += q * q; sxy += p * q; }
  return { mx, my, sxx, syy, sxy };
}

/** Pearson (1895): r = Sxy / sqrt(Sxx Syy) over the last n values. NaN when either side does not move. */
export function correlation(x, y, n) {
  const out = nan(x.length);
  for (let k = n - 1; k < x.length; k++) {
    const m = moments(x, y, k, n);
    if (m.sxx > 0 && m.syy > 0) out[k] = Math.max(-1, Math.min(1, m.sxy / Math.sqrt(m.sxx * m.syy)));
  }
  return out;
}

export const correlationStudy = {
  id: "correlation", title: "Correlation", group: "Statistics", position: "pane", needs: ["bars", "entryMinutes"], titleInputs: ["second", "length"],
  description: "How closely this symbol and a second one move together: 1 in step, 0 unrelated, -1 opposite. Closed candles only.",
  inputs: [
    secondInput(), inp.num("length", "Length", 50, { min: 3, max: 500, step: 1 }),
    inp.select("of", "Compare", "Returns", ["Returns", "Prices"]), inp.colors(["theme:line1"], "Line"), inp.width(),
  ],
  entryMinutes: secondHistory,
  compute(ctx) {
    const { bars, inputs } = ctx, onReturns = inputs.of === "Returns", n = inputs.length;
    const { result, name, pair } = pairFor(ctx, n + (onReturns ? 1 : 0));
    if (result) return result;
    const change = (v) => v.slice(1).map((p, i) => Math.log(p / v[i])), from = onReturns ? 1 : 0;
    const c = onReturns ? correlation(change(pair.a), change(pair.b), n) : correlation(pair.a, pair.b, n);
    const values = nan(bars.length);
    c.forEach((v, k) => { values[pair.at[k + from]] = v; });
    const r = emptyResult();
    r.plots.push(line("corr", `Correlation with ${name}`, values, pick(inputs.colors, 0), inputs.width));
    r.levels.push({ value: 1, color: CLEAR }, { value: 0, style: "dotted" }, { value: -1, color: CLEAR }); // unseen, they hold the scale at -1 to 1
    r.status = `With ${name}, closed candles`;
    return r;
  },
};

/**
 * Engle & Granger (1987), Econometrica 55. Over the last n matched candles fit
 * ln A = alpha + beta ln B + e by least squares; z = e now / sqrt(sum e^2 / (n - 2)).
 */
export function pairFit(x, y, k, n) {
  const m = moments(x, y, k, n);
  if (!(m.sxx > 0)) return null;
  const beta = m.sxy / m.sxx, alpha = m.my - beta * m.mx;
  const residual = (i) => y[i] - alpha - beta * x[i];
  let sse = 0;
  for (let i = k - n + 1; i <= k; i++) sse += residual(i) ** 2;
  const sd = Math.sqrt(sse / (n - 2)), spread = residual(k);
  return { alpha, beta, spread, z: sd > 1e-12 ? spread / sd : NaN, residual };
}

/** Dickey-Fuller t on the residuals, no lags: change in e = gamma e(previous) + u, t = gamma / se(gamma). */
export function dickeyFuller(e) {
  let see = 0, sed = 0, sse = 0;
  for (let i = 1; i < e.length; i++) { see += e[i - 1] ** 2; sed += e[i - 1] * (e[i] - e[i - 1]); }
  const gamma = sed / see;
  for (let i = 1; i < e.length; i++) sse += (e[i] - e[i - 1] - gamma * e[i - 1]) ** 2;
  return gamma / Math.sqrt(sse / (e.length - 2) / see);
}
/** 5% critical value for two series with a constant: MacKinnon (2010), Queen's Economics working paper 1227, table 2. */
export const cointegrationCritical = (t) => -3.33613 - 6.1101 / t - 6.823 / (t * t);

export const cointegrationSpread = {
  id: "cointegration", title: "Cointegration Spread", shortTitle: "Coint. Spread", group: "Statistics", position: "pane", needs: ["bars", "entryMinutes"], titleInputs: ["second", "length"],
  description: "The distance between this symbol and its fitted relation to a second one, in standard deviations. The note says whether the pair passes a cointegration test at 5% on the latest window; without that, the spread need not return to zero.",
  inputs: [
    secondInput(), inp.num("length", "Length", 200, { min: 20, max: 1000, step: 1 }),
    inp.select("show", "Show", "Z-score", ["Z-score", "Spread %"]),
    inp.num("band", "Band, standard deviations", 2, { min: 0.1, max: 10, step: 0.1, group: "Levels" }),
    inp.colors(["theme:line4"], "Line"), inp.width(),
  ],
  entryMinutes: secondHistory,
  compute(ctx) {
    const { bars, inputs } = ctx, n = inputs.length;
    const { result, name, pair } = pairFor(ctx, n);
    if (result) return result;
    const x = pair.b.map(Math.log), y = pair.a.map(Math.log), values = nan(bars.length), zscore = inputs.show === "Z-score";
    let fit = null;
    for (let k = n - 1; k < x.length; k++) {
      fit = pairFit(x, y, k, n);
      if (fit) values[pair.at[k]] = zscore ? fit.z : 100 * Math.expm1(fit.spread);
    }
    const r = emptyResult();
    r.plots.push(line("spread", zscore ? `Spread to ${name}, z` : `Spread to ${name}, %`, values, pick(inputs.colors, 0), inputs.width));
    r.levels.push({ value: 0, style: "dotted" });
    if (zscore) r.levels.push({ value: inputs.band }, { value: -inputs.band });
    if (fit) {
      const e = Array.from({ length: n }, (_, i) => fit.residual(x.length - n + i)), t = dickeyFuller(e);
      const verdict = !isNum(t) ? "test not possible" : t < cointegrationCritical(n - 1) ? "cointegrated at 5%" : "not cointegrated at 5%";
      r.status = `With ${name}, beta ${fit.beta.toFixed(2)}, ${verdict}`;
    }
    return r;
  },
};

// ---- one series

/**
 * Rescaled range of the n returns ending at price index i (Hurst 1951; Mandelbrot & Wallis 1969): the
 * range of the running sum of deviations from the mean, starting at 0, over their population deviation.
 */
export function rescaledRange(logPrice, i, n) {
  const start = logPrice[i - n], mean = (logPrice[i] - start) / n;
  let hi = 0, lo = 0, ss = 0;
  for (let j = 1; j <= n; j++) {
    const at = i - n + j, dev = logPrice[at] - start - j * mean, step = logPrice[at] - logPrice[at - 1] - mean;
    if (dev > hi) hi = dev; else if (dev < lo) lo = dev;
    ss += step * step;
  }
  const sd = Math.sqrt(ss / n);
  return sd > 1e-12 ? (hi - lo) / sd : NaN;
}
/** Anis & Lloyd (1976), Biometrika 63: expected R/S of n independent normal values. */
export function expectedRescaledRange(n) {
  let g = n % 2 ? 2 / Math.sqrt(Math.PI) : Math.sqrt(Math.PI); // gamma((n - 1) / 2) / gamma(n / 2)
  for (let m = n % 2 ? 3 : 2; m < n; m += 2) g *= (m - 1) / m;
  let s = 0;
  for (let i = 1; i < n; i++) s += Math.sqrt((n - i) / i);
  return (g / Math.sqrt(Math.PI)) * s;
}
/**
 * Hurst exponent over `window` returns: the slope of ln(mean R/S) on ln(n) for n = 8, 16 ... window / 2.
 * `corrected` subtracts the slope independent returns would show and adds 0.5, as short blocks read high.
 */
export function hurst(logPrice, window, corrected = true) {
  const sizes = [];
  for (let n = 8; n <= window / 2; n *= 2) sizes.push(n);
  const mid = sizes.reduce((s, n) => s + Math.log(n), 0) / sizes.length;
  const weight = sizes.map((n) => Math.log(n) - mid), scale = weight.reduce((s, w) => s + w * w, 0);
  const base = corrected ? sizes.map((n) => Math.log(expectedRescaledRange(n))) : sizes.map(() => 0);
  const count = logPrice.length, out = nan(count);
  const rs = sizes.map((n) => { const v = nan(count); for (let i = n; i < count; i++) v[i] = rescaledRange(logPrice, i, n); return v; });
  for (let i = window; i < count; i++) {
    let slope = 0;
    for (let s = 0; s < sizes.length; s++) {
      let total = 0, blocks = 0;
      for (let end = i; end > i - window; end -= sizes[s]) if (rs[s][end] > 0) { total += rs[s][end]; blocks++; }
      slope += weight[s] * (Math.log(total / blocks) - base[s]);
    }
    out[i] = slope / scale + (corrected ? 0.5 : 0);
  }
  return out;
}

export const hurstStudy = {
  id: "hurst", title: "Hurst Exponent", shortTitle: "Hurst", group: "Statistics", position: "pane", needs: ["bars"], titleInputs: ["window"],
  description: "Above 0.5 moves have tended to continue, below 0.5 to reverse, near 0.5 neither. Rescaled-range method; it is noisy, so small differences from 0.5 mean little.",
  inputs: [
    inp.select("window", "Bars used", "128", ["64", "128", "256", "512"]), inp.bool("corrected", "Correct for short samples", true),
    inp.colors(["theme:line1"], "Line"), inp.width(),
  ],
  minBars: (x) => Number(x.window) + 1,
  compute({ bars, inputs }) {
    const r = emptyResult();
    r.plots.push(line("hurst", "Hurst", hurst(Float64Array.from(bars, (b) => Math.log(b.c)), Number(inputs.window), inputs.corrected), pick(inputs.colors, 0), inputs.width));
    r.levels.push({ value: 0.5 });
    return r;
  },
};

/** Sample autocorrelation (Box & Jenkins): sum (x[t] - m)(x[t - lag] - m) / sum (x[t] - m)^2 over n values. */
export function autocorrelation(x, n, lag) {
  const out = nan(x.length), mean = sma(x, n);
  for (let i = n - 1; i < x.length; i++) {
    if (!isNum(mean[i])) continue;
    let top = 0, bottom = 0;
    for (let j = i - n + 1; j <= i; j++) {
      const d = x[j] - mean[i];
      bottom += d * d;
      if (j - lag > i - n) top += d * (x[j - lag] - mean[i]);
    }
    if (bottom > 1e-24) out[i] = top / bottom;
  }
  return out;
}

export const autocorrelationStudy = {
  id: "autocorrelation", title: "Autocorrelation", shortTitle: "Autocorr.", group: "Statistics", position: "pane", needs: ["bars"], titleInputs: ["length", "lag"],
  description: "Whether a return tends to be followed by one in the same direction (above 0) or the opposite one (below 0). Inside the band it is no different from chance at 95%.",
  inputs: [
    inp.num("length", "Length", 100, { min: 10, max: 500, step: 1 }), inp.num("lag", "Bars apart", 1, { min: 1, max: 100, step: 1 }),
    inp.bool("showBand", "95% band", true, "Levels"), colors(["theme:line1", "theme:muted/8"], ["Line", "Band"]), inp.width(),
  ],
  minBars: (x) => x.length + 1,
  compute({ bars, inputs }) {
    const n = inputs.length;
    if (inputs.lag >= n) return notDrawn("empty", "Bars apart must be less than the length");
    const r = emptyResult(), band = 1.96 / Math.sqrt(n); // Bartlett (1946), for independent values
    r.plots.push(line("acf", `Autocorrelation, lag ${inputs.lag}`, autocorrelation(returns(bars, { log: true }), n, inputs.lag), pick(inputs.colors, 0), inputs.width));
    r.levels.push({ value: 0, style: "dotted" });
    if (inputs.showBand) { r.levels.push({ value: band }, { value: -band }); r.fills.push({ from: band, to: -band, color: pick(inputs.colors, 1) }); }
    return r;
  },
};

/**
 * Two-sided CUSUM, Page (1954), Biometrika 41. z = (x - mean) / sd of the n returns before this one, then
 * up = max(0, up + z - drift) and down = max(0, down - z - drift). Passing `limit` marks a change and
 * restarts both sums. For volatility, z is replaced by (z^2 - 1) / sqrt(2), which has mean 0 and variance 1.
 */
export function changePoints(x, n, drift, limit, volatility = false) {
  const up = nan(x.length), down = nan(x.length), changes = [];
  const mean = sma(x, n), square = sma(x.map((v) => v * v), n);
  let hi = 0, lo = 0;
  for (let i = n; i < x.length; i++) {
    const m = mean[i - 1], sd = Math.sqrt(((square[i - 1] - m * m) * n) / (n - 1));
    if (!isNum(x[i]) || !(sd > 1e-12)) continue;
    let z = (x[i] - m) / sd;
    if (volatility) z = (z * z - 1) / Math.SQRT2;
    up[i] = hi = Math.max(0, hi + z - drift);
    down[i] = lo = Math.max(0, lo - z - drift);
    if (hi > limit || lo > limit) { changes.push({ i, up: hi > limit }); hi = lo = 0; }
  }
  return { up, down, changes };
}

export const changePointStudy = {
  id: "changepoint", title: "Change Points", group: "Statistics", position: "pane", needs: ["bars"], titleInputs: ["detect", "length"],
  description: "Adds up unusual returns until they pass a limit, then marks a change in drift or in volatility. A mark comes some bars after the change began, and is never moved.",
  inputs: [
    inp.select("detect", "Look for a change in", "Drift", ["Drift", "Volatility"]),
    inp.num("length", "Bars to compare with", 50, { min: 5, max: 500, step: 1 }),
    inp.num("allowance", "Ignore moves under, deviations", 0.5, { min: 0, max: 5, step: 0.1 }),
    inp.num("limit", "Limit, deviations", 5, { min: 0.5, max: 50, step: 0.5 }),
    colors(["theme:up", "theme:down"], ["Rise", "Fall"]), inp.width(),
  ],
  minBars: (x) => x.length + 2,
  compute({ bars, inputs }) {
    const r = emptyResult(), c = inputs.colors;
    const { up, down, changes } = changePoints(returns(bars, { log: true }), inputs.length, inputs.allowance, inputs.limit, inputs.detect === "Volatility");
    r.plots.push(line("rise", `${inputs.detect} rising`, up, pick(c, 0), inputs.width), line("fall", `${inputs.detect} falling`, down.map((v) => -v), pick(c, 1), inputs.width));
    r.levels.push({ value: inputs.limit }, { value: 0, style: "dotted" }, { value: -inputs.limit });
    for (const { i, up: rose } of changes) {
      r.shapes.push({ kind: rose ? "triangle-up" : "triangle-down", i, t: bars[i].t, price: rose ? up[i] : -down[i], size: 8, color: pick(c, rose ? 0 : 1), tooltip: `${inputs.detect} ${rose ? "rose" : "fell"}` });
    }
    return r;
  },
};

/** Least-squares line through n closes: { r2 = Sxy^2 / (Sxx Syy), slope per bar }. Sxx = n (n^2 - 1) / 12. */
export function rSquared(bars, n) {
  const r2 = nan(bars.length), slope = nan(bars.length), sxx = (n * (n * n - 1)) / 12, mid = (n - 1) / 2;
  const mean = sma(Float64Array.from(bars, (b) => b.c), n);
  for (let i = n - 1; i < bars.length; i++) {
    let sxy = 0, syy = 0;
    for (let j = 0; j < n; j++) { const d = bars[i - n + 1 + j].c - mean[i]; sxy += (j - mid) * d; syy += d * d; }
    slope[i] = sxy / sxx;
    if (syy > 1e-18) r2[i] = Math.min(1, (sxy * sxy) / (sxx * syy));
  }
  return { r2, slope };
}

export const rSquaredStudy = {
  id: "rsquared", title: "R-Squared Fit", shortTitle: "R-Squared", group: "Statistics", position: "pane", needs: ["bars"], titleInputs: ["length"],
  description: "How well a straight line fits recent closes: 1 is a perfect line, 0 is no trend. The colour shows which way the line slopes.",
  inputs: [
    inp.num("length", "Length", 50, { min: 3, max: 500, step: 1 }), inp.num("strong", "Strong fit from", 0.7, { min: 0, max: 1, step: 0.05, group: "Levels" }),
    colors(["theme:up", "theme:down"], ["Sloping up", "Sloping down"]), inp.width(),
  ],
  compute({ bars, inputs }) {
    const r = emptyResult(), { r2, slope } = rSquared(bars, inputs.length);
    r.plots.push(line("r2", "R-squared", r2, pick(inputs.colors, 0), inputs.width, { colors: Array.from(slope, (s) => pick(inputs.colors, s < 0 ? 1 : 0)) }));
    r.levels.push({ value: inputs.strong }, { value: 0, style: "dotted" });
    return r;
  },
};

// ---- Sharpe, Kelly and risk of ruin: from bar returns, or from a record the user types in

const BARS = "Bar returns", RECORD = "Entered trade record";
const basisInput = () => inp.select("basis", "Calculate from", BARS, [BARS, RECORD]);
const recordInputs = () => [
  inp.num("winRate", "Winning trades, %", 0, { min: 0, max: 100, step: 0.1, group: RECORD }),
  inp.num("averageWin", "Average win", 0, { min: 0, step: 0.01, group: RECORD }),
  inp.num("averageLoss", "Average loss (no minus sign)", 0, { min: 0, step: 0.01, group: RECORD }),
];
const barInputs = (dflt) => [inp.num("length", "Bars", dflt, { min: 10, max: 1000, step: 1, group: BARS }), gapsInputIn(BARS)];
const gapsInputIn = (group) => ({ ...gapsInput(), group });
const needsRecord = (detail) => notDrawn("empty", "Enter your trade record in its settings", detail);
const said = (inputs) => (inputs.basis === RECORD ? "From your entered trade record" : `From the returns of ${inputs.length} bars, as if long`);
const tag = (inputs) => (inputs.basis === RECORD ? "your trades" : "bar returns");
const barsUsed = (x) => (x.basis === RECORD ? 1 : x.length + 1);

/** Sharpe (1994), J. Portfolio Management 21: (mean - risk-free) / sample deviation, times sqrt(periods a year). */
export const sharpeRatio = (mean, sd, perYear, riskFree = 0) => (sd > 0 && perYear > 0 ? ((mean - riskFree / perYear) / sd) * Math.sqrt(perYear) : NaN);

/** Rolling value of `f(window start, end)` where all n values are numbers. */
function rolling(x, n, f) {
  const out = nan(x.length), full = sma(x, n);
  for (let i = n - 1; i < x.length; i++) if (isNum(full[i])) out[i] = f(i - n + 1, i, full[i]);
  return out;
}
/** With session gaps left out, the bars that remain are packed together, so a window holds n real returns. */
function packed(x, n, f) {
  const at = [], kept = [];
  x.forEach((v, i) => { if (isNum(v)) { at.push(i); kept.push(v); } });
  const out = nan(x.length), values = rolling(Float64Array.from(kept), n, (from, to, mean) => f(kept, from, to, mean, at[to]));
  values.forEach((v, k) => { out[at[k]] = v; });
  return out;
}

export const sharpeStudy = {
  id: "sharpe", title: "Sharpe Ratio", shortTitle: "Sharpe", group: "Statistics", position: "pane", needs: ["bars"], titleInputs: ["basis"],
  description: "Return above the risk-free rate for each unit of volatility, over a year. Uses the returns of the bars as if you were long throughout, or the trade record you enter. The note says which.",
  inputs: [
    basisInput(), inp.num("riskFree", "Risk-free rate, % a year", 0, { min: 0, max: 100, step: 0.1 }), ...barInputs(100), daysInput(),
    inp.num("averageReturn", "Average return a trade, %", 0, { step: 0.01, group: RECORD }),
    inp.num("deviation", "Standard deviation of those returns, %", 0, { min: 0, step: 0.01, group: RECORD }),
    inp.num("tradesPerYear", "Trades per year", 0, { min: 0, step: 1, group: RECORD }),
    inp.colors(["theme:line1"], "Line"), inp.width(),
  ],
  minBars: barsUsed,
  compute({ bars, inputs, symbol, chartTf }) {
    const rf = inputs.riskFree / 100;
    let values;
    if (inputs.basis === RECORD) {
      const s = sharpeRatio(inputs.averageReturn / 100, inputs.deviation / 100, inputs.tradesPerYear, rf);
      if (!isNum(s)) return needsRecord("It needs the average return, its standard deviation and the trades per year.");
      values = constant(bars, s);
    } else {
      const year = annualPeriods(bars, chartTf, symbol, inputs.tradingDays), x = returns(bars, { skip: gapSkip(bars, inputs, symbol, chartTf) });
      values = packed(x, inputs.length, (v, from, to, mean, barIndex) => {
        let ss = 0;
        for (let i = from; i <= to; i++) ss += (v[i] - mean) ** 2;
        const sd = Math.sqrt(ss / (to - from));
        return sharpeRatio(mean, sd > 1e-12 ? sd : 0, year(barIndex), rf);
      });
    }
    const r = emptyResult();
    r.plots.push(line("sharpe", `Sharpe (${tag(inputs)})`, values, pick(inputs.colors, 0), inputs.width));
    r.levels.push({ value: 0, style: "dotted" });
    r.status = said(inputs);
    return r;
  },
};

/** Win rate and average win and loss of v[from..to]; unchanged bars are not trades. */
function record(v, from, to) {
  let wins = 0, losses = 0, won = 0, lost = 0;
  for (let i = from; i <= to; i++) { if (v[i] > 0) { wins++; won += v[i]; } else if (v[i] < 0) { losses++; lost -= v[i]; } }
  return { p: wins / (wins + losses), win: won / wins, loss: lost / losses };
}
/** `f(p, win, loss)` per bar, from the chosen source; null when the typed record is incomplete. */
function fromRecord({ bars, inputs, symbol, chartTf }, f) {
  if (inputs.basis === RECORD) return inputs.averageWin > 0 && inputs.averageLoss > 0 ? constant(bars, f(inputs.winRate / 100, inputs.averageWin, inputs.averageLoss)) : null;
  return packed(returns(bars, { skip: gapSkip(bars, inputs, symbol, chartTf) }), inputs.length, (v, from, to) => {
    const { p, win, loss } = record(v, from, to);
    return win > 0 && loss > 0 ? f(p, win, loss) : NaN;
  });
}
const RECORD_NEEDS = "It needs the share of winning trades, the average win and the average loss, in any one unit.";

/** Kelly (1956), Bell System Tech. J. 35: f = p - (1 - p) / (win / loss). The share of capital to lose on a loss. */
export const kelly = (p, win, loss) => p - ((1 - p) * loss) / win;

export const kellyStudy = {
  id: "kelly", title: "Kelly Fraction", shortTitle: "Kelly", group: "Statistics", position: "pane", needs: ["bars"], titleInputs: ["basis"],
  description: "The share of capital at risk per trade that would have grown fastest, if past results repeat exactly. Zero or less means no edge. Uses bar returns as if long, or the trade record you enter. The note says which.",
  inputs: [
    basisInput(), inp.num("part", "Also show this part of it, %", 50, { min: 1, max: 100, step: 1 }), ...barInputs(200), ...recordInputs(),
    colors(["theme:line1", "theme:line2"], ["Full", "Part"]), inp.width(),
  ],
  minBars: barsUsed,
  compute(ctx) {
    const { inputs } = ctx, values = fromRecord(ctx, (p, win, loss) => 100 * kelly(p, win, loss));
    if (!values) return needsRecord(RECORD_NEEDS);
    const r = emptyResult();
    r.plots.push(line("kelly", `Kelly % (${tag(inputs)})`, values, pick(inputs.colors, 0), inputs.width));
    if (inputs.part < 100) r.plots.push(line("part", `${inputs.part}% of Kelly (${tag(inputs)})`, values.map((v) => (v * inputs.part) / 100), pick(inputs.colors, 1), inputs.width));
    r.levels.push({ value: 0 });
    r.status = said(inputs);
    return r;
  },
};

/**
 * Gambler's ruin for a fixed stake (Feller, An Introduction to Probability Theory, vol. 1, ch. XIV).
 * A loss costs 1 unit, a win pays b = win / loss, ruin is losing `units`. The chance of ever losing one
 * unit is the root x in (0, 1) of p x^(b + 1) - x + (1 - p) = 0, and ruin is x^units. Without an edge it is 1.
 * Exact when `units` is whole; otherwise a close estimate.
 */
export function riskOfRuin(p, b, units) {
  if (!(p * (b + 1) - 1 > 1e-12)) return 1;
  let x = 0;
  for (let k = 0; k < 100; k++) { // Newton from 0 climbs to the smaller root without overshooting
    const next = x + (p * x ** (b + 1) - x + 1 - p) / (1 - p * (b + 1) * x ** b);
    if (!(next - x > 1e-14)) break;
    x = next;
  }
  return Math.min(1, x) ** units;
}

export const riskOfRuinStudy = {
  id: "riskofruin", title: "Risk of Ruin", group: "Statistics", position: "pane", needs: ["bars"], titleInputs: ["basis"],
  description: "The chance of ever losing the chosen share of starting capital when every trade risks the same amount and past results repeat. Uses bar returns as if long, or the trade record you enter. The note says which.",
  inputs: [
    basisInput(), inp.num("risk", "Risk per trade, % of starting capital", 1, { min: 0.01, max: 100, step: 0.1 }),
    inp.num("ruin", "Ruin is a loss of, %", 20, { min: 0.1, max: 100, step: 1 }), ...barInputs(200), ...recordInputs(),
    inp.colors(["theme:warn"], "Line"), inp.width(),
  ],
  minBars: barsUsed,
  compute(ctx) {
    const { inputs } = ctx, values = fromRecord(ctx, (p, win, loss) => 100 * riskOfRuin(p, win / loss, inputs.ruin / inputs.risk));
    if (!values) return needsRecord(RECORD_NEEDS);
    const r = emptyResult();
    r.plots.push(line("ruin", `Risk of ruin % (${tag(inputs)})`, values, pick(inputs.colors, 0), inputs.width));
    r.levels.push({ value: 0, style: "dotted" }, { value: 100, style: "dotted" });
    r.status = said(inputs);
    return r;
  },
};

// ---- volume by hour

/**
 * Hours are counted from the session's open (09:15 on NSE, 18:00 New York on CME). For each bar: `soFar`,
 * the volume of its hour up to and including it, and `average`, the mean total of the same hour in up to
 * `n` earlier sessions. An hour that began before the first loaded bar is not used in any average.
 */
export function hourlyVolume(bars, symbol, n) {
  const soFar = nan(bars.length), average = nan(bars.length), hours = new Map();
  let cur = null;
  const close = () => { if (cur?.whole) { const list = hours.get(cur.slot) || []; list.push(cur.total); if (list.length > n) list.shift(); hours.set(cur.slot, list); } };
  const mean = (list) => (list?.length ? list.reduce((s, v) => s + v, 0) / list.length : NaN);
  for (let i = 0; i < bars.length; i++) {
    const day = tradingDay(bars[i].t, symbol), open = tradingDayStart(day, symbol), slot = Math.floor((bars[i].t - open) / HOUR);
    if (!cur || cur.day !== day || cur.slot !== slot) {
      close();
      cur = { day, slot, start: open + slot * HOUR, total: 0, whole: i > 0 || bars[i].t === open + slot * HOUR, average: mean(hours.get(slot)) };
    }
    cur.total += bars[i].v || 0;
    soFar[i] = cur.total; average[i] = cur.average;
  }
  const table = [...hours].map(([slot, list]) => ({ slot, average: mean(list), sessions: list.length }));
  return { soFar, average, table, current: cur };
}

export const volumeByHour = {
  id: "volumebyhour", title: "Volume by Hour", group: "Statistics", position: "pane", needs: ["bars"], titleInputs: ["sessions"], intervals: { max: 3600 },
  description: "Volume traded so far in the current hour, against the average for the same hour in earlier sessions. Hours count from the session's open. The table lists the busiest hours in exchange time.",
  inputs: [
    inp.num("sessions", "Sessions to average, at most", 20, { min: 1, max: 200, step: 1 }),
    inp.bool("showTable", "Busiest hours", true, "Display"), inp.num("rows", "Hours to list", 3, { min: 1, max: 24, step: 1, group: "Display" }),
    colors(["theme:line8/60", "theme:line1", "theme:line2"], ["Below average", "Above average", "Average"]), inp.width(),
  ],
  compute({ bars, inputs, symbol }) {
    if (!bars.length) return emptyResult();
    if (!bars.some((b) => b.v > 0)) return notDrawn("unavailable", "This symbol has no volume");
    const r = emptyResult(), c = inputs.colors, h = hourlyVolume(bars, symbol, inputs.sessions);
    r.plots.push({ id: "volume", title: "Hour so far", type: "histogram", color: pick(c, 0), values: h.soFar, colors: Array.from(h.soFar, (v, i) => pick(c, v > h.average[i] ? 1 : 0)) });
    r.plots.push(line("average", "Same hour, average", h.average, pick(c, 2), inputs.width, { type: "step" }));
    if (inputs.showTable && h.table.length) {
      const nse = isNseSymbol(symbol), total = h.table.reduce((s, x) => s + x.average, 0), open = tradingDayStart(h.current.day, symbol);
      const clock = (slot) => { const t = open + slot * HOUR; return new Date(t + (nse ? 19800000 : nyOffset(t))).toISOString().slice(11, 16); };
      const busiest = [...h.table].sort((a, b) => b.average - a.average || a.slot - b.slot).slice(0, inputs.rows);
      r.table = { position: "top_left", rows: [[`Hour (${nse ? "IST" : "New York"})`, "Average"], ...busiest.map((x) => [clock(x.slot), `${fmtSi(x.average, 1, 0)} (${Math.round((100 * x.average) / total)}%)`])] };
    }
    return r;
  },
};

export const statisticsIndicators = [
  correlationStudy, cointegrationSpread, hurstStudy, autocorrelationStudy, changePointStudy, rSquaredStudy,
  sharpeStudy, kellyStudy, riskOfRuinStudy, volumeByHour,
];
