// Pane oscillators: RSI, Stochastic RSI, Stochastic, Williams %R, CCI, MFI, Momentum, Rate of Change,
// Awesome Oscillator, Aroon, MACD.

import { ema, highest, highestBars, lowest, lowestBars, nan, rma, sma, source, sub } from "./lib/math.js";
import { alpha, pick } from "./lib/color.js";
import { emptyResult, extremeColors, inp, levelBlock, levelInputs, line, smoothingBlock, smoothingInputs } from "./lib/common.js";
import { colorList } from "./tone.js";
import { needing, volumeMissing } from "./availability.js";

/** Wilder RSI of a series (SMA-seeded RMA of gains and losses); a window with no loss reads 100. */
export function rsiSeries(src, p) {
  const n = src.length;
  const gain = nan(n);
  const loss = nan(n);
  for (let i = 1; i < n; i++) {
    const d = src[i] - src[i - 1];
    gain[i] = d > 0 ? d : 0;
    loss[i] = d < 0 ? -d : 0;
    if (Number.isNaN(d)) { gain[i] = NaN; loss[i] = NaN; }
  }
  const g = rma(gain, p);
  const l = rma(loss, p);
  const out = nan(n);
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(g[i]) || Number.isNaN(l[i])) continue;
    out[i] = l[i] === 0 ? 100 : 100 - 100 / (1 + g[i] / l[i]);
  }
  return out;
}

/**
 * Regular RSI divergences between neighbouring RSI turning points: a lower low in price with a higher low in RSI
 * (dir 1), or a higher high in price with a lower high in RSI (dir -1). A turning point is only known `side` bars
 * later, so each one is reported at that bar, `at`. The newest bar may still be forming and never confirms one.
 */
export function rsiDivergences(bars, values, side, maxGap) {
  const out = [], prior = { 1: -1, [-1]: -1 };
  const turns = (j, dir) => {
    for (let k = 1; k <= side; k++) if (!((values[j - k] - values[j]) * dir > 0 && (values[j + k] - values[j]) * dir >= 0)) return false;
    return true;
  };
  for (let j = side; j + side < bars.length - 1; j++) for (const dir of [1, -1]) {
    if (!turns(j, dir)) continue;
    const from = prior[dir];
    prior[dir] = j;
    if (from < 0 || j - from > maxGap) continue;
    const moved = dir > 0 ? bars[from].l - bars[j].l : bars[j].h - bars[from].h;
    if (moved > 0 && (values[j] - values[from]) * dir > 0) out.push({ dir, from, to: j, at: j + side });
  }
  return out;
}

/** Dashed lines between the two turning points, and a mark on the bar that confirmed them. */
function divergenceBlock(r, inputs, bars, values, up, down) {
  const marks = rsiDivergences(bars, values, inputs.divergenceSide, inputs.divergenceGap);
  for (const [dir, id, title, color] of [[1, "bullDivergence", "Bullish divergence", up], [-1, "bearDivergence", "Bearish divergence", down]]) {
    const leg = nan(bars.length);
    for (const d of marks) {
      if (d.dir !== dir) continue;
      const a = values[d.from], z = values[d.to];
      for (let i = d.from; i <= d.to; i++) leg[i] = a + ((z - a) * (i - d.from)) / (d.to - d.from);
      const side = dir > 0 ? "l" : "h";
      r.shapes.push({
        kind: dir > 0 ? "triangle-up" : "triangle-down", i: d.at, t: bars[d.at].t, price: values[d.at], position: dir > 0 ? "below" : "above", size: 7, color,
        tooltip: `${title}: price ${bars[d.from][side]} to ${bars[d.to][side]}, RSI ${a.toFixed(1)} to ${z.toFixed(1)}, confirmed ${inputs.divergenceSide} candles later`,
      });
    }
    r.plots.push(line(id, title, leg, color, inputs.width, { dash: true, priceLabel: false }));
  }
}

