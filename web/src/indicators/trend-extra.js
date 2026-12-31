// Trend and momentum studies: Alligator, Gator, chandelier exit, MA cross, trend alignment, timeframe
// matrix, volume zone oscillator and sinewave.
//
// Lines follow the forming candle like any average does. Marks (crosses, flips) are made from closed candles
// only, so a mark that has appeared never moves or goes away while new candles arrive.
import { barTime, nextBarTime } from "../util.js";
import { emptyResult, inp, line } from "./lib/common.js";
import { barStep } from "./lib/coverage.js";
import { atr, ema, highest, lowest, movingAverage, nan, rma, shiftBack, source, sub } from "./lib/math.js";

const AVERAGES = ["SMA", "EMA", "WMA", "HMA", "RMA", "VWMA"];
const colorInput = (colors, labels) => ({ ...inp.colors(colors), labels });

/** How many of `bars` have closed. Without a clock (`asOf`) the newest candle counts as still forming. */
export function closedCount(bars, step, asOf) {
  const n = bars.length;
  return n && !(asOf >= bars[n - 1].t + step) ? n - 1 : n;
}

/** Bars where a - b changes sign, up to `end`: [{ i, up }]. Touching without crossing is not a cross. */
export function crosses(a, b, end = a.length) {
  const out = [];
  let side = 0;
  for (let i = 0; i < end; i++) {
    const d = Math.sign(a[i] - b[i]);
    if (!d) continue; // equal, or no value yet
    if (side && d !== side) out.push({ i, up: d > 0 });
    side = d;
  }
  return out;
}

const marksInput = () => inp.num("maxMarks", "Most marks shown", 100, { min: 1, max: 300, step: 1, group: "Display" });
const arrow = (bars, i, up, color, tooltip) => ({
  kind: up ? "triangle-up" : "triangle-down", i, t: bars[i].t, price: up ? bars[i].l : bars[i].h,
  position: up ? "below" : "above", size: 8, color, tooltip,
});

// ------------------------------------------------------------------ Alligator and Gator

const alligatorInputs = [
  inp.num("jawLength", "Jaw length", 13, { min: 1, max: 500, step: 1, group: "Lengths" }),
  inp.num("jawShift", "Jaw shift", 8, { min: 0, max: 100, step: 1, group: "Lengths" }),
  inp.num("teethLength", "Teeth length", 8, { min: 1, max: 500, step: 1, group: "Lengths" }),
  inp.num("teethShift", "Teeth shift", 5, { min: 0, max: 100, step: 1, group: "Lengths" }),
  inp.num("lipsLength", "Lips length", 5, { min: 1, max: 500, step: 1, group: "Lengths" }),
  inp.num("lipsShift", "Lips shift", 3, { min: 0, max: 100, step: 1, group: "Lengths" }),
];
const alligatorBars = (i) => Math.max(i.jawLength + i.jawShift, i.teethLength + i.teethShift, i.lipsLength + i.lipsShift);

/** Smoothed averages of the middle price, each moved forward by its shift; `ext` is the part past the last bar. */
export function alligatorSeries(bars, inputs) {
  const mid = source(bars, "hl2");
  const one = (length, shift) => {
    const raw = rma(mid, length);
    return { values: shiftBack(raw, shift), ext: Array.from({ length: shift }, (_, k) => raw[bars.length - shift + k] ?? NaN) };
  };
  return {
    jaw: one(inputs.jawLength, inputs.jawShift),
    teeth: one(inputs.teethLength, inputs.teethShift),
    lips: one(inputs.lipsLength, inputs.lipsShift),
  };
}

export const alligator = {
  id: "alligator", title: "Alligator", group: "Trend", position: "overlay", needs: ["bars"],
  titleInputs: ["jawLength", "teethLength", "lipsLength"], minBars: alligatorBars,
  description: "Three smoothed averages of the middle price, moved forward. Lines apart and in order show a trend; lines tangled together show none.",
  inputs: [colorInput(["theme:line1", "theme:line6", "theme:line3"], ["Jaw", "Teeth", "Lips"]), inp.width(), ...alligatorInputs],
  compute({ bars, inputs }) {
    const r = emptyResult();
    const s = alligatorSeries(bars, inputs);
    ["jaw", "teeth", "lips"].forEach((id, k) => {
      r.plots.push(line(id, ["Jaw", "Teeth", "Lips"][k], s[id].values, inputs.colors[k] ?? inputs.colors[0], inputs.width, { ext: s[id].ext }));
    });
    return r;
  },
};

