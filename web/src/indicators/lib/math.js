// Series maths shared by every indicator. Pure functions over Float64Array (NaN = no value).
//
// Warm-up rules, chosen to match the reference chart (which follows TradingView):
//  - window functions (sma, wma, stdev, highest, ...) return NaN until the window holds `p` values
//    and whenever any value inside the window is NaN;
//  - recursive averages (ema, rma) seed with the SMA of their first `p` valid inputs and stay NaN
//    before that; a NaN input later on yields NaN for that bar and leaves the state untouched.

export const nan = (n) => new Float64Array(n).fill(NaN);
export const isNum = (x) => typeof x === "number" && Number.isFinite(x);

/** Field of each bar as a Float64Array. `name` is a bar key or a derived source. */
export function source(bars, name = "close") {
  const n = bars.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    switch (name) {
      case "open": out[i] = b.o; break;
      case "high": out[i] = b.h; break;
      case "low": out[i] = b.l; break;
      case "hl2": out[i] = (b.h + b.l) / 2; break;
      case "hlc3": out[i] = (b.h + b.l + b.c) / 3; break;
      case "ohlc4": out[i] = (b.o + b.h + b.l + b.c) / 4; break;
      case "volume": out[i] = b.v; break;
      default: out[i] = b.c;
    }
  }
  return out;
}

/** Simple moving average, O(n) running sum. */
export function sma(src, p) {
  const n = src.length;
  const out = nan(n);
  p = Math.max(1, Math.floor(p));
  let sum = 0;
  let bad = 0; // NaN count inside the window
  for (let i = 0; i < n; i++) {
    const x = src[i];
    if (Number.isNaN(x)) bad++; else sum += x;
    if (i >= p) {
      const y = src[i - p];
      if (Number.isNaN(y)) bad--; else sum -= y;
    }
    if (i >= p - 1 && bad === 0) out[i] = sum / p;
  }
  return out;
}

