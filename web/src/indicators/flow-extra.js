// Order-flow studies built on recorded flow only: the buy/sell split of a bar (bv / sv), its footprint rows (fp)
// and the trade tape. A bar without recorded flow stays blank; nothing is rebuilt from its candle.
//
// Two rules hold for every study here:
//  - what counts as "large" comes from this symbol's own earlier bars (`priorQuantile`), never from the bar itself
//    or later ones;
//  - marks are placed on the bar that proves them, once that bar has closed, and then never move or vanish.
import { isDhanSymbol, symbolMeta } from '../util.js';
import { alpha, pick } from './lib/color.js';
import { emptyResult, inp, line } from './lib/common.js';
import { anchoredPeriods, barOpens, barStep, fillWindow, sessionHistory } from './lib/coverage.js';
import { fmtPrice, fmtSize } from './lib/format.js';
import { nan } from './lib/math.js';
import { groupPriceRows } from '../chart/footprint-grid.js';
import { rowImbalance, IMB_RATIO, IMB_MIN } from '../chart/footprint-imbalance.js';
import { studyDefaults } from '../chart/studies.js';
import { sessionProfileRange } from '../data/session-profile.js';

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
  if (!r.status && !r.shapes.length && !r.plots.some(p => p.values.some(Number.isFinite))) r.status = r.reason.text;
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

// ------------------------------------------------------------------ Max-delta momentum

/**
 * Highest and lowest running delta reached inside each bar, from the tape in trade order (both start at 0).
 * NaN unless the tape holds all of the bar's recorded volume: a partly loaded bar has no known path.
 */
export function deltaExtremes(bars, trades, flow, chartTf) {
  const n = bars.length, high = nan(n), low = nan(n), span = barStep(bars, chartTf);
  if (!n || !trades?.length) return { high, low };
  let j = 0, run = 0, hi = 0, lo = 0, size = 0;
  const close = () => {
    if (size > 0 && size >= flow.total[j] * (1 - 1e-6)) { high[j] = hi; low[j] = lo; }
    run = hi = lo = size = 0;
  };
  for (const [t, , q, side] of trades) {
    if (!(q > 0) || (side !== 1 && side !== -1) || !Number.isFinite(t)) continue;
    while (j + 1 < n && bars[j + 1].t <= t) { close(); j++; }
    if (t < bars[j].t || t >= bars[j].t + span) continue;
    run += side * q; size += q;
    if (run > hi) hi = run; else if (run < lo) lo = run;
  }
  close();
  return { high, low };
}

/** Mean of the last `length` values; NaN when any of them is unknown. */
function windowMean(values, length) {
  const out = nan(values.length);
  for (let i = length - 1; i < values.length; i++) {
    let sum = 0;
    for (let j = i - length + 1; j <= i; j++) sum += values[j];
    out[i] = sum / length;
  }
  return out;
}

export const maxDeltaMomentum = {
  id: 'maxdeltamomentum', title: 'Max Delta Momentum', group: 'Order Flow', position: 'pane', needs: ['bars', 'trades'], titleInputs: ['length'],
  description: 'How far buyers pushed the running delta above zero inside each candle, less how far sellers pushed it below, averaged over a few candles. Above zero, buyers made the bigger pushes. Strong colour means the value is large against earlier candles. It needs every trade of a candle, so candles the loaded tape does not fully cover are blank.',
  inputs: [
    { ...inp.colors(['theme:up', 'theme:down', 'theme:line1', 'theme:line2']), labels: ['Buyers ahead', 'Sellers ahead', 'Highest delta', 'Lowest delta'] },
    inp.num('length', 'Average over candles', 5, { min: 1, max: 200, step: 1 }),
    lookbackInput(), quantileInput(75, 'Strong when above this % of them'),
    inp.bool('showExtremes', 'Highest and lowest delta in each candle', false),
  ],
  compute({ bars, inputs, trades, symbol, chartTf }) {
    const r = emptyResult(), n = bars.length, flow = recordedFlow(bars, symbol), { high, low } = deltaExtremes(bars, trades, flow, chartTf);
    const push = Float64Array.from(high, (h, i) => h + low[i]), values = windowMean(push, inputs.length);
    const strong = priorQuantile(absolute(values), inputs.lookback, inputs.percentile / 100), colors = new Array(n);
    for (let i = 0; i < n; i++) {
      const c = pick(inputs.colors, values[i] >= 0 ? 0 : 1);
      colors[i] = Math.abs(values[i]) >= strong[i] ? c : alpha(c, 45);
    }
    r.plots.push({ id: 'momentum', title: 'Max delta momentum', type: 'histogram', color: pick(inputs.colors, 0), values, colors });
    if (inputs.showExtremes) r.plots.push(line('high', 'Highest delta', high, pick(inputs.colors, 2), 1, { priceLabel: false }), line('low', 'Lowest delta', low, pick(inputs.colors, 3), 1, { priceLabel: false }));
    r.levels.push({ value: 0, color: 'theme:zero', dash: true });
    explain(r, flow, { need: inputs.length });
    if (flow.count && !values.some(Number.isFinite)) r.reason = { kind: 'needs-trades', text: 'Trades not loaded', detail: `It needs every trade of ${inputs.length} candles in a row. The loaded trade tape does not cover that.` };
    return r;
  },
};