/** Shared tail of the level-based oscillators: main line, levels, zone, optional smoothing. */
function oscillator({ id, title, values, bars, inputs, base, bull, bear, middle, maColor, prefix, width }) {
  const r = emptyResult();
  r.plots.push(line(id, title, values, base, width, {
    smooth: inputs.smooth,
    colors: extremeColors(values, base, bull, bear, inputs.overbought, inputs.oversold, inputs.colorExtremes),
  }));
  levelBlock(r, inputs, middle, base);
  if (maColor) smoothingBlock(r, inputs, values, bars, prefix, maColor);
  return r;
}

export const rsi = {
  id: "rsi", title: "RSI", group: "Momentum", position: "pane", needs: ["bars"], titleInputs: ["period", "source"],
  inputs: [
    colorList(["theme:line4", "RSI and zone"], ["theme:line2", "Average"], ["theme:up", "Above overbought"], ["theme:down", "Below oversold"]), inp.width(), inp.num("period", "Period", 14, { min: 1, step: 1 }),
    inp.smooth(true), inp.source(), ...levelInputs(70, 30), ...smoothingInputs(),
    inp.bool("showDivergence", "Show divergences", false, "Divergence"),
    inp.num("divergenceSide", "Candles on each side of a turn", 5, { min: 1, max: 50, step: 1, group: "Divergence" }),
    inp.num("divergenceGap", "Most candles between turns", 60, { min: 2, max: 500, step: 1, group: "Divergence" }),
  ],
  compute({ bars, inputs }) {
    const c = inputs.colors;
    const v = rsiSeries(source(bars, inputs.source), inputs.period);
    const r = oscillator({ id: "rsi", title: "RSI", values: v, bars, inputs, base: pick(c, 0), bull: pick(c, 2), bear: pick(c, 3), middle: 50, maColor: pick(c, 1), prefix: "RSI", width: inputs.width });
    if (inputs.showDivergence) divergenceBlock(r, inputs, bars, v, pick(c, 2), pick(c, 3));
    return r;
  },
};

export const stochRsi = {
  id: "stochrsi", title: "Stochastic RSI", group: "Momentum", position: "pane", needs: ["bars"], titleInputs: ["kSmoothing", "dSmoothing", "rsiLength", "stochLength"],
  inputs: [
    colorList(["theme:line1", "K and zone"], ["theme:line2", "D"], ["theme:up", "Above overbought"], ["theme:down", "Below oversold"]), inp.width(), inp.num("kSmoothing", "K", 3, { min: 1, step: 1 }), inp.num("dSmoothing", "D", 3, { min: 1, step: 1 }),
    inp.num("rsiLength", "RSI Length", 14, { min: 1, step: 1 }), inp.num("stochLength", "Stochastic Length", 14, { min: 1, step: 1 }),
    inp.smooth(), inp.source(), ...levelInputs(80, 20),
  ],
  compute({ bars, inputs }) {
    const c = inputs.colors;
    const r = rsiSeries(source(bars, inputs.source), inputs.rsiLength);
    const hh = highest(r, inputs.stochLength);
    const ll = lowest(r, inputs.stochLength);
    const st = nan(bars.length);
    for (let i = 0; i < st.length; i++) if (hh[i] !== ll[i]) st[i] = (100 * (r[i] - ll[i])) / (hh[i] - ll[i]);
    const k = sma(st, inputs.kSmoothing);
    const d = sma(k, inputs.dSmoothing);
    const res = oscillator({ id: "k", title: "K", values: k, bars, inputs, base: pick(c, 0), bull: pick(c, 2), bear: pick(c, 3), middle: 50, width: inputs.width });
    res.plots.push(line("d", "D", d, pick(c, 1), inputs.width, { smooth: inputs.smooth }));
    return res;
  },
};

