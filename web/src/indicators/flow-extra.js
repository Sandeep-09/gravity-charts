// Order-flow studies built on recorded flow only: the buy/sell split of a bar (bv / sv), its footprint rows (fp)
// and the trade tape. A bar without recorded flow stays blank; nothing is rebuilt from its candle.
//
// Two rules hold for every study here:
//  - what counts as "large" comes from this symbol's own earlier bars (`priorQuantile`), never from the bar itself
//    or later ones;
//  - marks are placed on the bar that proves them, once that bar has closed, and then never move or vanish.
import { isDhanSymbol } from '../util.js';
import { alpha, pick } from './lib/color.js';
import { emptyResult, inp, line } from './lib/common.js';
import { anchoredPeriods, barStep } from './lib/coverage.js';
import { fmtPrice, fmtSize } from './lib/format.js';
import { nan } from './lib/math.js';

const UP_DOWN = ['theme:up', 'theme:down'];
const MIN_SAMPLE = 20;
const sided = (labels, dflt = UP_DOWN) => ({ ...inp.colors(dflt), labels });
const lookbackInput = () => inp.num('lookback', 'Compare with earlier candles', 100, { min: MIN_SAMPLE, max: 1000, step: 1, group: 'Threshold' });
const quantileInput = (dflt, label = 'Larger than this % of them') => inp.num('percentile', label, dflt, { min: 50, max: 99, step: 1, group: 'Threshold' });
const signed = v => (v > 0 ? '+' : v < 0 ? '−' : '') + fmtSize(Math.abs(v));

// ------------------------------------------------------------------ shared pieces

/**
 * Recorded flow per bar. `delta` and `total` are NaN where none was recorded. `gap` marks bars whose trades are
 * unknown; a bar that had no volume at all has nothing missing, so it is blank but not a gap.
 */
export function recordedFlow(bars, symbol = '') {
  const n = bars.length, delta = nan(n), total = nan(n), gap = new Uint8Array(n);
  let count = 0, missing = 0, estimated = isDhanSymbol(symbol);
  for (let i = 0; i < n; i++) {
    const b = bars[i], sum = b.bv + b.sv;
    if (b.flowCoverage !== 'unavailable' && sum > 0) {
      delta[i] = b.bv - b.sv; total[i] = sum; count++;
      if (b.flowCoverage === 'estimated' || b.flowCoverage === 'partial') estimated = true;
    } else if (b.v !== 0) { gap[i] = 1; missing++; }
  }
  return { delta, total, gap, count, missing, estimated };
}

/**
 * For each bar, the q-quantile (nearest rank) of the last `lookback` known values before it. The bar's own value is
 * not included. NaN until `min` earlier values exist.
 */
export function priorQuantile(values, lookback, q, min = MIN_SAMPLE) {
  const n = values.length, out = nan(n), queue = [], sorted = [];
  const at = v => { let a = 0, z = sorted.length; while (a < z) { const m = (a + z) >> 1; if (sorted[m] < v) a = m + 1; else z = m; } return a; };
  for (let i = 0; i < n; i++) {
    const k = sorted.length;
    if (k >= min) out[i] = sorted[Math.max(0, Math.ceil(q * k - 1e-9) - 1)];
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    queue.push(v); sorted.splice(at(v), 0, v);
    if (sorted.length > lookback) sorted.splice(at(queue[queue.length - 1 - lookback]), 1);
  }
  return out;
}

/** Number of bars that are closed. The newest one counts only when the feed's clock has passed its end. */
export function closedBars(bars, chartTf, asOf) {
  const n = bars.length;
  return n && Number.isFinite(asOf) && chartTf > 0 && asOf >= bars[n - 1].t + chartTf * 1000 ? n : Math.max(0, n - 1);
}

