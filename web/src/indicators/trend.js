// Trend and volatility: ATR, ADX, Parabolic SAR, Supertrend, Ichimoku Cloud.

import { atr as atrSeries, crossover, crossunder, ema, highest, lowest, nan, rma, sma, source, trueRange, wma } from "./lib/math.js";
import { alpha, CLEAR, pick } from "./lib/color.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { colorList } from "./tone.js";

export const atrInd = {
  id: "atr", title: "ATR", group: "Volatility", position: "pane", needs: ["bars"], titleInputs: ["period", "smoothing"],
  inputs: [
    colorList(["theme:line2", "ATR"]), inp.width(), inp.num("period", "Period", 14, { min: 1, step: 1 }),
    inp.select("smoothing", "Smoothing", "RMA", ["RMA", "SMA", "EMA", "WMA"]), inp.smooth(),
  ],
  compute({ bars, inputs }) {
    const tr = trueRange(bars);
    const f = { SMA: sma, EMA: ema, WMA: wma }[inputs.smoothing] || rma;
    const r = emptyResult();
    r.plots.push(line("atr", "ATR", f(tr, inputs.period), pick(inputs.colors, 0), inputs.width, { smooth: inputs.smooth }));
    return r;
  },
};

/**
 * Wilder ADX / +DI / -DI. Smoothed sums seed with the plain sum of the first p values
 * (S = S - S/p + x afterwards); ADX seeds with the mean of the first p DX values, then RMA.
 */
export function adxSeries(bars, p) {
  const n = bars.length;
  const adx = nan(n);
  const plus = nan(n);
  const minus = nan(n);
  let sTr = 0, sP = 0, sM = 0, seeded = 0, dxSum = 0, dxCount = 0, a = NaN;
  for (let i = 1; i < n; i++) {
    const b = bars[i];
    const q = bars[i - 1];
    const tr = Math.max(b.h - b.l, Math.abs(b.h - q.c), Math.abs(b.l - q.c));
    const upMove = b.h - q.h;
    const downMove = q.l - b.l;
    const pdm = upMove > downMove && upMove > 0 ? upMove : 0;
    const mdm = downMove > upMove && downMove > 0 ? downMove : 0;
    if (seeded < p) {
      sTr += tr; sP += pdm; sM += mdm; seeded++;
      if (seeded < p) continue;
    } else {
      sTr = sTr - sTr / p + tr;
      sP = sP - sP / p + pdm;
      sM = sM - sM / p + mdm;
    }
    const pdi = sTr === 0 ? 0 : (sP / sTr) * 100;
    const mdi = sTr === 0 ? 0 : (sM / sTr) * 100;
    const dx = pdi + mdi === 0 ? 0 : (Math.abs(pdi - mdi) / (pdi + mdi)) * 100;
    if (dxCount < p) {
      dxSum += dx; dxCount++;
      if (dxCount === p) a = dxSum / p;
    } else a = (a * (p - 1) + dx) / p;
    plus[i] = pdi;
    minus[i] = mdi;
    if (dxCount >= p) adx[i] = a;
  }
  return { adx, plus, minus };
}

export const adx = {
  id: "adx", title: "ADX", group: "Trend", position: "pane", needs: ["bars"], titleInputs: ["period"],
  inputs: [
    colorList(["theme:line2", "ADX"], ["theme:up", "+DI"], ["theme:down", "-DI"]), inp.width(), inp.num("period", "Period", 14, { min: 1, step: 1 }), inp.smooth(),
    inp.num("threshold", "Trend Threshold", 25, { group: "Levels" }), inp.bool("showCloud", "DI Cloud", true, "Levels"),
  ],
  compute({ bars, inputs }) {
    const c = inputs.colors;
    const { adx: a, plus, minus } = adxSeries(bars, inputs.period);
    const r = emptyResult();
    r.plots.push(line("adx", "ADX", a, pick(c, 0), inputs.width + 1, { smooth: inputs.smooth }));
    r.plots.push(line("plusDi", "+DI", plus, pick(c, 1), inputs.width, { smooth: inputs.smooth, priceLabel: false }));
    r.plots.push(line("minusDi", "-DI", minus, pick(c, 2), inputs.width, { smooth: inputs.smooth, priceLabel: false }));
    if (inputs.showCloud) {
      const pc = alpha(pick(c, 1), 12);
      const mc = alpha(pick(c, 2), 12);
      const colors = new Array(bars.length);
      for (let i = 0; i < bars.length; i++) colors[i] = plus[i] >= minus[i] ? pc : mc;
      r.fills.push({ from: "plusDi", to: "minusDi", color: pc, colors });
    }
    r.levels.push({ value: inputs.threshold, color: "theme:muted/70", dash: true });
    return r;
  },
};