export const gator = {
  id: "gator", title: "Gator Oscillator", group: "Trend", position: "pane", needs: ["bars"],
  titleInputs: ["jawLength", "teethLength", "lipsLength"], minBars: alligatorBars,
  description: "How far apart the Alligator lines are: jaw to teeth above zero, teeth to lips below. A bar takes the first colour when the gap grew and the second when it shrank.",
  inputs: [colorInput(["theme:up", "theme:down"], ["Growing", "Shrinking"]), ...alligatorInputs],
  compute({ bars, inputs }) {
    const r = emptyResult();
    const { jaw, teeth, lips } = alligatorSeries(bars, inputs);
    const [grow, shrink = grow] = inputs.colors;
    for (const [id, title, a, b, sign] of [["upper", "Jaw to teeth", jaw, teeth, 1], ["lower", "Teeth to lips", teeth, lips, -1]]) {
      const values = sub(a.values, b.values), colors = new Array(bars.length);
      let last = grow;
      for (let i = 0; i < values.length; i++) {
        values[i] = sign * Math.abs(values[i]);
        const change = Math.abs(values[i]) - Math.abs(values[i - 1]);
        if (change) last = change > 0 ? grow : shrink; // an unchanged gap keeps its colour
        colors[i] = last;
      }
      r.plots.push({ id, title, type: "histogram", color: grow, width: 1, values, colors });
    }
    r.levels.push({ value: 0, color: "theme:zero", dash: false });
    return r;
  },
};

// ------------------------------------------------------------------ Chandelier exit

/**
 * Trailing stops: highest high - k x ATR while long, lowest low + k x ATR while short. A stop only moves in
 * the trade's favour until a close beyond it turns the direction.
 */
export function chandelierSeries(bars, { length, mult, useClose }) {
  const n = bars.length, range = atr(bars, length);
  const top = highest(source(bars, useClose ? "close" : "high"), length);
  const bottom = lowest(source(bars, useClose ? "close" : "low"), length);
  const long = nan(n), short = nan(n), dir = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    let up = top[i] - mult * range[i], down = bottom[i] + mult * range[i];
    if (Number.isNaN(up)) continue;
    const c = bars[i].c, before = bars[i - 1]?.c, wasUp = long[i - 1], wasDown = short[i - 1];
    if (before > wasUp) up = Math.max(up, wasUp);
    if (before < wasDown) down = Math.min(down, wasDown);
    long[i] = up; short[i] = down;
    dir[i] = c > wasDown ? 1 : c < wasUp ? -1 : dir[i - 1] || 1;
  }
  return { long, short, dir };
}

export const chandelier = {
  id: "chandelier", title: "Chandelier Exit", group: "Trend", position: "overlay", needs: ["bars"], titleInputs: ["length", "mult"],
  description: "A trailing stop hung a number of average ranges from the highest high, or the lowest low when short. An arrow marks the closed candle that turned it.",
  inputs: [
    colorInput(["theme:up", "theme:down"], ["Long stop", "Short stop"]), inp.width(),
    inp.num("length", "Length", 22, { min: 1, max: 500, step: 1 }),
    inp.num("mult", "Average ranges away", 3, { min: 0.1, max: 20, step: 0.1 }),
    inp.bool("useClose", "Use closes, not highs and lows", true),
    inp.bool("showMarks", "Mark turns", true, "Display"), marksInput(),
  ],
  compute({ bars, inputs, chartTf, asOf }) {
    const r = emptyResult(), n = bars.length;
    const { long, short, dir } = chandelierSeries(bars, inputs);
    const [up, down = up] = inputs.colors;
    const closed = closedCount(bars, barStep(bars, chartTf), asOf), turns = [];
    const a = nan(n), b = nan(n);
    for (let i = 0; i < n; i++) {
      if (dir[i] > 0) a[i] = long[i]; else if (dir[i] < 0) b[i] = short[i];
      if (i && i < closed && dir[i - 1] && dir[i] !== dir[i - 1]) turns.push(i);
    }
    // A side that never applied in the loaded candles has nothing to draw.
    if (dir.includes(1)) r.plots.push(line("long", "Long stop", a, up, inputs.width));
    if (dir.includes(-1)) r.plots.push(line("short", "Short stop", b, down, inputs.width));
    if (inputs.showMarks) for (const i of turns.slice(-inputs.maxMarks)) {
      r.shapes.push(arrow(bars, i, dir[i] > 0, dir[i] > 0 ? up : down, `Turned ${dir[i] > 0 ? "long" : "short"} on this close`));
    }
    return r;
  },
};