/** Notes beside the values, and the reason used when there is nothing to draw. */
function explain(r, flow, { note = '', empty = 'Nothing in the loaded candles is large enough yet.', need = MIN_SAMPLE + 1 } = {}) {
  if (!flow.count) {
    r.reason = { kind: 'needs-trades', text: 'No recorded trades', detail: 'These candles have no recorded buy and sell volume, so nothing is drawn.' };
    r.status = r.reason.text;
    return r;
  }
  r.reason = flow.count < need
    ? { kind: 'history', text: 'Not enough history', detail: `It needs ${need} candles with recorded trades and ${flow.count} are loaded.` }
    : { kind: 'empty', text: 'Nothing to show', detail: empty };
  r.status = [note, flow.estimated && 'Buy and sell sides are estimates', flow.missing && `${flow.missing} candles without recorded trades left blank`]
    .filter(Boolean).join(' · ') || undefined;
  return r;
}
const est = flow => (flow.estimated ? ' (estimated)' : '');
const absolute = values => values.map(Math.abs);
const ranges = (bars, flow) => Float64Array.from(bars, (b, i) => (flow.total[i] > 0 ? b.h - b.l : NaN));

// ------------------------------------------------------------------ Absorption

/**
 * +1 where heavy selling failed to push price down (buyers absorbed it), -1 where heavy buying failed to lift it.
 * Heavy: |delta| at least `threshold[i]`. Failed: the close moved in the direction of the delta by no more than
 * `progress` times the usual (median) range of earlier bars.
 */
export function absorptionSides(bars, flow, { lookback, percentile, progress }) {
  const n = bars.length, side = new Int8Array(n);
  const threshold = priorQuantile(absolute(flow.delta), lookback, percentile / 100);
  const usual = priorQuantile(ranges(bars, flow), lookback, 0.5);
  for (let i = 0; i < n; i++) {
    const d = flow.delta[i], size = Math.abs(d);
    if (!(size > 0 && size >= threshold[i])) continue;
    const dir = Math.sign(d);
    if (dir * (bars[i].c - bars[i].o) <= progress * usual[i]) side[i] = -dir;
  }
  return { side, threshold };
}

/** Price of the footprint row that took the most selling (side 1) or buying (side -1); NaN without rows. */
function heaviestRow(b, side, tick) {
  let best = 0, at = NaN;
  for (const [pt, sell, buy] of b.fp || []) { const v = side > 0 ? sell : buy; if (v > best) { best = v; at = pt; } }
  return at * tick;
}

export const absorption = {
  id: 'absorption', title: 'Absorption', group: 'Order Flow', position: 'overlay', needs: ['bars', 'footprint'], titleInputs: ['percentile'],
  description: 'Candles where unusually one-sided trading did not move price: heavy selling that failed to push it down, or heavy buying that failed to lift it. "Heavy" is judged against earlier candles of this chart. It shows that the other side held in that candle, not who was there or that price will turn. Marks appear when the candle closes.',
  inputs: [
    sided(['Selling absorbed', 'Buying absorbed']),
    lookbackInput(), quantileInput(90),
    inp.num('progress', 'Most price progress (share of usual range)', 0.1, { min: 0, max: 1, step: 0.05, group: 'Threshold' }),
    inp.bool('showLabels', 'Show the delta', true),
  ],
  compute({ bars, inputs, tick, symbol, chartTf, asOf }) {
    const r = emptyResult(), flow = recordedFlow(bars, symbol), { side } = absorptionSides(bars, flow, inputs);
    for (let i = 0, end = closedBars(bars, chartTf, asOf); i < end; i++) {
      const s = side[i]; if (!s) continue;
      const b = bars[i], below = s > 0, row = heaviestRow(b, s, tick);
      const tooltip = `${below ? 'Selling' : 'Buying'} absorbed${est(flow)}\nDelta ${signed(flow.delta[i])}, close ${b.c >= b.o ? 'up' : 'down'} ${fmtPrice(Math.abs(b.c - b.o), tick)}`
        + (Number.isFinite(row) ? `\nMost ${below ? 'selling' : 'buying'} at ${fmtPrice(row, tick)}` : '');
      const at = { i, t: b.t, price: below ? b.l : b.h, position: below ? 'below' : 'above', color: pick(inputs.colors, below ? 0 : 1), tooltip };
      r.shapes.push(inputs.showLabels ? { ...at, kind: 'label', text: `Abs ${signed(flow.delta[i])}`, textSize: 10 } : { ...at, kind: below ? 'triangle-up' : 'triangle-down', size: 8 });
    }
    return explain(r, flow, { empty: 'No absorption was found in the loaded candles.' });
  },
};

