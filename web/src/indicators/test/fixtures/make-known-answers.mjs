// Regenerates known-answers.json: expected values from implementations independent of ours.
//
//   TI_DIR=/path/containing/node_modules node make-known-answers.mjs
//
// `technicalindicators` (npm, MIT) supplies SMA, EMA, RSI, MACD, Bollinger, Stochastic, CCI, OBV,
// ADX, Ichimoku, plus Wilder's WEMA for ATR. Where that library follows a different convention from
// TradingView (its PSAR clamps before the reversal test, its MFI skips the first bar, its ATR drops
// bar 0's true range) the expected values come from direct transcriptions of TradingView's published
// Pine reference code for ta.sar, ta.supertrend and ta.mfi below. It is not a project dependency:
// install it in a scratch folder with `npm i --no-save technicalindicators`.

import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(process.env.TI_DIR || here, "x.js"));
const ti = require("technicalindicators");

// Deterministic random walk on a 0.25 tick.
let seed = 20261021;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const bars = [];
let p = 21000;
for (let i = 0; i < 320; i++) {
  const o = p;
  let h = o, l = o;
  for (let k = 0; k < 6; k++) {
    p = Math.round((p + (rnd() - 0.5) * 10) * 4) / 4;
    h = Math.max(h, p); l = Math.min(l, p);
  }
  h += Math.round(rnd() * 8) / 4;
  l -= Math.round(rnd() * 8) / 4;
  bars.push({ t: 1792000000000 + i * 300000, o, h, l, c: p, v: 50 + Math.floor(rnd() * 950) });
}
const close = bars.map((b) => b.c), high = bars.map((b) => b.h), low = bars.map((b) => b.l), volume = bars.map((b) => b.v);
const n = bars.length;

// Left-pad a library result (which omits warm-up bars) to n values.
const pad = (arr) => [...Array(n - arr.length).fill(null), ...arr.map((x) => (x === undefined || Number.isNaN(x) ? null : x))];

// --- TradingView ta.sar, transcribed from the Pine reference implementation
function pineSar(start, inc, max) {
  const out = Array(n).fill(null);
  let result = NaN, maxMin = NaN, acc = NaN, isBelow = false;
  for (let i = 1; i < n; i++) {
    let first = false;
    if (i === 1) {
      if (close[1] > close[0]) { isBelow = true; maxMin = high[1]; result = low[0]; }
      else { isBelow = false; maxMin = low[1]; result = high[0]; }
      first = true; acc = start;
    }
    result = result + acc * (maxMin - result);
    if (isBelow) {
      if (result > low[i]) { first = true; isBelow = false; result = Math.max(high[i], maxMin); maxMin = low[i]; acc = start; }
    } else if (result < high[i]) { first = true; isBelow = true; result = Math.min(low[i], maxMin); maxMin = high[i]; acc = start; }
    if (!first) {
      if (isBelow) { if (high[i] > maxMin) { maxMin = high[i]; acc = Math.min(acc + inc, max); } }
      else if (low[i] < maxMin) { maxMin = low[i]; acc = Math.min(acc + inc, max); }
    }
    if (isBelow) { result = Math.min(result, low[i - 1]); if (i > 1) result = Math.min(result, low[i - 2]); }
    else { result = Math.max(result, high[i - 1]); if (i > 1) result = Math.max(result, high[i - 2]); }
    out[i] = result;
  }
  return out;
}

// --- TradingView ta.atr = ta.rma(ta.tr(true), len): bar 0's true range is high - low
const trAll = bars.map((b, i) => (i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c))));
const atrTv = (len) => pad(ti.WEMA.calculate({ period: len, values: trAll }));