// ------------------------------------------------------------------ MA cross

export const maCross = {
  id: "macross", title: "MA Cross", group: "Moving Averages", position: "overlay", needs: ["bars"],
  titleInputs: ["fastType", "fastLength", "slowType", "slowLength"],
  description: "Two moving averages, with an arrow on each closed candle where the fast one crossed the slow one.",
  inputs: [
    colorInput(["theme:line2", "theme:line1", "theme:up", "theme:down"], ["Fast", "Slow", "Cross up", "Cross down"]), inp.width(),
    inp.select("fastType", "Fast type", "EMA", AVERAGES), inp.num("fastLength", "Fast length", 9, { min: 1, max: 1000, step: 1 }),
    inp.select("slowType", "Slow type", "EMA", AVERAGES), inp.num("slowLength", "Slow length", 21, { min: 1, max: 1000, step: 1 }),
    inp.source(), inp.bool("showMarks", "Mark crosses", true, "Display"), marksInput(),
  ],
  compute({ bars, inputs, chartTf, asOf }) {
    const r = emptyResult(), src = source(bars, inputs.source), vol = source(bars, "volume");
    const fast = movingAverage(inputs.fastType, src, inputs.fastLength, vol);
    const slow = movingAverage(inputs.slowType, src, inputs.slowLength, vol);
    const [fastColor, slowColor = fastColor, up = fastColor, down = slowColor] = inputs.colors;
    r.plots.push(line("fast", `${inputs.fastType} ${inputs.fastLength}`, fast, fastColor, inputs.width));
    r.plots.push(line("slow", `${inputs.slowType} ${inputs.slowLength}`, slow, slowColor, inputs.width));
    if (inputs.showMarks) for (const x of crosses(fast, slow, closedCount(bars, barStep(bars, chartTf), asOf)).slice(-inputs.maxMarks)) {
      r.shapes.push(arrow(bars, x.i, x.up, x.up ? up : down, `Fast average crossed ${x.up ? "above" : "below"} the slow one`));
    }
    return r;
  },
};

// ------------------------------------------------------------------ Trend alignment

/** -100..100: the share of steps in the ladder price > fast > middle > slow > base that point up, less those that point down. */
export function alignmentSeries(bars, type, lengths) {
  const src = source(bars, "close"), vol = source(bars, "volume");
  const ladder = [src, ...lengths.map(p => movingAverage(type, src, p, vol))];
  const out = nan(bars.length), steps = ladder.length - 1;
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let k = 0; k < steps; k++) s += Math.sign(ladder[k][i] - ladder[k + 1][i]);
    out[i] = (100 * s) / steps;
  }
  return out;
}

export const trendAlignment = {
  id: "trendalignment", title: "Trend Alignment", group: "Trend", position: "pane", needs: ["bars"],
  titleInputs: ["type", "length1", "length2", "length3", "length4"],
  description: "Whether price and four averages are stacked in order. 100: price above the first average, and each average above the next. -100: the reverse. Values between mean a partly ordered stack.",
  inputs: [
    colorInput(["theme:up", "theme:down", "theme:muted/50"], ["Fully up", "Fully down", "Mixed"]),
    inp.select("type", "Average type", "EMA", AVERAGES),
    ...[10, 20, 50, 100].map((p, k) => inp.num(`length${k + 1}`, `Length ${k + 1}`, p, { min: 1, max: 1000, step: 1, group: "Lengths" })),
  ],
  compute({ bars, inputs }) {
    const r = emptyResult();
    // Shortest first, whatever order they were typed in.
    const lengths = [inputs.length1, inputs.length2, inputs.length3, inputs.length4].sort((a, b) => a - b);
    const values = alignmentSeries(bars, inputs.type, lengths);
    const [up, down = up, mixed = up] = inputs.colors;
    const colors = Array.from(values, v => (v === 100 ? up : v === -100 ? down : mixed));
    r.plots.push({ id: "alignment", title: "Alignment", type: "histogram", color: mixed, width: 1, values, colors });
    // Room above the bars for the pane's title.
    r.plots.push({ ...line("headroom", "", nan(bars.length).fill(150), up), visible: false });
    r.levels.push({ value: 100, color: "theme:muted/40" }, { value: 0, color: "theme:zero", dash: false }, { value: -100, color: "theme:muted/40" });
    return r;
  },
};

