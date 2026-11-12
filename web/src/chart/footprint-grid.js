export function rowGroup(pixelsPerTick, fixedTicks = 0, minHeight = 12) {
  if (Number.isFinite(+fixedTicks) && +fixedTicks >= 1) return Math.min(1000, Math.round(+fixedTicks));
  return [1, 2, 4, 5, 10, 20, 25, 50, 100, 200].find(g => pixelsPerTick * g >= minHeight) || 200;
}
export function formatFootprintVolume(value, footer = false) {
  if (!Number.isFinite(value)) return '—';
  const a = Math.abs(value), compact = (x, digits) => String(Number(x.toFixed(digits)));
  if (a < 1000) return compact(value, footer || a < 10 ? 1 : 0);
  if (a < 1e6) return compact(value / 1000, footer ? 2 : a < 10000 ? 1 : 0) + 'K';
  return compact(value / 1e6, footer ? 2 : a < 10000000 ? 1 : 0) + 'M';
}
export function groupPriceRows(rows, ticks) {
  const map = new Map();
  for (const [pt, sell, buy] of rows) {
    const key = Math.floor(pt / ticks) * ticks;
    const v = map.get(key) || [0, 0]; v[0] += sell; v[1] += buy; map.set(key, v);
  }
  return [...map].sort((a, b) => a[0] - b[0]).map(([key, [sell, buy]]) => [key, sell, buy]);
}