// ------------------------------------------------------------------ Footprint rows

/** Row height in ticks: the study's own setting, then the chart's footprint setting, then the symbol default. */
function rowTicksOf(own, chartRowTicks, symbol) {
  const root = /^NIFTY(?:[FGHJKMNQUVXZ]\d{1,2})?$/.test(symbol || '') ? 'NIFTY' : symbol;
  for (const v of [own, chartRowTicks, studyDefaults('footprint', root).rowTicks]) if (Number.isFinite(+v) && +v >= 1) return Math.round(+v);
  return 1;
}

/**
 * Longest run of neighbouring rows with a buy (and a sell) imbalance: { count, low, high } in tick keys, or null.
 * `heavy` is the row with the most volume, [key, sell, buy].
 */
export function imbalanceStacks(fp, step, ratio, minimum) {
  const list = groupPriceRows(fp, step), rows = new Map(list.map(([key, sell, buy]) => [key, [sell, buy]]));
  const best = { buy: null, sell: null, heavy: null }, run = { buy: null, sell: null };
  for (const row of list) {
    const key = row[0];
    if (!best.heavy || row[1] + row[2] > best.heavy[1] + best.heavy[2]) best.heavy = row;
    const at = rowImbalance(rows, key, step, ratio, minimum);
    for (const side of ['buy', 'sell']) {
      if (!at[side]) { run[side] = null; continue; }
      const r = run[side];
      run[side] = r && r.high === key - step ? { count: r.count + 1, low: r.low, high: key } : { count: 1, low: key, high: key };
      if (!best[side] || run[side].count > best[side].count) best[side] = run[side];
    }
  }
  return best;
}
// The host replaces a bar's footprint array when its rows change, so closed bars are read once per setting.
const stackCache = new WeakMap();
function stacksOf(fp, step, ratio, minimum) {
  const key = `${step}|${ratio}|${minimum}`, hit = stackCache.get(fp);
  if (hit?.key === key) return hit.value;
  const value = imbalanceStacks(fp, step, ratio, minimum);
  stackCache.set(fp, { key, value });
  return value;
}
const hasRows = (b, flow, i) => flow.total[i] > 0 && b.fp?.length > 0;
const imbalanceInputs = () => [
  inp.num('ratio', 'Imbalance ratio', IMB_RATIO, { min: 1.5, max: 10, step: 0.5, group: 'Imbalances' }),
  inp.num('minimum', 'Smallest side volume', IMB_MIN, { min: 1, max: 100000, step: 1, group: 'Imbalances' }),
  inp.num('stack', 'Rows in a stack', 3, { min: 2, max: 20, step: 1, group: 'Imbalances' }),
  inp.num('rowTicks', 'Price row size (ticks, 0 = as footprint)', 0, { min: 0, max: 1000, step: 1, group: 'Imbalances' }),
];

// ------------------------------------------------------------------ Order flow signals

/**
 * What each bar's recorded flow argues for, one vote each: a large delta that moved price, a stack of diagonal
 * imbalances, absorption, and a CVD divergence confirmed on this bar. Returns the list of [side, reason] per bar.
 */
export function flowVotes(bars, inputs, { symbol = '', chartTf, footprintRowTicks, flow = recordedFlow(bars, symbol) } = {}) {
  const votes = Array.from(bars, () => []), step = rowTicksOf(inputs.rowTicks, footprintRowTicks, symbol);
  const { side, threshold } = absorptionSides(bars, flow, inputs);
  for (let i = 0; i < bars.length; i++) {
    const d = flow.delta[i];
    if (side[i]) votes[i].push([side[i], side[i] > 0 ? 'Selling absorbed' : 'Buying absorbed']);
    else if (d && Math.abs(d) >= threshold[i]) votes[i].push([Math.sign(d), `Large delta ${signed(d)}`]);
    if (!hasRows(bars[i], flow, i)) continue;
    const { buy, sell } = stacksOf(bars[i].fp, step, inputs.ratio, inputs.minimum);
    if (buy?.count >= inputs.stack) votes[i].push([1, `${buy.count} stacked buy imbalances`]);
    if (sell?.count >= inputs.stack) votes[i].push([-1, `${sell.count} stacked sell imbalances`]);
  }
  for (const d of cvdDivergences(bars, flow, { ...inputs, hidden: false }, symbol, chartTf)) if (flow.total[d.i] > 0) votes[d.i].push([d.dir, `${d.dir > 0 ? 'Bullish' : 'Bearish'} CVD divergence`]);
  return votes;
}