// ------------------------------------------------------------------ Timeframe matrix

const FRAMES = { "1m": 60, "3m": 180, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "2h": 7200, "4h": 14400, "1D": 86400 };

/**
 * The chart's bars grouped into `tf`-second candles. `index[i]` is the newest candle that had closed by the
 * end of bar i, or -1. The first candle is left out when its start is not loaded.
 */
export function higherBars(bars, tf, { symbol = "", step = barStep(bars), asOf } = {}) {
  const list = [], index = new Int32Array(bars.length).fill(-1), closed = closedCount(bars, step, asOf);
  if (!bars.length) return { list, index };
  const first = barTime(bars[0].t, tf, symbol), partial = first !== bars[0].t;
  let end = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i], t = barTime(b.t, tf, symbol);
    if (partial && t === first) continue;
    const cur = list.at(-1);
    if (cur?.t !== t) { list.push({ t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }); end = nextBarTime(t, tf, symbol); }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += b.v; }
    index[i] = list.length - (i < closed && b.t + step >= end ? 1 : 2);
  }
  return { list, index };
}

/** 1 up, -1 down, 0 mixed: the close against the slow average and the fast average against the slow one. */
export function trendStates(closes, fastLength, slowLength) {
  const fast = ema(closes, fastLength), slow = ema(closes, slowLength);
  return Float64Array.from(closes, (c, i) => {
    if (Number.isNaN(fast[i]) || Number.isNaN(slow[i])) return NaN;
    const a = Math.sign(c - slow[i]), b = Math.sign(fast[i] - slow[i]);
    return a === b ? a : 0;
  });
}

const WORDS = { 1: "Up", 0: "Mixed", [-1]: "Down" };

export const timeframeMatrix = {
  id: "tfmatrix", title: "Timeframe Matrix", group: "Trend", position: "pane", needs: ["bars"], titleInputs: ["fastLength", "slowLength"],
  intervals: { max: 14400 },
  description: "One row per timeframe, built from the chart's own candles. Up: the last closed candle is above its slow average and the fast average is above the slow one. Down: the reverse. A row changes only when a candle of that timeframe closes.",
  inputs: [
    colorInput(["theme:up/60", "theme:down/60", "theme:muted/20"], ["Up", "Down", "Mixed"]),
    ...["5m", "15m", "1h", "4h"].map((f, k) => inp.select(`frame${k + 1}`, `Row ${k + 1}`, f, ["Off", ...Object.keys(FRAMES)], "Timeframes")),
    inp.num("fastLength", "Fast length", 9, { min: 1, max: 200, step: 1 }),
    inp.num("slowLength", "Slow length", 21, { min: 1, max: 500, step: 1 }),
  ],
  compute({ bars, inputs, symbol, chartTf, asOf }) {
    const r = emptyResult(), step = barStep(bars, chartTf), missing = [], last = bars.length - 1;
    const names = [...new Set([inputs.frame1, inputs.frame2, inputs.frame3, inputs.frame4])].filter(f => f !== "Off");
    // The shortest timeframe is the top row.
    const usable = names.filter(f => FRAMES[f] * 1000 >= step && (FRAMES[f] * 1000) % step === 0).sort((a, b) => FRAMES[b] - FRAMES[a]);
    const [up, down = up, mixed = up] = inputs.colors;
    let y = 0;
    for (const name of usable) {
      const { list, index } = higherBars(bars, FRAMES[name], { symbol, step, asOf });
      const states = trendStates(source(list), inputs.fastLength, inputs.slowLength);
      const values = nan(bars.length), colors = new Array(bars.length).fill(mixed);
      let state = NaN;
      for (let i = 0; i < bars.length; i++) {
        state = index[i] < 0 ? NaN : states[index[i]];
        if (Number.isNaN(state)) continue;
        values[i] = y + 0.92;
        colors[i] = state > 0 ? up : state < 0 ? down : mixed;
      }
      if (Number.isNaN(state)) { missing.push(name); continue; }
      const base = nan(bars.length);
      for (let i = 0; i < base.length; i++) if (!Number.isNaN(values[i])) base[i] = y + 0.08;
      r.plots.push({ ...line(`top${name}`, name, values, up), visible: false }, { ...line(`base${name}`, name, base, up), visible: false });
      r.fills.push({ from: `top${name}`, to: `base${name}`, color: mixed, colors });
      // The row's name stands in the margin beside the newest candle; it is a label, not a signal.
      r.shapes.push({ kind: "label", i: last, t: bars[last].t, price: y + 0.5, position: "right", size: 10, text: name, color: "theme:text", tooltip: `${name}: ${WORDS[state]}, from closed candles` });
      y++;
    }
    // Room above the top row for the pane's title.
    if (y) r.plots.push({ ...line("headroom", "", nan(bars.length).fill(y * 1.35), up), visible: false });
    const notes = [];
    if (names.length > usable.length) notes.push(`${names.filter(f => !usable.includes(f)).join(", ")}: not a multiple of this interval`);
    if (missing.length) notes.push(`${missing.join(", ")}: not enough history loaded`);
    if (!y && !notes.length) notes.push("Every row is switched off");
    if (notes.length) r.status = notes.join(" · ");
    if (!y) r.reason = { kind: missing.length ? "history" : "empty", detail: r.status };
    return r;
  },
};

