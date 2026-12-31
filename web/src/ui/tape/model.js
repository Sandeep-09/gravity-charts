import { fmtHMS, isNseSymbol } from '../../util.js';

export function capabilities(meta) {
  const trades = meta.kind !== 'INDEX' && meta.volumeAvailable !== false && meta.root !== 'NIFTY_SPOT';
  const estimate = trades && (isNseSymbol(meta) || meta.exchange === 'NSE' || meta.orderFlow === 'estimate');
  return { trades, estimate, ids: trades && !estimate && meta.mbo?.orders?.mode !== 'unavailable' };
}

export function clock(ts, tz, millis) {
  return fmtHMS(ts, tz) + (millis ? '.' + String(ts % 1000).padStart(3, '0') : '');
}

// One stream per root. Replace the tail instead of mutating it so paused
// snapshots remain stable as more fills arrive in the same group.
export class Prints {
  constructor(root, mode, windowMs) {
    Object.assign(this, { root, mode, windowMs });
    this.rows = [];
  }

  push([t, price, size, side, id]) {
    if (!Number.isFinite(t) || !Number.isFinite(price) || !Number.isFinite(size) ||
        size <= 0 || (side !== 1 && side !== -1)) return;
    const agg = id == null || id === '' || String(id) === '0' ? null : String(id);
    const last = this.rows.at(-1);
    const join = last && t >= last.t && side === last.side && (
      (this.mode === 'time' && price === last.price && t - last.start <= this.windowMs) ||
      (this.mode === 'id' && agg && agg === last.agg)
    );
    const row = { root: this.root, t, start: t, price, size, side, agg, fills: 1, value: size * price };
    if (join) {
      row.start = last.start;
      row.size += last.size;
      row.value += last.value;
      row.fills += last.fills;
      if (this.mode === 'id') row.price = row.value / row.size;
      this.rows.pop();
    }
    this.rows.push(row);
    return { row, previousSize: join ? last.size : 0 };
  }
}

export function combine(streams, min) {
  const rows = [];
  for (const stream of streams) {
    for (let i = stream.rows.length - 1; i >= 0; i--) {
      const row = stream.rows[i];
      if (row.size >= min) rows.push(row);
    }
  }
  return rows.sort((a, b) => b.t - a.t);
}

// Counts of displayed prints avoid summing incompatible quantity units.
export function summary(rows, now) {
  let buys = 0, sells = 0;
  for (const row of rows) {
    if (row.t <= now - 5000) break;
    if (row.t > now) continue;
    if (row.side === 1) buys++;
    else sells++;
  }
  return { buys, sells, rate: (buys + sells) / 5 };
}

export const HEIGHT = 22;
export function visible(count, scroll, height) {
  const start = Math.max(0, Math.floor(scroll / HEIGHT) - 3);
  return [Math.min(count, start), Math.min(count, Math.ceil((scroll + height) / HEIGHT) + 3)];
}