export const flowSignals = {
  id: 'flowsignals', title: 'Order Flow Signals', group: 'Order Flow', position: 'overlay', needs: ['bars', 'footprint'], titleInputs: ['agree'],
  description: 'An arrow where several order-flow readings of one candle agree: large delta, stacked imbalances, absorption and a newly confirmed CVD divergence. Readings on the other side are subtracted. Hover an arrow to see which ones counted. It describes the flow of that closed candle; it has not been tested as a trading rule.',
  minBars: x => Math.max(MIN_SAMPLE + 1, x.left + x.right + 1),
  inputs: [
    sided(['Buy side', 'Sell side']),
    inp.num('agree', 'Readings that must agree', 2, { min: 1, max: 4, step: 1 }),
    lookbackInput(), quantileInput(85),
    inp.num('progress', 'Absorption: most price progress (share of usual range)', 0.1, { min: 0, max: 1, step: 0.05, group: 'Threshold' }),
    ...imbalanceInputs(), ...divergenceInputs(),
  ],
  compute({ bars, inputs, symbol, chartTf, asOf, footprintRowTicks }) {
    const r = emptyResult(), flow = recordedFlow(bars, symbol), votes = flowVotes(bars, inputs, { symbol, chartTf, footprintRowTicks, flow });
    for (let i = 0, end = closedBars(bars, chartTf, asOf); i < end; i++) {
      const net = votes[i].reduce((a, v) => a + v[0], 0), up = net > 0, b = bars[i];
      if (Math.abs(net) < inputs.agree) continue;
      r.shapes.push({
        kind: up ? 'triangle-up' : 'triangle-down', i, t: b.t, price: up ? b.l : b.h, position: up ? 'below' : 'above', size: 6 + 2 * Math.abs(net), color: pick(inputs.colors, up ? 0 : 1),
        tooltip: `${up ? 'Buy' : 'Sell'}-side flow${est(flow)}\n${votes[i].map(v => (Math.sign(v[0]) === Math.sign(net) ? '' : 'Against: ') + v[1]).join('\n')}`,
      });
    }
    return explain(r, flow, { empty: 'No candle had enough readings that agree.' });
  },
};

// ------------------------------------------------------------------ Flow VWAP

const sums = new WeakMap();
/** Buy and sell volume of a footprint, and each times its price in ticks. */
function rowSums(fp) {
  let s = sums.get(fp);
  if (!s) {
    s = { sell: 0, buy: 0, sellPt: 0, buyPt: 0 };
    for (const [pt, sell, buy] of fp) { s.sell += sell; s.buy += buy; s.sellPt += sell * pt; s.buyPt += buy * pt; }
    sums.set(fp, s);
  }
  return s;
}
/** True when the footprint rows hold the bar's recorded volume (within 0.5%, for rounded display units). */
const rowsComplete = (b, flow, i) => { if (!hasRows(b, flow, i)) return false; const s = rowSums(b.fp); return s.sell + s.buy >= flow.total[i] * 0.995; };

export const flowVwap = {
  id: 'flowvwap', title: 'Flow VWAP', group: 'Order Flow', position: 'overlay', needs: ['bars', 'footprint'], intervals: { max: 14400 },
  description: 'Average price paid by aggressive buyers and average price received by aggressive sellers since the session opened, from recorded volume at each price. Candles without recorded prices are blank and add nothing, so after such a gap the lines describe the recorded trades only.',
  inputs: [
    { ...inp.colors(['theme:up', 'theme:down', 'theme:line1']), labels: ['Buyers', 'Sellers', 'Both'] },
    inp.width(), inp.bool('showBoth', 'Average of both sides', false),
  ],
  compute({ bars, inputs, tick, symbol, chartTf }) {
    const r = emptyResult(), n = bars.length, flow = recordedFlow(bars, symbol), buy = nan(n), sell = nan(n), both = nan(n);
    const sessions = anchoredPeriods(bars, 'session', symbol, barStep(bars, chartTf)), breaks = sessions.map(p => p.first);
    let partial = false;
    for (const p of sessions) {
      if (!p.startKnown) continue;
      let bv = 0, sv = 0, bp = 0, sp = 0;
      partial = false;
      for (let i = p.first; i <= p.last; i++) {
        if (i === p.mixedAt) continue;
        if (!rowsComplete(bars[i], flow, i)) { if (bars[i].v !== 0) partial = true; continue; }
        const s = rowSums(bars[i].fp);
        bv += s.buy; sv += s.sell; bp += s.buyPt; sp += s.sellPt;
        if (bv > 0) buy[i] = bp / bv * tick;
        if (sv > 0) sell[i] = sp / sv * tick;
        both[i] = (bp + sp) / (bv + sv) * tick;
      }
    }
    const plots = [line('buy', 'Buyers\' average', buy, pick(inputs.colors, 0), inputs.width, { breaks }), line('sell', 'Sellers\' average', sell, pick(inputs.colors, 1), inputs.width, { breaks })];
    if (inputs.showBoth) plots.push(line('both', 'Average of both', both, pick(inputs.colors, 2), inputs.width, { breaks }));
    if (both.some(Number.isFinite)) r.plots.push(...plots);
    const open = !sessions.length || sessions.at(-1).startKnown;
    explain(r, flow, { need: 1, note: !open ? 'Session open not loaded · scroll back to load it' : partial ? 'Recorded trades only: part of this session has none' : '' });
    if (flow.count && !r.plots.length) r.reason = open ? { kind: 'needs-trades', text: 'No recorded prices', detail: 'These candles have no recorded volume at each price.' } : { kind: 'history', text: 'Session open not loaded', detail: 'Scroll back until the session open is loaded.' };
    if (flow.count && !r.plots.length) r.status = r.reason.text;
    return r;
  },
};