// ------------------------------------------------------------------ Volume zone oscillator

/** 100 x EMA of signed volume / EMA of volume. Volume counts as positive after a higher close, negative after a lower one. */
export function vzoSeries(bars, length) {
  const signed = nan(bars.length), total = nan(bars.length);
  for (let i = 1; i < bars.length; i++) {
    signed[i] = Math.sign(bars[i].c - bars[i - 1].c) * bars[i].v;
    total[i] = bars[i].v;
  }
  const a = ema(signed, length), b = ema(total, length);
  return Float64Array.from(a, (x, i) => (b[i] > 0 ? (100 * x) / b[i] : NaN));
}

export const volumeZone = {
  id: "vzo", title: "Volume Zone Oscillator", group: "Volume", position: "pane", needs: ["bars"], titleInputs: ["length"],
  minBars: i => i.length + 1,
  description: "The share of recent volume that came on rising closes, less the share on falling closes, from -100 to 100.",
  inputs: [
    colorInput(["theme:line1", "theme:up", "theme:down"], ["Line", "Above the upper level", "Below the lower level"]), inp.width(),
    inp.num("length", "Length", 14, { min: 1, max: 500, step: 1 }),
    inp.num("outer", "Outer level", 60, { min: 0, max: 100, step: 1, group: "Levels" }),
    inp.num("inner", "Inner level", 40, { min: 0, max: 100, step: 1, group: "Levels" }),
  ],
  compute({ bars, inputs }) {
    const r = emptyResult(), values = vzoSeries(bars, inputs.length);
    if (bars.length > 1 && !bars.some(b => b.v > 0)) {
      r.status = "Needs volume";
      r.reason = { kind: "unavailable", text: "Needs volume", detail: "This symbol has prices only." };
      return r;
    }
    const [base, up = base, down = base] = inputs.colors;
    const colors = Array.from(values, v => (v > inputs.inner ? up : v < -inputs.inner ? down : base));
    r.plots.push(line("vzo", "VZO", values, base, inputs.width, { colors }));
    for (const v of [inputs.outer, inputs.inner, -inputs.inner, -inputs.outer]) r.levels.push({ value: v, color: "theme:muted/45" });
    r.levels.push({ value: 0, color: "theme:zero", dash: false });
    return r;
  },
};

// ------------------------------------------------------------------ Sinewave