function recursiveAverage(src, p, alpha) {
  const n = src.length;
  const out = nan(n);
  let seedSum = 0;
  let seedCount = 0;
  let prev = NaN;
  for (let i = 0; i < n; i++) {
    const x = src[i];
    if (Number.isNaN(x)) {
      if (Number.isNaN(prev)) { seedSum = 0; seedCount = 0; } // seeding needs p consecutive values
      continue;
    }
    if (Number.isNaN(prev)) {
      seedSum += x;
      seedCount++;
      if (seedCount === p) { prev = seedSum / p; out[i] = prev; }
    } else {
      prev = alpha * x + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

/** Exponential moving average, alpha = 2 / (p + 1), SMA seed. */
export function ema(src, p) {
  p = Math.max(1, Math.floor(p));
  return recursiveAverage(src, p, 2 / (p + 1));
}

/** Wilder's moving average (RMA / SMMA), alpha = 1 / p, SMA seed. */
export function rma(src, p) {
  p = Math.max(1, Math.floor(p));
  return recursiveAverage(src, p, 1 / p);
}

/** Linearly weighted moving average, newest bar weight p. */
export function wma(src, p) {
  const n = src.length;
  const out = nan(n);
  p = Math.max(1, Math.floor(p));
  const denom = (p * (p + 1)) / 2;
  for (let i = p - 1; i < n; i++) {
    let acc = 0;
    let ok = true;
    for (let k = 0; k < p; k++) {
      const x = src[i - p + 1 + k];
      if (Number.isNaN(x)) { ok = false; break; }
      acc += x * (k + 1);
    }
    if (ok) out[i] = acc / denom;
  }
  return out;
}

/** Hull moving average: WMA(2 * WMA(n/2) - WMA(n), round(sqrt(n))) with floor(n/2). */
export function hullMa(src, period) {
  const half = Math.max(1, Math.floor(period / 2));
  const root = Math.max(1, Math.round(Math.sqrt(period)));
  const a = wma(src, half);
  const b = wma(src, period);
  const raw = nan(src.length);
  for (let i = 0; i < src.length; i++) raw[i] = 2 * a[i] - b[i];
  return wma(raw, root);
}

/** Volume weighted moving average: sum(src * vol) / sum(vol); NaN when the window has no volume. */
export function vwma(src, vol, p) {
  const n = src.length;
  const pv = new Float64Array(n);
  for (let i = 0; i < n; i++) pv[i] = src[i] * vol[i];
  const a = sma(pv, p);
  const b = sma(vol, p);
  const out = nan(n);
  for (let i = 0; i < n; i++) if (b[i] !== 0 && !Number.isNaN(b[i])) out[i] = a[i] / b[i];
  return out;
}

/** Population standard deviation over p bars (two-pass per window, numerically stable). */
export function stdev(src, p) {
  const n = src.length;
  const out = nan(n);
  p = Math.max(1, Math.floor(p));
  const mean = sma(src, p);
  for (let i = p - 1; i < n; i++) {
    const m = mean[i];
    if (Number.isNaN(m)) continue;
    let s = 0;
    for (let k = i - p + 1; k <= i; k++) { const d = src[k] - m; s += d * d; }
    out[i] = Math.sqrt(s / p);
  }
  return out;
}

/** Rolling sum over p bars (full windows only). */
export function sum(src, p) {
  const m = sma(src, p);
  for (let i = 0; i < m.length; i++) m[i] *= p;
  return m;
}

/**
 * Rolling window extreme with a monotonic deque, O(n). Returns the value, or with `offsets` the
 * position of the extreme relative to the bar (0 or negative; a tie keeps the newest bar).
 */
function rollingExtreme(src, p, isMax, offsets) {
  const n = src.length;
  const out = nan(n);
  p = Math.max(1, Math.floor(p));
  const dq = new Int32Array(n);
  let head = 0;
  let tail = 0;
  let lastNan = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = src[i];
    if (Number.isNaN(x)) lastNan = i;
    else {
      // drop older values that can no longer be the (newest) extreme
      while (tail > head && (isMax ? src[dq[tail - 1]] <= x : src[dq[tail - 1]] >= x)) tail--;
      dq[tail++] = i;
    }
    while (tail > head && dq[head] <= i - p) head++;
    if (i >= p - 1 && i - lastNan >= p && tail > head) out[i] = offsets ? dq[head] - i : src[dq[head]];
  }
  return out;
}
export const highest = (src, p) => rollingExtreme(src, p, true, false);
export const lowest = (src, p) => rollingExtreme(src, p, false, false);
export const highestBars = (src, p) => rollingExtreme(src, p, true, true);
export const lowestBars = (src, p) => rollingExtreme(src, p, false, true);

/** True range; the first bar's is its high - low. */
export function trueRange(bars) {
  const n = bars.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    if (i === 0) { out[i] = b.h - b.l; continue; }
    const pc = bars[i - 1].c;
    out[i] = Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
  }
  return out;
}

/** Wilder ATR (RMA of the true range). */
export const atr = (bars, p) => rma(trueRange(bars), p);

/**
 * Moving average by name: SMA, EMA, RMA, WMA, HMA, VWMA (VWMA needs volume). An unknown name throws,
 * so a type added to a settings list but not here shows as an error instead of as a wrong line.
 */
export function movingAverage(type, src, p, vol) {
  switch (type) {
    case "SMA": return sma(src, p);
    case "HMA": return hullMa(src, p);
    case "EMA": return ema(src, p);
    case "RMA": return rma(src, p);
    case "WMA": return wma(src, p);
    case "VWMA": return vwma(src, vol, p);
    default: throw new Error(`Unknown moving average type: ${type}`);
  }
}

/** Value `k` bars back (k >= 0): out[i] = src[i - k]. */
export function shiftBack(src, k) {
  const n = src.length;
  const out = nan(n);
  for (let i = k; i < n; i++) out[i] = src[i - k];
  return out;
}

/** a - b elementwise (NaN propagates). */
export function sub(a, b) {
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] - b[i];
  return out;
}

export const crossover = (a, b, i) => i > 0 && a[i] > b[i] && a[i - 1] <= b[i - 1];
export const crossunder = (a, b, i) => i > 0 && a[i] < b[i] && a[i - 1] >= b[i - 1];