// ------------------------------------------------------------------ CVD divergence

/**
 * Divergences between price swings and cumulative delta, in the order they are confirmed.
 * A swing high is above the `left` bars before it and not below the `right` bars after it. Two swings are compared
 * only inside one session, at most `span` bars apart, with recorded flow in every traded bar between them.
 * Regular: price makes a higher high while cumulative delta is lower (dir -1), or a lower low while it is higher
 * (dir +1). Hidden: the reverse. The delta difference must reach `minShare` x the median |delta| of earlier bars.
 */
export function cvdDivergences(bars, flow, { left, right, span, minShare, lookback, hidden = false }, symbol = '', chartTf) {
  const n = bars.length, out = [], cvd = new Float64Array(n), gaps = new Int32Array(n), session = new Int32Array(n);
  let sum = 0, missing = 0;
  for (let i = 0; i < n; i++) { if (flow.total[i] > 0) sum += flow.delta[i]; missing += flow.gap[i]; cvd[i] = sum; gaps[i] = missing; }
  anchoredPeriods(bars, 'session', symbol, barStep(bars, chartTf)).forEach((p, k) => session.fill(k, p.first, p.last + 1));
  const usual = priorQuantile(absolute(flow.delta), lookback, 0.5);
  const last = { 1: -1, [-1]: -1 };
  for (let i = left + right; i < n; i++) {
    const p = i - right;
    for (const top of [1, -1]) {
      const price = j => (top > 0 ? bars[j].h : -bars[j].l);
      let swing = true;
      for (let j = p - left; j < p && swing; j++) swing = price(p) > price(j);
      for (let j = p + 1; j <= i && swing; j++) swing = price(p) >= price(j);
      if (!swing) continue;
      const q = last[top];
      last[top] = p;
      if (q < 0 || p - q > span || session[q] !== session[i] || gaps[p] !== gaps[q]) continue;
      const change = cvd[p] - cvd[q], further = Math.sign(price(p) - price(q));
      if (!further || !(Math.abs(change) >= minShare * usual[i])) continue;
      const with_ = Math.sign(change) * top; // +1: delta went the way a further swing would suggest
      if (with_ === further || !with_) continue;
      if (further > 0) out.push({ i, from: q, to: p, dir: -top, hidden: false, change });
      else if (hidden) out.push({ i, from: q, to: p, dir: -top, hidden: true, change });
    }
  }
  return out;
}

const divergenceInputs = () => [
  inp.num('left', 'Candles before a swing', 5, { min: 1, max: 50, step: 1, group: 'Swings' }),
  inp.num('right', 'Candles after it to confirm', 3, { min: 1, max: 50, step: 1, group: 'Swings' }),
  inp.num('span', 'Most candles between swings', 60, { min: 2, max: 500, step: 1, group: 'Swings' }),
  inp.num('minShare', 'Smallest delta difference (× usual candle delta)', 1, { min: 0, max: 20, step: 0.5, group: 'Threshold' }),
];

