// Text formatting for labels drawn by indicators.

/** Decimals implied by a tick size (0.25 -> 2, 0.1 -> 1, 1 -> 0). */
export function tickDecimals(tick) {
  if (!(tick > 0)) return 2;
  for (let d = 0; d <= 8; d++) {
    const s = tick * 10 ** d;
    if (Math.abs(s - Math.round(s)) < 1e-9) return d;
  }
  return 8;
}

export const fmtPrice = (x, tick) => (Number.isFinite(x) ? x.toFixed(tickDecimals(tick)) : "");

/** 1.23K / 4.56M / 7.89B with `digits` decimals, plain below 1000. */
export function fmtSi(v, digits = 2, plainDigits = digits) {
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(digits) + "B";
  if (a >= 1e6) return (v / 1e6).toFixed(digits) + "M";
  if (a >= 1e3) return (v / 1e3).toFixed(digits) + "K";
  return v.toFixed(plainDigits);
}

/** Compact size: 1.2M, 1.2K, 432 (from 100), 57.3 (from 1), 0.45 below 1. */
export function fmtSize(v) {
  if (v >= 1e6) return `${Math.round(v / 1e5) / 10}M`;
  if (v >= 1e3) return `${Math.round(v / 100) / 10}K`;
  if (v >= 100) return `${Math.round(v)}`;
  if (v >= 1) return `${Math.round(v * 10) / 10}`;
  return v.toFixed(2);
}