// ------------------------------------------------------------------ Alerts from recorded flow
//
// Both studies below mark their events on the chart and also return them as `alerts`:
//   { key, kind, i, t, price, side, text }
// `key` stays the same on every run, so a host can deliver each event once. Events exist for closed bars only.

/**
 * Value area of `count` row volumes in price order: indexes [poc, low, high]. The rule of `valueArea` in
 * chart/orderflow.js, which cannot be imported here because it brings the live feed with it; a test compares them.
 */
export function areaOf(volume, count = volume.length, fraction = 0.7) {
  let total = 0, p = 0;
  for (let i = 0; i < count; i++) { total += volume[i]; if (volume[i] > volume[p]) p = i; }
  let a = p, z = p, acc = volume[p];
  while (acc < fraction * total && (a > 0 || z < count - 1)) {
    const below = a > 0 ? volume[a - 1] : -1, above = z < count - 1 ? volume[z + 1] : -1;
    if (below >= above) { a--; acc += below; } else { z++; acc += above; }
  }
  return [p, a, z];
}

const sessionCache = new WeakMap();
/** POC and value area of one finished session's recorded volume; null unless every traded bar has its price rows. */
function sessionLevels(bars, period, flow, step) {
  const hit = sessionCache.get(bars[period.first]), rows = new Map(), read = bars.slice(period.first, period.last + 1);
  const same = (b, k) => b.fp === hit.fps[k] && Object.is(flow.total[period.first + k], hit.totals[k]) && !flow.gap[period.first + k];
  if (hit && hit.step === step && hit.fps.length === read.length && read.every(same)) return hit.value;
  for (let i = period.first; i <= period.last; i++) {
    if (flow.gap[i]) return null;
    if (!(flow.total[i] > 0)) continue;
    if (!rowsComplete(bars[i], flow, i)) return null;
    for (const [pt, sell, buy] of bars[i].fp) {
      const key = Math.floor(pt / step) * step, v = rows.get(key);
      if (v) { v[1] += sell; v[2] += buy; } else rows.set(key, [key, sell, buy]);
    }
  }
  const list = [...rows.values()].sort((a, b) => a[0] - b[0]);
  if (!list.length) return null;
  const [p, a, z] = areaOf(list.map(x => x[1] + x[2])), value = { poc: list[p][0], val: list[a][0], vah: list[z][0] };
  sessionCache.set(bars[period.first], { step, value, fps: read.map(b => b.fp), totals: flow.total.slice(period.first, period.last + 1) });
  return value;
}
const LEVELS = [['poc', 'POC'], ['vah', 'VAH'], ['val', 'VAL']];
/** Price of a level given as a row key: the middle of the POC row, the outer edges of the value area. */
const levelPrice = (va, id, step, tick) => (va[id] + (id === 'poc' ? (step - 1) / 2 : id === 'vah' ? step - 1 : 0)) * tick;

/** +1 when the close reaches `level` from below, -1 from above, else 0. Leaving the level again is not a crossing. */
export const crossing = (before, close, level) => (before < level && close >= level ? 1 : before > level && close <= level ? -1 : 0);