export const cvdDivergence = {
  id: 'cvddivergence', title: 'CVD Divergence', group: 'Order Flow', position: 'overlay', needs: ['bars'], titleInputs: ['left', 'right'],
  description: 'Marks a new price swing that cumulative delta did not follow: a higher high on less net buying, or a lower low on less net selling. A swing is only known a few candles later, so the mark sits on the candle that confirmed it and does not move. Swings are compared inside one session, and never across candles whose trades were not recorded.',
  minBars: x => Math.max(MIN_SAMPLE + 1, x.left + x.right + 1),
  inputs: [
    sided(['Bullish', 'Bearish']), ...divergenceInputs(), lookbackInput(),
    inp.bool('hidden', 'Also mark hidden divergences', false),
    inp.bool('showLines', 'Join the two swings', true),
  ],
  compute({ bars, inputs, tick, symbol, chartTf, asOf }) {
    const r = emptyResult(), flow = recordedFlow(bars, symbol), end = closedBars(bars, chartTf, asOf);
    for (const d of cvdDivergences(bars, flow, inputs, symbol, chartTf)) {
      if (d.i >= end) continue;
      const up = d.dir > 0, b = bars[d.i], key = up ? 'l' : 'h', color = pick(inputs.colors, up ? 0 : 1);
      const p1 = bars[d.from][key], p2 = bars[d.to][key];
      if (inputs.showLines) r.shapes.push({ kind: 'line', i: d.from, t: bars[d.from].t, price: p1, i2: d.to, t2: bars[d.to].t, price2: p2, color, width: 1.5, dash: d.hidden });
      r.shapes.push({
        kind: 'label', i: d.i, t: b.t, price: b[key], position: up ? 'below' : 'above', text: d.hidden ? 'Hidden div' : 'CVD div', textSize: 10, color,
        tooltip: `${up ? 'Bullish' : 'Bearish'}${d.hidden ? ' hidden' : ''} divergence${est(flow)}\nPrice ${fmtPrice(p1, tick)} to ${fmtPrice(p2, tick)}, delta ${signed(d.change)}\nSwing was ${d.i - d.to} candles before this mark`,
      });
    }
    return explain(r, flow, { empty: 'No divergence was found in the loaded candles.' });
  },
};

// ------------------------------------------------------------------ Delta bubbles

export const deltaBubbles = {
  id: 'deltabubbles', title: 'Delta Bubbles', group: 'Order Flow', position: 'overlay', needs: ['bars'], titleInputs: ['percentile'],
  description: 'A bubble on each candle whose net buying or selling was unusually large for this chart. The area grows with delta relative to that candle\'s threshold, which comes from earlier candles only. The bubble of the open candle can still change.',
  inputs: [
    sided(['Net buying', 'Net selling']),
    lookbackInput(), quantileInput(85),
    inp.select('place', 'Position', 'Candle middle', ['Candle middle', 'Close', 'Outside the candle']),
    inp.num('size', 'Bubble size', 5, { min: 1, max: 10, step: 1, tab: 'style' }),
    inp.num('opacity', 'Opacity', 30, { min: 5, max: 90, step: 5 }),
    inp.bool('showText', 'Show the delta', true),
  ],
  compute({ bars, inputs, symbol }) {
    const r = emptyResult(), flow = recordedFlow(bars, symbol);
    const threshold = priorQuantile(absolute(flow.delta), inputs.lookback, inputs.percentile / 100);
    const base = 8 + 2 * inputs.size;
    for (let i = 0; i < bars.length; i++) {
      const d = flow.delta[i], size = Math.abs(d), b = bars[i];
      if (!(size > 0 && size >= threshold[i])) continue;
      const color = pick(inputs.colors, d > 0 ? 0 : 1), times = threshold[i] > 0 ? size / threshold[i] : 1;
      const price = inputs.place === 'Close' ? b.c : inputs.place === 'Candle middle' ? (b.h + b.l) / 2 : d > 0 ? b.l : b.h;
      r.shapes.push({
        kind: 'circle', i, t: b.t, price, size: Math.round(Math.min(56, base * Math.sqrt(times))), color: alpha(color, inputs.opacity), stroke: color,
        text: inputs.showText ? signed(d) : '', textColor: 'theme:text',
        tooltip: `Delta ${signed(d)}${est(flow)}\n${times.toFixed(1)}× the threshold for this candle`,
      });
    }
    return explain(r, flow);
  },
};

export const flowExtraIndicators = [absorption, cvdDivergence, deltaBubbles];
