import { barTime } from '../../util.js';
import { emptyResult, inp } from './common.js';

const frames = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600 };

export function withTimeframe(def) {
  return {
    ...def,
    inputs: [...def.inputs,
      inp.select('timeframe', 'Calculation timeframe', 'Chart', ['Chart', ...Object.keys(frames)], 'Calculation'),
      inp.bool('waitForClose', 'Wait for timeframe close', true, 'Calculation')],
    compute(ctx) {
      const tf = frames[ctx.inputs.timeframe];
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
      current = { t: start, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v };
      source.push(current);
    } else {
      current.h = Math.max(current.h, b.h);
      current.l = Math.min(current.l, b.l);
      current.c = b.c;
      current.v += b.v;
    }
    const last = i === bars.length - 1;
    const observedThrough = last ? Math.min(b.t + step, ctx.asOf ?? b.t) : b.t + step;
    const closed = observedThrough >= start + interval;
    const index = source.length - (closed || (last && !inputs.waitForClose) ? 1 : 2);
    indices[i] = index;
    if (index >= 0 && firstVisible[index] == null) firstVisible[index] = i;
  }
  if (!source.length) return emptyResult();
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
  result.shapes = result.shapes.filter(s => firstVisible[s.i] != null).map(s => {
    const i = firstVisible[s.i];
    return { ...s, i, t: bars[i].t };
  });
  return result;
}