export const profileLevelAlerts = {
  id: 'profilelevelalerts', title: 'Profile Level Alerts', group: 'Order Flow', position: 'overlay', needs: ['bars', 'footprint'], intervals: { max: 14400 },
  description: 'The previous session\'s point of control and 70% value area, from its recorded volume at each price, with a mark when a candle closes across one. Levels appear only when that whole session is loaded and every traded candle in it has recorded prices. Marks are on the chart only; they do not play a sound yet.',
  inputs: [
    { ...inp.colors(['theme:line2', 'theme:line1', 'theme:line1', 'theme:up', 'theme:down']), labels: ['POC', 'VAH', 'VAL', 'Crossed up', 'Crossed down'] },
    inp.width(), inp.bool('usePoc', 'POC', true), inp.bool('useVah', 'VAH', true), inp.bool('useVal', 'VAL', true),
    inp.bool('once', 'First crossing in a session only', true),
    inp.num('rowTicks', 'Price row size (ticks, 0 = as footprint)', 0, { min: 0, max: 1000, step: 1 }),
  ],
  compute({ bars, inputs, tick, symbol, chartTf, asOf, footprintRowTicks }) {
    const r = emptyResult(), n = bars.length, flow = recordedFlow(bars, symbol), step = rowTicksOf(inputs.rowTicks, footprintRowTicks, symbol);
    const used = LEVELS.filter(([id]) => inputs['use' + id[0].toUpperCase() + id.slice(1)]), series = Object.fromEntries(used.map(([id]) => [id, nan(n)]));
    const sessions = anchoredPeriods(bars, 'session', symbol, barStep(bars, chartTf)), end = closedBars(bars, chartTf, asOf);
    let known = false, any = false;
    r.alerts = [];
    sessions.forEach((p, k) => {
      const prior = sessions[k - 1], va = prior?.whole ? sessionLevels(bars, prior, flow, step) : null;
      known = !!va;
      if (!va) return;
      any = true;
      for (const [id, name] of used) {
        const level = levelPrice(va, id, step, tick), title = `Previous ${name}`;
        series[id].fill(level, p.first, p.last + 1);
        for (let i = p.first; i <= p.last && i < end; i++) {
          const side = crossing(i > p.first ? bars[i - 1].c : bars[i].o, bars[i].c, level);
          if (!side) continue;
          const b = bars[i], text = `${title} ${fmtPrice(level, tick)} crossed ${side > 0 ? 'up' : 'down'}`;
          r.alerts.push({ key: `profile:${symbol}:${b.t}:${id}`, kind: 'profile-level', i, t: b.t, price: level, side, text });
          r.shapes.push({ kind: side > 0 ? 'triangle-up' : 'triangle-down', i, t: b.t, price: side > 0 ? b.l : b.h, position: side > 0 ? 'below' : 'above', size: 8, color: pick(inputs.colors, side > 0 ? 3 : 4), tooltip: `${text}\nClose ${fmtPrice(b.c, tick)}` });
          if (inputs.once) break;
        }
      }
    });
    const breaks = sessions.map(p => p.first);
    if (any) used.forEach(([id, name]) => r.plots.push({ ...line(id, `Previous ${name}`, series[id], pick(inputs.colors, LEVELS.findIndex(l => l[0] === id)), inputs.width, { breaks }), type: 'step', dash: id !== 'poc' }));
    explain(r, flow, { need: 1, note: known ? '' : 'Previous session not fully recorded' });
    if (flow.count && !any) r.reason = { kind: 'history', text: 'Previous session not complete', detail: 'It needs the whole previous session loaded, with recorded volume at each price. Scroll back to load more.' };
    return r;
  },
};

export const footprintAlerts = {
  id: 'footprintalerts', title: 'Footprint Alerts', group: 'Order Flow', position: 'overlay', needs: ['bars', 'footprint'], titleInputs: ['stack'],
  description: 'Marks closed candles whose footprint holds a stack of diagonal imbalances, by the same rule the footprint draws with, or one price row with unusually heavy volume against the heaviest rows of earlier candles. Marks are on the chart only; they do not play a sound yet.',
  inputs: [
    { ...inp.colors(['theme:up', 'theme:down', 'theme:warn']), labels: ['Buy stack', 'Sell stack', 'Heavy price'] },
    inp.bool('useStacks', 'Stacked imbalances', true), inp.bool('useHeavy', 'Heavy price rows', true),
    ...imbalanceInputs(), lookbackInput(), quantileInput(98, 'Heavy: larger than this % of them'),
  ],
  compute({ bars, inputs, tick, symbol, chartTf, asOf, footprintRowTicks }) {
    const r = emptyResult(), flow = recordedFlow(bars, symbol), step = rowTicksOf(inputs.rowTicks, footprintRowTicks, symbol);
    const read = bars.map((b, i) => (hasRows(b, flow, i) ? stacksOf(b.fp, step, inputs.ratio, inputs.minimum) : null));
    const heavy = Float64Array.from(read, x => (x ? x.heavy[1] + x.heavy[2] : NaN)), threshold = priorQuantile(heavy, inputs.lookback, inputs.percentile / 100);
    r.alerts = [];
    const add = (i, kind, side, price, shape, color, text) => {
      r.alerts.push({ key: `footprint:${symbol}:${bars[i].t}:${kind}:${side}`, kind, i, t: bars[i].t, price, side, text });
      r.shapes.push({ kind: shape, i, t: bars[i].t, price, size: 10, color: alpha(color, 35), stroke: color, tooltip: text + est(flow) });
    };
    for (let i = 0, end = closedBars(bars, chartTf, asOf); i < end; i++) {
      const x = read[i]; if (!x) continue;
      if (inputs.useStacks) for (const [name, side] of [['buy', 1], ['sell', -1]]) {
        const s = x[name];
        if (s?.count >= inputs.stack) add(i, 'stacked-imbalance', side, (s.low + s.high + step - 1) / 2 * tick, 'square', pick(inputs.colors, side > 0 ? 0 : 1), `${s.count} stacked ${name} imbalances, ${fmtPrice(s.low * tick, tick)} to ${fmtPrice((s.high + step - 1) * tick, tick)}`);
      }
      if (inputs.useHeavy && heavy[i] > threshold[i]) {
        const [key, sell, buy] = x.heavy, price = (key + (step - 1) / 2) * tick;
        add(i, 'heavy-price', Math.sign(buy - sell), price, 'circle', pick(inputs.colors, 2), `${fmtSize(heavy[i])} traded at ${fmtPrice(price, tick)}, delta ${signed(buy - sell)}`);
      }
    }
    explain(r, flow, { need: 1, empty: 'No footprint event was found in the loaded candles.' });
    if (flow.count && !read.some(Boolean)) { r.reason = { kind: 'needs-trades', text: 'No recorded prices', detail: 'These candles have no recorded volume at each price.' }; r.status = r.reason.text; }
    return r;
  },
};