// --- TradingView ta.supertrend, transcribed from the Pine reference implementation
function pineSupertrend(factor, atrPeriod) {
  const atr = atrTv(atrPeriod);
  const st = Array(n).fill(null), dirs = Array(n).fill(null);
  let pu = NaN, pl = NaN, pst = NaN;
  const nz = (x) => (Number.isNaN(x) || x === null ? 0 : x);
  for (let i = 0; i < n; i++) {
    if (atr[i] === null) continue;
    const src = (high[i] + low[i]) / 2;
    let up = src + factor * atr[i];
    let lo = src - factor * atr[i];
    const prevLo = nz(pl), prevUp = nz(pu);
    const pc = i > 0 ? close[i - 1] : NaN;
    lo = lo > prevLo || pc < prevLo ? lo : prevLo;
    up = up < prevUp || pc > prevUp ? up : prevUp;
    let d;
    if (i === 0 || atr[i - 1] === null) d = 1;
    else if (pst === prevUp) d = close[i] > up ? -1 : 1;
    else d = close[i] < lo ? 1 : -1;
    const s = d === -1 ? lo : up;
    st[i] = s; dirs[i] = d;
    pu = up; pl = lo; pst = s;
  }
  return { st, dirs };
}

// --- TradingView ta.mfi(hlc3, len): sums over len bars of volume * hlc3 by sign of change(hlc3)
function pineMfi(len) {
  const tp = bars.map((b) => (b.h + b.l + b.c) / 3);
  const out = Array(n).fill(null);
  for (let i = len; i < n; i++) {
    let up = 0, dn = 0;
    for (let k = i - len + 1; k <= i; k++) {
      const ch = tp[k] - tp[k - 1];
      if (ch > 0) up += volume[k] * tp[k];
      if (ch < 0) dn += volume[k] * tp[k];
    }
    out[i] = 100 - 100 / (1 + up / dn);
  }
  return out;
}

const macd = ti.MACD.calculate({ values: close, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9, SimpleMAOscillator: false, SimpleMASignal: false });
const bb = ti.BollingerBands.calculate({ period: 20, stdDev: 2, values: close });
const stoch = ti.Stochastic.calculate({ high, low, close, period: 14, signalPeriod: 3 });
const adx = ti.ADX.calculate({ high, low, close, period: 14 });
const ichi = ti.IchimokuCloud.calculate({ high, low, conversionPeriod: 9, basePeriod: 26, spanPeriod: 52, displacement: 26 });
const st = pineSupertrend(3, 10);

const expected = {
  sma9: pad(ti.SMA.calculate({ period: 9, values: close })),
  ema9: pad(ti.EMA.calculate({ period: 9, values: close })),
  rsi14: pad(ti.RSI.calculate({ period: 14, values: close })), // library rounds to 2 decimals
  macd: pad(macd.map((x) => x.MACD)),
  macdSignal: pad(macd.map((x) => x.signal)),
  macdHist: pad(macd.map((x) => x.histogram)),
  bbUpper: pad(bb.map((x) => x.upper)),
  bbMiddle: pad(bb.map((x) => x.middle)),
  bbLower: pad(bb.map((x) => x.lower)),
  atr14: atrTv(14),
  atr14Library: pad(ti.ATR.calculate({ high, low, close, period: 14 })),
  stochK: pad(stoch.map((x) => x.k)),
  stochD: pad(stoch.map((x) => x.d)),
  cci20: pad(ti.CCI.calculate({ high, low, close, period: 20 })),
  mfi14: pineMfi(14),
  obv: pad(ti.OBV.calculate({ close, volume })),
  adx14: pad(adx.map((x) => x.adx)),
  pdi14: pad(adx.map((x) => x.pdi)),
  mdi14: pad(adx.map((x) => x.mdi)),
  psar: pineSar(0.02, 0.02, 0.2),
  psarLibrary: pad(ti.PSAR.calculate({ high, low, step: 0.02, max: 0.2 })),
  supertrend: st.st,
  supertrendDir: st.dirs,
  ichiConversion: pad(ichi.map((x) => x.conversion)),
  ichiBase: pad(ichi.map((x) => x.base)),
  ichiLeadA: pad(ichi.map((x) => x.spanA)),
  ichiLeadB: pad(ichi.map((x) => x.spanB)),
};

const round = (x) => (x === null ? null : +x.toPrecision(13));
const out = {
  note: "Generated by make-known-answers.mjs; do not edit by hand.",
  bars: bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]),
  expected: Object.fromEntries(Object.entries(expected).map(([k, v]) => [k, v.map(round)])),
};
writeFileSync(join(here, "known-answers.json"), JSON.stringify(out));
console.log("wrote", Object.keys(expected).length, "series of", n, "bars");
