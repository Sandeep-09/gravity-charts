// Cumulative VWAP and its standard-deviation bands, used by the Anchored VWAP tool.
// Pure: projections are passed in, so the maths can be tested without a chart.

export function vwapModel(bars) {
  const value = [], sd = [];
  let pv = 0, pv2 = 0, v = 0;
  for (const b of bars || []) {
    const typical = (b.h + b.l + b.c) / 3;
    const vol = Math.max(0, +b.v || 0);
    pv += typical * vol; pv2 += typical * typical * vol; v += vol;
    const vw = v > 0 ? pv / v : typical;
    value.push(vw);
    sd.push(v > 0 ? Math.sqrt(Math.max(0, pv2 / v - vw * vw)) : 0);
  }
  return { value, sd, volume: v };
}

// pixel series for the chart: { points, sd } where sd[i] is the σ band offset in pixels
export function vwapPoints(bars, xAtTime, yAtPrice) {
  const model = vwapModel(bars);
  const points = [], sd = [];
  (bars || []).forEach((b, i) => {
    const x = xAtTime(b.t + 1);
    points.push([x, yAtPrice(model.value[i])]);
    const up = yAtPrice(model.value[i] + model.sd[i]);
    const base = yAtPrice(model.value[i]);
    sd.push(Math.abs(base - up));
  });
  return { points, sd, model };
}

// rows inside a price window, with totals, for a fixed-range profile layout
export function profileRows(rows, maxRows = 400) {
  const list = (rows || []).filter(r => Array.isArray(r) && r.length >= 3);
  if (list.length <= maxRows) return list;
  const step = list.length / maxRows, out = [];
  for (let i = 0; i < maxRows; i++) {
    const a = Math.floor(i * step), b = Math.max(a + 1, Math.floor((i + 1) * step));
    let sell = 0, buy = 0;
    for (let k = a; k < b; k++) { sell += list[k][1]; buy += list[k][2]; }
    out.push([list[a][0], sell, buy]);
  }
  return out;
}
export function profileMax(rows) {
  let max = 1;
  for (const [, s, b] of rows || []) max = Math.max(max, (s || 0) + (b || 0));
  return max;
}