// ------------------------------------------------------------------ Day type

const OUTER = 0.25; // a close in the outer quarter of the day's range counts as being at that end
/**
 * The day so far, from its initial balance (ibHigh / ibLow), high, low and latest close.
 * A side counts as broken when price went more than `minBreak` of the balance beyond it.
 * `usual` is the median initial balance of earlier sessions, or NaN when too few are known.
 */
export function classifyDay({ ibHigh, ibLow, high, low, close, usual = NaN, minBreak = 0.1 }) {
  const ib = ibHigh - ibLow;
  if (!(ib > 0)) return null;
  const up = (high - ibHigh) / ib, down = (ibLow - low) / ib, at = (close - low) / (high - low);
  const end = at >= 1 - OUTER ? 1 : at <= OUTER ? -1 : 0;
  const result = (id, name, side = 0) => ({ id: id + (side > 0 ? '+' : side < 0 ? '-' : ''), name, side, up, down, ib });
  if (up > minBreak && down > minBreak) return end ? result('neutral-extreme', `Neutral, closing ${end > 0 ? 'high' : 'low'}`, end) : result('neutral', 'Neutral');
  const side = up > minBreak ? 1 : down > minBreak ? -1 : 0;
  if (side) return Math.max(up, down) >= 1 && end === side ? result('trend', `Trend ${side > 0 ? 'up' : 'down'}`, side) : result('variation', `Normal variation ${side > 0 ? 'up' : 'down'}`, side);
  if (!Number.isFinite(usual)) return result('inside', 'Inside opening range');
  return ib < 0.6 * usual ? result('nontrend', 'Non-trend') : result('normal', 'Normal');
}