export const stoch = {
  id: "stoch", title: "Stochastic Oscillator", group: "Momentum", position: "pane", needs: ["bars"], titleInputs: ["kPeriod", "kSmoothing", "dPeriod"],
  inputs: [
    colorList(["theme:line1", "K and zone"], ["theme:line2", "D"], ["theme:up", "Above overbought"], ["theme:down", "Below oversold"], ["theme:line4", "Average"]), inp.width(),
    inp.num("kPeriod", "K Period", 14, { min: 1, step: 1 }), inp.num("kSmoothing", "K Smoothing", 1, { min: 1, step: 1 }),
    inp.num("dPeriod", "D Period", 3, { min: 1, step: 1 }), inp.smooth(), inp.source(), ...levelInputs(80, 20), ...smoothingInputs(),
  ],
  compute({ bars, inputs }) {
    const c = inputs.colors;
    const src = source(bars, inputs.source);
    const hh = highest(source(bars, "high"), inputs.kPeriod);
    const ll = lowest(source(bars, "low"), inputs.kPeriod);
    const raw = nan(bars.length);
    for (let i = 0; i < raw.length; i++) {
      if (Number.isNaN(hh[i])) continue;
      raw[i] = hh[i] - ll[i] !== 0 ? ((src[i] - ll[i]) / (hh[i] - ll[i])) * 100 : 50;
    }
    const k = sma(raw, inputs.kSmoothing);
    const d = sma(k, inputs.dPeriod);
    const res = oscillator({ id: "k", title: "K Value", values: k, bars, inputs, base: pick(c, 0), bull: pick(c, 2), bear: pick(c, 3), middle: 50, width: inputs.width });
    res.plots.splice(1, 0, line("d", "D Value", d, pick(c, 1), inputs.width, { smooth: inputs.smooth }));
    smoothingBlock(res, inputs, k, bars, "STOCH", pick(c, 4));
    return res;
  },
};

export const williamsR = {
  id: "williamsr", title: "Williams %R", group: "Momentum", position: "pane", needs: ["bars"], titleInputs: ["length"],
  inputs: [
    colorList(["theme:line4", "%R and zone"], ["theme:up", "Above overbought"], ["theme:down", "Below oversold"]), inp.width(), inp.num("length", "Length", 14, { min: 1, step: 1 }),
    inp.smooth(), inp.source(), ...levelInputs(-20, -80),
  ],
  compute({ bars, inputs }) {
    const c = inputs.colors;
    const src = source(bars, inputs.source);
    const hh = highest(source(bars, "high"), inputs.length);
    const ll = lowest(source(bars, "low"), inputs.length);
    const v = nan(bars.length);
    for (let i = 0; i < v.length; i++) {
      if (Number.isNaN(hh[i])) continue;
      v[i] = hh[i] === ll[i] ? 0 : (-100 * (hh[i] - src[i])) / (hh[i] - ll[i]);
    }
    return oscillator({ id: "wr", title: "%R", values: v, bars, inputs, base: pick(c, 0), bull: pick(c, 1), bear: pick(c, 2), middle: -50, width: inputs.width });
  },
};

function typicalPrice(bars, src) {
  const tp = new Float64Array(bars.length);
  for (let i = 0; i < bars.length; i++) tp[i] = (bars[i].h + bars[i].l + src[i]) / 3;
  return tp;
}

export const cci = {
  id: "cci", title: "CCI", group: "Momentum", position: "pane", needs: ["bars"], titleInputs: ["period"],
  inputs: [
    colorList(["theme:line1", "CCI and zone"], ["theme:line2", "Average"], ["theme:up", "Above overbought"], ["theme:down", "Below oversold"]), inp.width(1, "Line Width", "lineWidth"), inp.smooth(), inp.num("period", "Period", 20, { min: 1, step: 1 }),
    inp.num("constant", "Constant", 0.015, { min: 0.0001, step: 0.001 }), inp.source(), ...levelInputs(100, -100), ...smoothingInputs(),
  ],
  compute({ bars, inputs }) {
    const c = inputs.colors;
    const p = inputs.period;
    const tp = typicalPrice(bars, source(bars, inputs.source));
    const mean = sma(tp, p);
    const v = nan(bars.length);
    for (let i = p - 1; i < tp.length; i++) {
      if (Number.isNaN(mean[i])) continue;
      let dev = 0;
      for (let k = i - p + 1; k <= i; k++) dev += Math.abs(tp[k] - mean[i]);
      dev /= p;
      v[i] = dev !== 0 ? (tp[i] - mean[i]) / (inputs.constant * dev) : 0;
    }
    return oscillator({ id: "cci", title: "CCI", values: v, bars, inputs, base: pick(c, 0), bull: pick(c, 2), bear: pick(c, 3), middle: 0, maColor: pick(c, 1), prefix: "CCI", width: inputs.lineWidth });
  },
};