/**
 * Parabolic SAR in TradingView's ta.sar order: step, test the unclamped SAR against this bar,
 * reverse to max(high, EP) / min(low, EP), then clamp to the prior two bars. Returns SAR values
 * (NaN on bar 0) and the trend per bar (1 = up).
 */
export function psarSeries(bars, start, inc, maxAf) {
  const n = bars.length;
  const out = nan(n);
  const trend = new Int8Array(n);
  let sar = NaN, ep = NaN, af = start, up = true;
  for (let i = 1; i < n; i++) {
    const { h, l, c } = bars[i];
    const p = bars[i - 1];
    let firstTrendBar = false;
    if (Number.isNaN(sar)) {
      up = c > p.c;
      sar = up ? p.l : p.h;
      ep = up ? h : l;
      af = start;
      firstTrendBar = true;
    }
    sar = sar + af * (ep - sar);
    if (up && sar > l) {
      firstTrendBar = true; up = false; sar = Math.max(h, ep); ep = l; af = start;
    } else if (!up && sar < h) {
      firstTrendBar = true; up = true; sar = Math.min(l, ep); ep = h; af = start;
    }
    if (!firstTrendBar) {
      if (up && h > ep) { ep = h; af = Math.min(af + inc, maxAf); }
      else if (!up && l < ep) { ep = l; af = Math.min(af + inc, maxAf); }
    }
    const e = i >= 2 ? bars[i - 2] : null;
    if (up) sar = e ? Math.min(sar, p.l, e.l) : Math.min(sar, p.l);
    else sar = e ? Math.max(sar, p.h, e.h) : Math.max(sar, p.h);
    out[i] = sar;
    trend[i] = up ? 1 : 0;
  }
  return { sar: out, trend };
}

export const psar = {
  id: "psar", title: "Parabolic SAR", group: "Trend", position: "overlay", needs: ["bars"], titleInputs: ["start", "increment", "maxValue"],
  inputs: [
    colorList(["theme:up", "Up trend"], ["theme:down", "Down trend"]), inp.width(2), inp.num("start", "Start", 0.02, { min: 0.001, step: 0.001 }),
    inp.num("increment", "Increment", 0.02, { min: 0.001, step: 0.001 }), inp.num("maxValue", "Max Increment", 0.2, { min: 0.01, step: 0.01 }),
  ],
  compute({ bars, inputs }) {
    const { sar, trend } = psarSeries(bars, inputs.start, inputs.increment, inputs.maxValue);
    const upC = pick(inputs.colors, 0);
    const dnC = pick(inputs.colors, 1);
    const colors = new Array(bars.length);
    const widths = new Float64Array(bars.length);
    for (let i = 0; i < bars.length; i++) {
      colors[i] = trend[i] ? upC : dnC;
      const flipped = i > 0 && trend[i] !== trend[i - 1] && !Number.isNaN(sar[i - 1]);
      widths[i] = flipped ? inputs.width + 2 : inputs.width;
    }
    const r = emptyResult();
    r.plots.push({ id: "psar", title: "PSAR", type: "dots", color: upC, width: inputs.width, values: sar, colors, widths });
    return r;
  },
};

/** Supertrend (TradingView ta.supertrend): returns the active line and direction (-1 = up trend). */
export function supertrendSeries(bars, atrPeriod, factor) {
  const n = bars.length;
  const a = atrSeries(bars, atrPeriod);
  const lineOut = nan(n);
  const dir = new Int8Array(n);
  let pu = NaN, pl = NaN, pline = NaN, d = 1;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(a[i])) continue;
    const mid = (bars[i].h + bars[i].l) / 2;
    let upper = mid + factor * a[i];
    let lower = mid - factor * a[i];
    if (Number.isNaN(pline)) d = 1;
    else {
      const pc = bars[i - 1].c;
      lower = lower > pl || pc < pl ? lower : pl;
      upper = upper < pu || pc > pu ? upper : pu;
      if (pline === pu) d = bars[i].c > upper ? -1 : 1;
      else d = bars[i].c < lower ? 1 : -1;
    }
    const v = d === -1 ? lower : upper;
    lineOut[i] = v;
    dir[i] = d;
    pu = upper; pl = lower; pline = v;
  }
  return { line: lineOut, dir };
}