export const dayType = {
  id: 'daytype', title: 'Day Type', group: 'Market Profile', position: 'overlay', needs: ['bars', 'entryMinutes'], titleInputs: ['minutes'], intervals: { max: 1800 },
  description: 'Names the day so far by how price has moved beyond its opening range (initial balance): normal, normal variation, trend, neutral or non-trend. Each label marks the first candle that closed with that type, so earlier labels stay as they were. It uses recorded prices only, not order flow. A narrow opening range is judged against earlier sessions on the chart.',
  entryMinutes: sessionHistory({ minutes: true }),
  inputs: [
    { ...inp.colors(['theme:line2', 'theme:up', 'theme:down', 'theme:muted']), labels: ['Opening range', 'Up', 'Down', 'No side'] },
    inp.width(),
    inp.num('minutes', 'Opening minutes', 60, { min: 5, max: 240, step: 5 }),
    inp.num('minBreak', 'Smallest break (share of opening range)', 0.1, { min: 0, max: 1, step: 0.05 }),
    inp.bool('rthOnly', 'Regular session only', true),
    inp.bool('showLabels', 'Show labels', true), inp.bool('showTable', 'Show the current reading', true),
  ],
  compute({ bars, inputs, tick, symbol, chartTf, asOf, entryMinutes: history }) {
    const r = emptyResult(), n = bars.length, high = nan(n), low = nan(n), step = barStep(bars, chartTf), layout = barOpens(bars, step, symbol);
    const sessions = anchoredPeriods(bars, 'session', symbol, step, layout), end = closedBars(bars, chartTf, asOf), meta = symbolMeta(symbol) || { root: /^GC/.test(symbol || '') ? 'GC' : symbol };
    const balances = [];
    let known = true, now = null;
    for (const p of sessions) {
      const range = sessionProfileRange(p.t, meta, inputs.rthOnly), stop = range.start + inputs.minutes * 60000, seen = new Set();
      const found = fillWindow({ bars, layout, step, period: p, from: range.start, to: stop, minutes: history?.minutes?.get(range.sessionStart), high, low });
      known = found.range || bars[p.last].t + step <= range.start;
      const sorted = [...balances].sort((a, b) => a - b), usual = sorted.length >= 3 ? sorted[(sorted.length - 1) >> 1] : NaN;
      let top = -Infinity, bottom = Infinity, balance = NaN;
      now = null;
      for (let i = p.first; i <= p.last; i++) {
        const b = bars[i];
        if (layout.opens[i] >= range.end) { high[i] = low[i] = NaN; now = null; continue; }
        if (!Number.isFinite(high[i]) || b.t + step < stop) continue;
        balance = high[i] - low[i];
        top = Math.max(top, high[i]); bottom = Math.min(bottom, low[i]);
        if (b.t + step > stop) { top = Math.max(top, b.h); bottom = Math.min(bottom, b.l); }
        now = classifyDay({ ibHigh: high[i], ibLow: low[i], high: top, low: bottom, close: b.c, usual, minBreak: inputs.minBreak });
        if (!now || i >= end || seen.has(now.id)) continue;
        seen.add(now.id);
        if (inputs.showLabels) r.shapes.push({
          kind: 'label', i, t: b.t, price: now.side < 0 ? b.l : b.h, position: now.side < 0 ? 'below' : 'above', text: now.name, textSize: 10, color: pick(inputs.colors, now.side > 0 ? 1 : now.side < 0 ? 2 : 3),
          tooltip: `${now.name}, as of this candle\nOpening range ${fmtPrice(now.ib, tick)}\nBeyond it: ${Math.max(0, now.up).toFixed(1)}× up, ${Math.max(0, now.down).toFixed(1)}× down`,
        });
      }
      if (balance > 0) balances.push(balance);
    }
    const breaks = sessions.map(p => p.first), some = high.some(Number.isFinite);
    if (some) r.plots.push(line('high', 'Opening range high', high, pick(inputs.colors, 0), inputs.width, { breaks }), line('low', 'Opening range low', low, pick(inputs.colors, 0), inputs.width, { breaks }));
    if (now && inputs.showTable) r.table = { position: 'top_right', rows: [['Day type so far', now.name], ['Opening range', fmtPrice(now.ib, tick)], ['Beyond it, up', `${Math.max(0, now.up).toFixed(1)}×`], ['Beyond it, down', `${Math.max(0, now.down).toFixed(1)}×`]] };
    if (!known) r.status = history?.loading ? 'Loading 1-minute history' : 'Opening minutes not available';
    if (!some) {
      r.reason = history?.loading ? { kind: 'loading', text: 'Loading 1-minute history' } : { kind: 'history', text: 'Opening range not available', detail: 'The opening minutes of these sessions are not loaded. Scroll back to load more.' };
      r.status ||= r.reason.text;
    }
    return r;
  },
};

// ------------------------------------------------------------------ Sliding profile

/**
 * POC and value area (row keys, in ticks) of the last `length` bars at every bar, from recorded volume at each price.
 * NaN while the window is short or holds a traded bar without its price rows. Same value-area rule as the chart.
 * `known` holds the results of an earlier run for its first `from` bars; only the bars after them are worked out.
 */
export function slidingLevels(bars, flow, length, step, fraction = 0.7, known = null, from = 0) {
  const n = bars.length, poc = nan(n), vah = nan(n), val = nan(n), begin = Math.max(0, from - length + 1), lo = new Int32Array(n), hi = new Int32Array(n), state = new Uint8Array(n);
  if (from) for (const [now, before] of [[poc, known.poc], [vah, known.vah], [val, known.val]]) now.set(before.subarray(0, from));
  let min = Infinity, max = -Infinity;
  for (let i = begin; i < n; i++) { // state: 0 unknown, 1 nothing traded, 2 has rows
    if (flow.total[i] > 0 ? !rowsComplete(bars[i], flow, i) : flow.gap[i]) continue;
    state[i] = flow.total[i] > 0 ? 2 : 1;
    if (state[i] < 2) continue;
    let a = Infinity, z = -Infinity;
    for (const [pt] of bars[i].fp) { const k = Math.floor(pt / step); if (k < a) a = k; if (k > z) z = k; }
    lo[i] = a; hi[i] = z; min = Math.min(min, a); max = Math.max(max, z);
  }
  if (min > max) return { poc, vah, val, rows: [] };
  const volume = new Float64Array(max - min + 1), users = new Int32Array(max - min + 1), keys = new Int32Array(max - min + 1), packed = new Float64Array(max - min + 1);
  const add = (i, sign) => {
    if (state[i] < 2) return;
    for (const [pt, sell, buy] of bars[i].fp) {
      const k = Math.floor(pt / step) - min;
      users[k] += sign; volume[k] = users[k] ? volume[k] + sign * (sell + buy) : 0; // exact zero again once a row is empty
    }
  };
  let unknown = 0, rows = [];
  for (let i = begin; i < n; i++) {
    add(i, 1); if (!state[i]) unknown++;
    if (i - length >= begin) { add(i - length, -1); if (!state[i - length]) unknown--; }
    if (i < from || i < length - 1 || unknown || state[i] < 2) continue; // a bar with no trades of its own stays blank
    let bottom = Infinity, top = -Infinity;
    for (let j = i - length + 1; j <= i; j++) if (state[j] === 2) { if (lo[j] < bottom) bottom = lo[j]; if (hi[j] > top) top = hi[j]; }
    let count = 0;
    for (let k = bottom - min; k <= top - min; k++) if (volume[k] > 0) { keys[count] = k; packed[count++] = volume[k]; }
    const [p, a, z] = areaOf(packed, count, fraction);
    poc[i] = (keys[p] + min) * step; vah[i] = (keys[z] + min) * step; val[i] = (keys[a] + min) * step;
    if (i === n - 1) rows = Array.from(keys.subarray(0, count), k => [(k + min) * step, volume[k]]);
  }
  return { poc, vah, val, rows };
}