export const mfi = {
  id: "mfi", title: "MFI", group: "Volume", position: "pane", needs: ["bars"], titleInputs: ["period"],
  inputs: [
    colorList(["theme:line4", "MFI and zone"], ["theme:line2", "Average"], ["theme:up", "Above overbought"], ["theme:down", "Below oversold"]), inp.width(1, "Line Width"), inp.num("period", "Period", 14, { min: 1, step: 1 }),
    inp.smooth(), inp.source(), ...levelInputs(80, 20), ...smoothingInputs(),
  ],
  compute: needing(volumeMissing, ({ bars, inputs }) => {
    const c = inputs.colors;
    const p = inputs.period;
    const tp = typicalPrice(bars, source(bars, inputs.source));
    const n = bars.length;
    const pos = new Float64Array(n);
    const neg = new Float64Array(n);
    for (let i = 1; i < n; i++) {
      const flow = tp[i] * bars[i].v;
      if (tp[i] > tp[i - 1]) pos[i] = flow;
      else if (tp[i] < tp[i - 1]) neg[i] = flow;
    }
    const v = nan(n);
    let sp = 0;
    let sn = 0;
    for (let i = 1; i < n; i++) {
      sp += pos[i]; sn += neg[i];
      if (i > p) { sp -= pos[i - p]; sn -= neg[i - p]; }
      if (i >= p) v[i] = sn === 0 ? 100 : 100 - 100 / (1 + sp / sn);
    }
    return oscillator({ id: "mfi", title: "MFI", values: v, bars, inputs, base: pick(c, 0), bull: pick(c, 2), bear: pick(c, 3), middle: 50, maColor: pick(c, 1), prefix: "MFI", width: inputs.width });
  }),
};

export const momentum = {
  id: "momentum", title: "Momentum", group: "Momentum", position: "pane", needs: ["bars"], titleInputs: ["length"],
  inputs: [colorList(["theme:line1", "Momentum"]), inp.width(), inp.num("length", "Length", 10, { min: 1, step: 1 }), inp.smooth(), inp.source()],
  compute({ bars, inputs }) {
    const src = source(bars, inputs.source);
    const v = nan(src.length);
    for (let i = inputs.length; i < src.length; i++) v[i] = src[i] - src[i - inputs.length];
    const r = emptyResult();
    r.plots.push(line("mom", "MOM", v, pick(inputs.colors, 0), inputs.width, { smooth: inputs.smooth }));
    return r;
  },
};

export const roc = {
  id: "roc", title: "Rate of Change", group: "Momentum", position: "pane", needs: ["bars"], titleInputs: ["length"],
  inputs: [colorList(["theme:line1", "Rate of change"]), inp.width(), inp.num("length", "Length", 9, { min: 1, step: 1 }), inp.smooth(), inp.source()],
  compute({ bars, inputs }) {
    const src = source(bars, inputs.source);
    const v = nan(src.length);
    for (let i = inputs.length; i < src.length; i++) {
      const base = src[i - inputs.length];
      if (base !== 0) v[i] = ((src[i] - base) / base) * 100;
    }
    const r = emptyResult();
    r.plots.push(line("roc", "ROC", v, pick(inputs.colors, 0), inputs.width, { smooth: inputs.smooth }));
    r.levels.push({ value: 0, color: "theme:muted/70", dash: true });
    return r;
  },
};