export const supertrend = {
  id: "supertrend", title: "Supertrend", group: "Trend", position: "overlay", needs: ["bars"], titleInputs: ["atrPeriod", "factor"],
  inputs: [
    colorList(["theme:up", "Up trend"], ["theme:down", "Down trend"]), inp.width(), inp.num("atrPeriod", "ATR Period", 10, { min: 1, step: 1 }),
    inp.num("factor", "Factor", 3, { min: 0.01, step: 0.01 }), inp.num("fillOpacity", "Trend Fill Opacity", 10, { min: 0, max: 100, step: 1 }),
  ],
  compute({ bars, inputs }) {
    const n = bars.length;
    const { line: st, dir } = supertrendSeries(bars, inputs.atrPeriod, inputs.factor);
    const upC = pick(inputs.colors, 0);
    const dnC = pick(inputs.colors, 1);
    const up = nan(n);
    const dn = nan(n);
    const body = new Float64Array(n);
    const fillColors = new Array(n);
    const upFill = alpha(upC, inputs.fillOpacity);
    const dnFill = alpha(dnC, inputs.fillOpacity);
    for (let i = 0; i < n; i++) {
      if (dir[i] === -1) up[i] = st[i]; else dn[i] = st[i];
      body[i] = (bars[i].o + bars[i].c) / 2;
      fillColors[i] = dir[i] === -1 ? upFill : dnFill;
    }
    const r = emptyResult();
    r.plots.push(line("up", "Up Trend", up, upC, inputs.width));
    r.plots.push(line("down", "Down Trend", dn, dnC, inputs.width));
    r.plots.push(line("trend", "Trend", st, CLEAR, 0, { visible: false }));
    r.plots.push(line("body", "Body Middle", body, CLEAR, 0, { visible: false }));
    r.fills.push({ from: "body", to: "trend", color: upFill, colors: fillColors });
    return r;
  },
};

function midline(hi, lo, p) {
  const a = highest(hi, p);
  const b = lowest(lo, p);
  const out = new Float64Array(hi.length);
  for (let i = 0; i < hi.length; i++) out[i] = (a[i] + b[i]) / 2;
  return out;
}

