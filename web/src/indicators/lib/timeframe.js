import { MergedBar } from '../../data/intervals/bars.js';
import { barTime } from '../../util.js';
import { emptyResult, inp } from './common.js';

const frames = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '2h': 7200, '4h': 14400, '1D': 86400 };

export function calculationFrame(inputs, chartTf) {
  return frames[inputs?.timeframe] || chartTf;
}

export function withTimeframe(def) {
  return {
    ...def,
    inputs: [...def.inputs,
      inp.select('timeframe', 'Calculation timeframe', 'Chart', ['Chart', ...Object.keys(frames)], 'Calculation'),
      inp.bool('waitForClose', 'Wait for timeframe close', true, 'Calculation')],
    compute(ctx) {
      const tf = frames[ctx.inputs.timeframe];
      // Keep wrapper settings out of the study's own renderer options.
      if (def.needs?.includes('sessionBars')) {
        const { timeframe, waitForClose, ...inputs } = ctx.inputs;
        ctx = { ...ctx, inputs };
      }
      if (!tf || tf === ctx.chartTf || !ctx.bars.length) return def.compute(ctx);
      if (!ctx.chartTf || tf < ctx.chartTf || tf % ctx.chartTf !== 0) {
        return { ...emptyResult(), status: 'Choose a timeframe that is a multiple of the chart interval' };
      }
      return computeHigherTimeframe(def, ctx, tf);
    },
  };
}

function computeHigherTimeframe(def, ctx, tf) {
  const { bars, chartTf, symbol, inputs } = ctx;
  const interval = tf * 1000, step = chartTf * 1000;
  const source = [], firstVisible = [], indices = new Int32Array(bars.length).fill(-1);
  const firstBucket = barTime(bars[0].t, tf, symbol);
  let bucket, current;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const start = barTime(b.t, tf, symbol);
    // A history page can start inside a candle. Its opening price and range are unknown.
    if (start === firstBucket && bars[0].t !== start) continue;
    if (bucket !== start) {
      bucket = start;
      current = [];
      source.push(current);
    }
    current.push(b);
    const last = i === bars.length - 1;
    const observedThrough = last ? Math.min(b.t + step, ctx.asOf ?? b.t) : b.t + step;
    const closed = observedThrough >= start + interval;
    const index = source.length - (closed || (last && !inputs.waitForClose) ? 1 : 2);
    indices[i] = index;
    if (index >= 0 && firstVisible[index] == null) firstVisible[index] = i;
  }
  // Do not let a forming candle influence confirmed shapes, pivots or last-value tables.
  // The cloud family projects into the margin relative to the last source slot.
  // Keep its trailing slot for offset math; indices still mask all forming values.
  const projected = ['ichimoku','cloud1020','cloudv1','cloudv2','cloudt5'].includes(def.id);
  if (!projected && source.length && firstVisible[source.length - 1] == null) source.pop();
  if (!source.length) return { ...emptyResult(), status: 'Waiting for a complete calculation interval' };
  for (let i = 0; i < source.length; i++) {
    const parts = source[i], bar = new MergedBar(barTime(parts[0].t, tf, symbol)).set(parts);
    bar.cvo = parts[0].cvo;
    bar.cvd = parts.at(-1).cvd;
    // Existing Cloud strategies were calibrated on aggregated OHLCV alone.
    const { t, o, h, l, c, v } = bar;
    source[i] = projected ? { t, o, h, l, c, v } : bar;
  }
  bucket = source.at(-1).t;
  const result = def.compute({ ...ctx, bars: source, chartTf: tf });
  const expand = (values) => Array.from(indices, i => i < 0 ? undefined : values[i]);
  const expandValues = (values) => Float64Array.from(indices, i => i < 0 ? NaN : values[i]);
  const last = bars.at(-1);
  // Only project into the chart's future margin, even on one-second charts.
  function future(values, ext) {
    const length = Math.min(5000, Math.ceil((bucket + interval * (1 + ext.length) - last.t) / step));
    return Array.from({ length }, (_, i) => {
      const after = Math.floor((last.t + (i + 2) * step - bucket) / interval) - 1;
      return after < 0 ? values.at(after - 1) : after === 0 ? values.at(-1) : ext[after - 1];
    });
  }
  for (const p of result.plots) {
    if (p.ext) p.ext = future(p.values, p.ext);
    if (p.extColors) p.extColors = future(p.colors, p.extColors);
    p.values = expandValues(p.values);
    if (p.colors) p.colors = expand(p.colors);
    if (p.widths) p.widths = expand(p.widths);
    if (p.breaks) p.breaks = p.breaks.map(k => firstVisible[k]).filter(i => i != null);
  }
  for (const f of result.fills) {
    if (f.extColors) f.extColors = future(f.colors, f.extColors);
    if (f.colors) f.colors = expand(f.colors);
  }
  for (const row of result.rows || []) {
    row.values = expand(row.values);
    if (row.colors) row.colors = expand(row.colors);
  }
  const byTime = new Map(source.map((bar, i) => [bar.t, firstVisible[i]]));
  result.shapes = result.shapes.flatMap(s => {
    const i = s.i == null ? byTime.get(s.t) : firstVisible[s.i];
    if (i == null) return [];
    const out = { ...s, t: bars[i].t };
    if (s.i != null) out.i = i;
    if (s.i2 != null || s.t2 != null) {
      // A confirmed line can extend through the current, still-forming source bar.
      const end = s.i2 === source.length - 1 && firstVisible[s.i2] == null ? bars.length - 1
        : s.i2 == null ? byTime.get(s.t2) : firstVisible[s.i2];
      if (end == null) return [];
      out.t2 = bars[end].t;
      if (s.i2 != null) out.i2 = end;
    }
    return [out];
  });
  return result;
}