export const awesome = {
  id: "ao", title: "Awesome Oscillator", group: "Momentum", position: "pane", needs: ["bars"], titleInputs: ["fastLength", "slowLength"],
  inputs: [colorList(["theme:up", "Rising"], ["theme:down", "Falling"]), inp.width(), inp.num("fastLength", "Fast Length", 5, { min: 1, step: 1 }), inp.num("slowLength", "Slow Length", 34, { min: 1, step: 1 })],
  compute({ bars, inputs }) {
    const mid = source(bars, "hl2");
    const v = sub(sma(mid, inputs.fastLength), sma(mid, inputs.slowLength));
    const rising = pick(inputs.colors, 0);
    const falling = pick(inputs.colors, 1);
    const colors = new Array(v.length);
    for (let i = 0; i < v.length; i++) colors[i] = i > 0 && v[i] <= v[i - 1] ? falling : rising;
    const r = emptyResult();
    r.plots.push({ id: "ao", title: "AO", type: "histogram", color: rising, width: inputs.width, values: v, colors });
    return r;
  },
};

export const aroon = {
  id: "aroon", title: "Aroon", group: "Trend", position: "pane", needs: ["bars"], titleInputs: ["length"],
  inputs: [colorList(["theme:up", "Aroon up"], ["theme:down", "Aroon down"]), inp.width(), inp.num("length", "Length", 14, { min: 1, step: 1 }), inp.smooth()],
  compute({ bars, inputs }) {
    const len = inputs.length;
    const hb = highestBars(source(bars, "high"), len + 1);
    const lb = lowestBars(source(bars, "low"), len + 1);
    const up = new Float64Array(bars.length);
    const dn = new Float64Array(bars.length);
    for (let i = 0; i < bars.length; i++) {
      up[i] = (100 * (hb[i] + len)) / len;
      dn[i] = (100 * (lb[i] + len)) / len;
    }
    const r = emptyResult();
    r.plots.push(line("up", "Aroon Up", up, pick(inputs.colors, 0), inputs.width, { smooth: inputs.smooth }));
    r.plots.push(line("down", "Aroon Down", dn, pick(inputs.colors, 1), inputs.width, { smooth: inputs.smooth }));
    return r;
  },
};

/** MACD line, signal (EMA of the MACD line) and histogram. */
export function macdSeries(src, fast, slow, signal) {
  const m = sub(ema(src, fast), ema(src, slow));
  const s = ema(m, signal);
  return { macd: m, signal: s, hist: sub(m, s) };
}

export const macd = {
  id: "macd", title: "MACD", group: "Momentum", position: "pane", needs: ["bars"], titleInputs: ["fastPeriod", "slowPeriod", "signalPeriod"],
  inputs: [
    colorList(["theme:up", "Histogram above zero"], ["theme:down", "Histogram below zero"], ["theme:line1", "MACD"], ["theme:line2", "Signal"]), inp.width(), inp.num("fastPeriod", "Fast Period", 12, { min: 1, step: 1 }),
    inp.num("slowPeriod", "Slow Period", 26, { min: 1, step: 1 }), inp.num("signalPeriod", "Signal Period", 9, { min: 1, step: 1 }), inp.smooth(), inp.source(),
  ],
  compute({ bars, inputs }) {
    const c = inputs.colors;
    const { macd: m, signal: s, hist: h } = macdSeries(source(bars, inputs.source), inputs.fastPeriod, inputs.slowPeriod, inputs.signalPeriod);
    const up = pick(c, 0);
    const down = pick(c, 1);
    const tones = [up, alpha(up, 45), alpha(down, 45), down];
    const colors = new Array(h.length);
    for (let i = 0; i < h.length; i++) {
      const prev = i > 0 ? h[i - 1] : NaN;
      colors[i] = h[i] >= 0 ? (h[i] >= prev ? tones[0] : tones[1]) : h[i] <= prev ? tones[3] : tones[2];
    }
    const r = emptyResult();
    r.plots.push({ id: "histogram", title: "Histogram", type: "histogram", color: up, width: inputs.width, values: h, colors });
    r.plots.push(line("macd", "MACD", m, pick(c, 2), inputs.width, { smooth: inputs.smooth }));
    r.plots.push(line("signal", "Signal", s, pick(c, 3), inputs.width, { smooth: inputs.smooth }));
    return r;
  },
};