const slidingCache = new WeakMap();
/** slidingLevels, continuing from the last run on the same bars: live updates only change the newest ones. */
function slidingLevelsLive(bars, flow, length, step, fraction) {
  const key = `${length}|${step}|${fraction}`, hit = slidingCache.get(bars);
  let from = 0;
  if (hit?.key === key) {
    const most = Math.min(bars.length, hit.rows.length) - 1; // the newest bar is always worked out again
    while (from < most && bars[from].fp === hit.rows[from] && Object.is(flow.total[from], hit.total[from]) && flow.gap[from] === hit.gap[from]) from++;
  }
  const levels = slidingLevels(bars, flow, length, step, fraction, hit?.levels, from);
  slidingCache.set(bars, { key, rows: bars.map(b => b.fp), total: flow.total, gap: flow.gap, levels });
  return levels;
}

export const slidingProfile = {
  id: 'slidingprofile', title: 'Sliding Profile', group: 'Volume Profile', position: 'overlay', needs: ['bars', 'footprint'], titleInputs: ['length'],
  description: 'Point of control and value area of the last N candles, worked out again at every candle from recorded volume at each price. The lines keep the value each candle closed with. The profile drawn at the start of the window is the newest window only, so it moves on with each candle. A window that contains a candle without recorded trades is blank.',
  inputs: [
    { ...inp.colors(['theme:line2', 'theme:line1', 'theme:muted']), labels: ['POC', 'Value area', 'Profile'] },
    inp.width(),
    inp.num('length', 'Candles in the window', 60, { min: 2, max: 1000, step: 1 }),
    inp.num('valueArea', 'Value area (%)', 70, { min: 10, max: 99, step: 1 }),
    inp.num('rowTicks', 'Price row size (ticks, 0 = as footprint)', 0, { min: 0, max: 1000, step: 1 }),
    inp.bool('showProfile', 'Show the newest profile', true), inp.num('opacity', 'Profile opacity', 25, { min: 5, max: 90, step: 5 }),
  ],
  compute({ bars, inputs, tick, symbol, footprintRowTicks }) {
    const r = emptyResult(), n = bars.length, flow = recordedFlow(bars, symbol), step = rowTicksOf(inputs.rowTicks, footprintRowTicks, symbol);
    const { poc, vah, val, rows } = slidingLevelsLive(bars, flow, inputs.length, step, inputs.valueArea / 100);
    const price = (keys, offset) => keys.map(k => (k + offset) * tick), [c0, c1, c2] = [0, 1, 2].map(k => pick(inputs.colors, k));
    const some = poc.some(Number.isFinite);
    if (some) r.plots.push(line('poc', 'Sliding POC', price(poc, (step - 1) / 2), c0, inputs.width + 0.5), line('vah', 'Sliding VAH', price(vah, step - 1), c1, inputs.width), line('val', 'Sliding VAL', price(val, 0), c1, inputs.width));
    if (inputs.showProfile && rows.length) {
      const first = n - inputs.length, wide = Math.max(1, Math.floor(inputs.length * 0.4)), most = Math.max(...rows.map(x => x[1])), last = n - 1;
      for (const [key, volume] of rows) {
        const inside = key >= val[last] && key <= vah[last], color = key === poc[last] ? c0 : inside ? c1 : c2;
        r.shapes.push({ kind: 'rect', t: bars[first].t, t2: bars[first + Math.round((wide - 1) * volume / most)].t, price: (key - 0.5) * tick, price2: (key + step - 0.5) * tick, color: alpha(color, inputs.opacity) });
      }
    }
    explain(r, flow, { need: inputs.length });
    if (flow.count >= inputs.length && !some) { r.reason = { kind: 'needs-trades', text: 'No complete window', detail: `It needs ${inputs.length} candles in a row with recorded volume at each price.` }; r.status = r.reason.text; }
    return r;
  },
};

export const flowExtraIndicators = [
  absorption, cvdDivergence, deltaBubbles, maxDeltaMomentum, flowSignals, flowVwap, profileLevelAlerts, footprintAlerts, dayType, slidingProfile,
];
