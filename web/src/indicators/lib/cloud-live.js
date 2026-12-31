// A candle is mutable, and a late trade can also revise a closed candle in place.
// Check the exact closed OHLCV prefix before reusing a scan. The snapshot and
// returned arrays are separate so rendering or editing a result cannot poison it.
import { isNseSymbol } from "../../util.js";
import { source, trueRange } from "./math.js";

// Keep separate scan results when a chart displays V1 and T5 together.
const direct = new WeakMap(), filtered = new WeakMap();
const scans = inputs => inputs.cvdMode == null ? direct : filtered;
function copy({ series: s, atrArr, signals }) {
  const v = s.vwap;
  return {
    series: {
      e10: s.e10.slice(), e20: s.e20.slice(), s30: s.s30.slice(), s60: s.s60.slice(),
      vwap: { vwap: v.vwap.slice(), sd: v.sd.slice(), breaks: v.breaks.slice() },
    },
    atrArr: atrArr.slice(),
    signals: signals.map(s => ({ ...s, reasons: s.reasons.slice() })),
  };
}

function matches(bars, saved) {
  for (let i = 0, k = 0; i < bars.length - 1; i++) {
    const b = bars[i];
    if (!Object.is(b.t, saved[k++]) || !Object.is(b.o, saved[k++]) ||
        !Object.is(b.h, saved[k++]) || !Object.is(b.l, saved[k++]) ||
        !Object.is(b.c, saved[k++]) || !Object.is(b.v, saved[k++])) return false;
  }
  return true;
}

function smooth(previous, value, period, wilder = false) {
  const p = Math.max(1, Math.floor(period)), a = wilder ? 1 / p : 2 / (p + 1);
  return a * value + (1 - a) * previous;
}

// Same-length ticks only. The original scanner handles warmup, gaps, bar
// closes, changes to the exchange calendar, history, settings or timestamp.
export function resumeCloud(bars, inputs, tick, symbol) {
  const c = scans(inputs).get(bars);
  if (!c || c.n !== bars.length || c.t !== bars.at(-1).t || c.symbol !== symbol ||
      c.tick !== tick || c.nse !== isNseSymbol(symbol) ||
      Object.keys(inputs).length !== c.keys.length || !c.keys.every(k => Object.hasOwn(inputs, k) && Object.is(inputs[k], c.inputs[k])) ||
      !matches(bars, c.values)) return;
  const i = c.n - 1, b = bars[i], price = source([b], inputs.source)[0];
  const range = trueRange([bars[i - 1], b])[1];
  if (!Number.isFinite(price) || !Number.isFinite(range)) return;
  const result = copy(c);
  const { e10, e20, s30, s60, vwap } = result.series;
  e10[i] = smooth(e10[i - 1], price, inputs.ema10Period ?? 10);
  e20[i] = smooth(e20[i - 1], price, inputs.ema20Period ?? 20);
  const fast = smooth(c.fast, price, inputs.cloudFastPeriod ?? 30);
  const slow = smooth(c.slow, price, inputs.cloudSlowPeriod ?? 60);
  s30[i] = smooth(s30[i - 1], fast, inputs.smoothPeriod ?? 2);
  s60[i] = smooth(s60[i - 1], slow, inputs.smoothPeriod ?? 2);
  result.atrArr[i] = smooth(result.atrArr[i - 1], range, inputs.atrPeriod ?? 14, true);
  const px = source([b], 'hlc3')[0], vol = Number.isFinite(b.v) ? b.v : 0;
  const total = c.v + vol;
  const mean = total > 0 ? (c.pv + px * vol) / total : NaN;
  vwap.vwap[i] = mean;
  vwap.sd[i] = total > 0 ? Math.sqrt(Math.max((c.p2v + px * px * vol) / total - mean * mean, 0)) : NaN;
  return result;
}

export function rememberCloud(bars, inputs, tick, symbol, result, inner) {
  const n = bars.length, j = n - 2;
  const { e10, e20, s30, s60, vwap } = result.series;
  const snapshots = scans(inputs);
  snapshots.delete(bars);
  if (n < 100 || ![e10[j], e20[j], s30[j], s60[j], result.atrArr[j], inner.fast, inner.slow].every(Number.isFinite)) return;
  const values = new Float64Array((n - 1) * 6);
  let pv = 0, p2v = 0, v = 0;
  const start = vwap.breaks.at(-1) ?? 0;
  for (let i = 0, k = 0; i < n - 1; i++) {
    const b = bars[i];
    values[k++] = b.t; values[k++] = b.o; values[k++] = b.h;
    values[k++] = b.l; values[k++] = b.c; values[k++] = b.v;
    if (i >= start) {
      const px = (b.h + b.l + b.c) / 3, vol = Number.isFinite(b.v) ? b.v : 0;
      pv += px * vol; p2v += px * px * vol; v += vol;
    }
  }
  snapshots.set(bars, { ...copy(result), ...inner, pv, p2v, v, n, t: bars[n - 1].t, values,
    symbol, nse: isNseSymbol(symbol), tick, keys: Object.keys(inputs), inputs: { ...inputs } });
}