const RAD = Math.PI / 180;
const waves = []; // waves[p] = [sin, cos] tables for one cycle of p bars
const wave = (p) => (waves[p] ??= [Math.sin, Math.cos].map(f => Float64Array.from({ length: p }, (_, k) => f((2 * Math.PI * k) / p))));

/**
 * John Ehlers' sinewave: a Hilbert transform measures the dominant cycle (6 to 50 bars), and the phase of
 * that cycle is drawn as a sine and a sine leading it by 45 degrees. The first `WARMUP` bars have no value.
 */
const WARMUP = 63;
export function sinewaveSeries(bars) {
  const n = bars.length, sine = nan(n), lead = nan(n), cycle = nan(n);
  const price = source(bars, "hl2"), smooth = new Float64Array(n), detrended = new Float64Array(n), q1 = new Float64Array(n), i1 = new Float64Array(n);
  const hilbert = (x, i, k) => (0.0962 * x[i] + 0.5769 * x[i - 2] - 0.5769 * x[i - 4] - 0.0962 * x[i - 6]) * k;
  let period = 0, slow = 0, i2 = 0, q2 = 0, re = 0, im = 0;
  for (let i = 6; i < n; i++) {
    smooth[i] = (4 * price[i] + 3 * price[i - 1] + 2 * price[i - 2] + price[i - 3]) / 10;
    if (i < 12) continue;
    const k = 0.075 * period + 0.54;
    detrended[i] = hilbert(smooth, i, k);
    if (i < 18) continue;
    q1[i] = hilbert(detrended, i, k);
    i1[i] = detrended[i - 3];
    if (i < 24) continue;
    const a = 0.2 * (i1[i] - hilbert(q1, i, k)) + 0.8 * i2, b = 0.2 * (q1[i] + hilbert(i1, i, k)) + 0.8 * q2;
    re = 0.2 * (a * i2 + b * q2) + 0.8 * re;
    im = 0.2 * (a * q2 - b * i2) + 0.8 * im;
    i2 = a; q2 = b;
    let next = period;
    if (re && im) next = 360 / (Math.atan(im / re) / RAD);
    if (period) next = Math.min(Math.max(next, 0.67 * period), 1.5 * period);
    period = 0.2 * Math.min(Math.max(next, 6), 50) + 0.8 * period;
    slow = 0.33 * period + 0.67 * slow;
    if (i < WARMUP) continue;

    const p = Math.max(1, Math.floor(slow + 0.5)), [sin, cos] = wave(p);
    let real = 0, imag = 0;
    for (let j = 0; j < p; j++) { real += sin[j] * smooth[i - j]; imag += cos[j] * smooth[i - j]; }
    let phase = Math.abs(imag) > 0.001 ? Math.atan(real / imag) / RAD : 90 * Math.sign(real);
    phase += 90 + 360 / slow; // the second part makes up for the lag of the 4-bar smoothing
    if (imag < 0) phase += 180;
    sine[i] = Math.sin(phase * RAD);
    lead[i] = Math.sin((phase + 45) * RAD);
    cycle[i] = slow;
  }
  return { sine, lead, cycle };
}

export const sinewave = {
  id: "sinewave", title: "Sinewave", group: "Momentum", position: "pane", needs: ["bars"], titleInputs: [], minBars: () => WARMUP + 1,
  description: "The phase of the strongest cycle in the last 6 to 50 candles, drawn as a sine, and the same sine 45 degrees ahead. The two cross near cycle turns; in a trend they run side by side.",
  inputs: [colorInput(["theme:line1", "theme:line2"], ["Sine", "Lead"]), inp.width()],
  compute({ bars, inputs }) {
    const r = emptyResult(), { sine, lead, cycle } = sinewaveSeries(bars);
    const [a, b = a] = inputs.colors;
    r.plots.push(line("sine", "Sine", sine, a, inputs.width), line("lead", "Lead", lead, b, inputs.width));
    r.levels.push({ value: 1, color: "theme:muted/30" }, { value: 0, color: "theme:zero", dash: false }, { value: -1, color: "theme:muted/30" });
    if (cycle.at(-1) > 0) r.status = `Cycle: ${Math.round(cycle.at(-1))} candles`;
    return r;
  },
};

export const trendExtraIndicators = [alligator, gator, chandelier, maCross, trendAlignment, timeframeMatrix, volumeZone, sinewave];