export const ichimoku = {
  id: "ichimoku", title: "Ichimoku Cloud", group: "Trend", position: "overlay", needs: ["bars"],
  titleInputs: ["conversionPeriod", "basePeriod", "laggingSpanPeriod", "displacement"],
  inputs: [
    colorList(["theme:line1", "Tenkan"], ["theme:line2", "Kijun"], ["theme:up", "Rising cloud and signals"], ["theme:down", "Falling cloud and signals"], ["theme:line4", "Chikou"]), inp.width(), inp.smooth(),
    inp.num("conversionPeriod", "Conversion Period", 9, { min: 1, step: 1 }), inp.num("basePeriod", "Base Period", 26, { min: 1, step: 1 }),
    inp.num("laggingSpanPeriod", "Lagging Span Period", 52, { min: 1, step: 1 }), inp.num("displacement", "Displacement", 26, { min: 1, step: 1 }),
    inp.num("cloudOpacity", "Cloud Opacity", 16, { min: 0, max: 100, step: 1, group: "Cloud" }),
    inp.bool("projectCloud", "Projected Cloud", true, "Cloud"),
    inp.bool("showCrosses", "TK Crosses", true, "Signals"), inp.bool("showBreakouts", "Cloud Breakouts", false, "Signals"),
  ],
  compute({ bars, inputs }) {
    const n = bars.length;
    const c = inputs.colors;
    const hi = source(bars, "high");
    const lo = source(bars, "low");
    const close = source(bars, "close");
    const tenkan = midline(hi, lo, inputs.conversionPeriod);
    const kijun = midline(hi, lo, inputs.basePeriod);
    const leadB = midline(hi, lo, inputs.laggingSpanPeriod);
    const leadA = new Float64Array(n);
    for (let i = 0; i < n; i++) leadA[i] = (tenkan[i] + kijun[i]) / 2;
    // The current bar counts as the first of `displacement`: spans lead, Chikou lags by displacement - 1.
    const shift = Math.max(inputs.displacement - 1, 0);
    const spanA = nan(n), spanB = nan(n), chikou = nan(n);
    for (let i = 0; i < n; i++) {
      if (i - shift >= 0) { spanA[i] = leadA[i - shift]; spanB[i] = leadB[i - shift]; }
      if (i + shift < n) chikou[i] = close[i + shift];
    }
    const bull = pick(c, 2);
    const bear = pick(c, 3);
    const edgeBull = alpha(bull, 60);
    const edgeBear = alpha(bear, 60);
    const fillBull = alpha(bull, inputs.cloudOpacity);
    const fillBear = alpha(bear, inputs.cloudOpacity);
    const edgeColors = new Array(n);
    const fillColors = new Array(n);
    for (let i = 0; i < n; i++) {
      const isBull = spanA[i] >= spanB[i];
      edgeColors[i] = isBull ? edgeBull : edgeBear;
      fillColors[i] = isBull ? fillBull : fillBear;
    }
    // Projection: the next `shift` bars of cloud are already known (drawn past the last bar).
    let extA, extB, extEdge, extFill;
    if (inputs.projectCloud && shift > 0) {
      extA = nan(shift); extB = nan(shift); extEdge = new Array(shift); extFill = new Array(shift);
      for (let k = 1; k <= shift; k++) {
        const j = n - 1 - shift + k;
        if (j >= 0 && j < n) { extA[k - 1] = leadA[j]; extB[k - 1] = leadB[j]; }
        const isBull = extA[k - 1] >= extB[k - 1];
        extEdge[k - 1] = isBull ? edgeBull : edgeBear;
        extFill[k - 1] = isBull ? fillBull : fillBear;
      }
    }
    const sm = { smooth: inputs.smooth };
    const r = emptyResult();
    r.plots.push(line("tenkan", "Tenkan", tenkan, pick(c, 0), inputs.width, sm));
    r.plots.push(line("kijun", "Kijun", kijun, pick(c, 1), inputs.width + 1, sm));
    r.plots.push(line("spanA", "Span A", spanA, edgeBull, inputs.width, { ...sm, priceLabel: false, colors: edgeColors, ext: extA, extColors: extEdge }));
    r.plots.push(line("spanB", "Span B", spanB, edgeBull, inputs.width, { ...sm, priceLabel: false, colors: edgeColors, ext: extB, extColors: extEdge }));
    r.plots.push(line("chikou", "Chikou", chikou, alpha(pick(c, 4), 55), inputs.width, { ...sm, priceLabel: false }));
    r.fills.push({ from: "spanA", to: "spanB", color: fillBull, colors: fillColors, extColors: extFill });
    if (inputs.showCrosses) {
      for (let i = 1; i < n; i++) {
        const isUp = crossover(tenkan, kijun, i);
        const isDown = !isUp && crossunder(tenkan, kijun, i);
        if (!isUp && !isDown) continue;
        const level = (tenkan[i] + kijun[i]) / 2;
        const hasCloud = !Number.isNaN(spanA[i]) && !Number.isNaN(spanB[i]);
        const top = Math.max(spanA[i], spanB[i]);
        const bottom = Math.min(spanA[i], spanB[i]);
        // grade 0 strong, 1 neutral, 2 weak: above / inside / below the cloud (mirrored for bear crosses)
        let grade = 1;
        if (hasCloud) {
          if (isUp) grade = level > top ? 0 : level >= bottom ? 1 : 2;
          else grade = level < bottom ? 0 : level <= top ? 1 : 2;
        }
        const base = isUp ? bull : bear;
        const color = [base, alpha(base, 60), alpha(base, 35)][grade];
        r.shapes.push({ i, t: bars[i].t, price: level, kind: "circle", size: 5, color, text: "", tooltip: isUp ? "Tenkan crossed above Kijun" : "Tenkan crossed below Kijun" });
      }
    }
    if (inputs.showBreakouts) {
      for (let i = 1; i < n; i++) {
        if (Number.isNaN(spanA[i]) || Number.isNaN(spanB[i])) continue;
        const top = Math.max(spanA[i], spanB[i]);
        const bottom = Math.min(spanA[i], spanB[i]);
        if (close[i] > top && close[i - 1] <= Math.max(spanA[i - 1], spanB[i - 1])) {
          r.shapes.push({ i, t: bars[i].t, price: bars[i].l, kind: "triangle-up", position: "below", size: 6, color: bull, tooltip: "Close broke above the cloud" });
        } else if (close[i] < bottom && close[i - 1] >= Math.min(spanA[i - 1], spanB[i - 1])) {
          r.shapes.push({ i, t: bars[i].t, price: bars[i].h, kind: "triangle-down", position: "above", size: 6, color: bear, tooltip: "Close broke below the cloud" });
        }
      }
    }
    return r;
  },
};
