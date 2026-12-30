// Price-only chart types built from closed bars: line break, Kagi, point and figure. Pure functions.
// Every result keeps the index of the bar that caused it, so it can be drawn on the chart's time axis.
import { nextBarTime } from '../../util.js';

const EPS = 1e-9;
const usable = b => b && Number.isFinite(b.c);

/** How many leading bars are finished: the last one counts only once its time is up. */
export function closedCount(bars, tf, root, now) {
  const n = bars.length;
  return n && nextBarTime(bars[n - 1].t, tf, root) > now ? n - 1 : n;
}

/** 1, 2 or 5 times a power of ten, at or above v, and never below one tick. */
export function niceSize(v, tick = 0) {
  if (!(v > 0)) return tick || 1;
  const pow = 10 ** Math.floor(Math.log10(v) + EPS);
  const nice = [1, 2, 5, 10].map(m => m * pow).find(x => x >= v * (1 - EPS));
  return tick > 0 ? Math.max(1, Math.round(nice / tick)) * tick : nice;
}
/** Average true range over the last `period` bars before `end`. */
export function averageRange(bars, end = bars.length, period = 14) {
  let sum = 0, n = 0;
  for (let i = Math.max(0, end - period); i < end; i++) {
    const b = bars[i], prev = i ? bars[i - 1].c : b.o;
    const r = Math.max(b.h, prev) - Math.min(b.l, prev);
    if (Number.isFinite(r)) { sum += r; n++; }
  }
  return n ? sum / n : 0;
}

/**
 * Line break. A close beyond the last line extends the trend with a new line; a close beyond the extreme of the
 * last `lines` lines reverses it, starting from the open of the last line.
 * Returns [{ i0, i, o, c, up }]: i is the bar that completed the line, i0 the first bar after the previous line.
 */
export function lineBreak(bars, { lines = 3, end = bars.length } = {}) {
  const out = [], depth = Math.max(1, Math.round(lines));
  let start = null;
  for (let i = 0; i < end; i++) {
    if (!usable(bars[i])) continue;
    const c = bars[i].c, last = out.at(-1);
    if (start == null) { start = c; continue; }
    const recent = last ? out.slice(-depth) : null;
    const hi = last ? Math.max(...recent.map(l => Math.max(l.o, l.c))) : start;
    const lo = last ? Math.min(...recent.map(l => Math.min(l.o, l.c))) : start;
    if (c <= hi && c >= lo) continue;
    const up = c > hi;
    const o = !last ? start : last.up === up ? last.c : last.o;
    out.push({ i0: last ? last.i + 1 : 0, i, o, c, up });
  }
  return out;
}

/**
 * Kagi. The line follows the close and turns only after a move of `reversal` (or `percent` of the extreme)
 * against it. It becomes thick when it passes the previous high turn and thin when it passes the previous low turn.
 * Returns [{ i, up, from, to, parts: [{ from, to, thick }] }]; i is the bar of the line's extreme.
 */
export function kagi(bars, { reversal = 0, percent = 0, end = bars.length } = {}) {
  const lines = [];
  let start = null, line = null;
  const needs = p => percent > 0 ? Math.abs(p) * percent / 100 : reversal;
  if (!(percent > 0) && !(reversal > 0)) return lines;
  for (let i = 0; i < end; i++) {
    if (!usable(bars[i])) continue;
    const c = bars[i].c;
    if (start == null) { start = c; continue; }
    if (!line) {
      if (Math.abs(c - start) >= needs(start) - EPS) lines.push(line = { i, up: c > start, from: start, to: c });
      continue;
    }
    if (line.up ? c > line.to : c < line.to) { line.to = c; line.i = i; }
    else if (Math.abs(c - line.to) >= needs(line.to) - EPS && c !== line.to) lines.push(line = { i, up: !line.up, from: line.to, to: c });
  }
  let thick = lines[0]?.up ?? true;
  lines.forEach((l, k) => {
    // the previous line began at the last turn on this side: a shoulder when rising, a waist when falling
    const turn = k ? lines[k - 1].from : null;
    const flips = turn != null && l.up !== thick && (l.up ? l.to > turn : l.to < turn);
    l.parts = flips ? [{ from: l.from, to: turn, thick }, { from: turn, to: l.to, thick: !thick }].filter(s => s.from !== s.to) : [{ from: l.from, to: l.to, thick }];
    if (flips) thick = !thick;
  });
  return lines;
}

/**
 * Point and figure. Boxes sit on a fixed grid of `box`; a column turns after `reversal` boxes.
 * method 'close' uses closes; 'hl' uses the high and low, extension first.
 * Returns [{ up, lo, hi, i0, i }] with lo and hi as whole box numbers (price = number × box).
 */
export function pointFigure(bars, { box, reversal = 3, method = 'close', end = bars.length } = {}) {
  const cols = [];
  if (!(box > 0)) return cols;
  const floor = p => Math.floor(p / box + 1e-7), ceil = p => Math.ceil(p / box - 1e-7), turn = Math.max(1, Math.round(reversal));
  let start = null, col = null;
  for (let i = 0; i < end; i++) {
    const b = bars[i];
    if (!usable(b)) continue;
    const top = floor(method === 'hl' ? b.h : b.c), bottom = ceil(method === 'hl' ? b.l : b.c);
    if (start == null) { start = b.c; if (method !== 'hl') continue; }
    if (!col) {
      const up = floor(start) + 1, down = ceil(start) - 1;
      if (top >= up) cols.push(col = { up: true, lo: up, hi: top, i0: 0, i });
      else if (bottom <= down) cols.push(col = { up: false, lo: bottom, hi: down, i0: 0, i });
      continue;
    }
    if (col.up) {
      if (top > col.hi) { col.hi = top; col.i = i; }
      else if (bottom <= col.hi - turn) cols.push(col = { up: false, lo: bottom, hi: col.hi - 1, i0: i, i });
    } else if (bottom < col.lo) { col.lo = bottom; col.i = i; }
    else if (top >= col.lo + turn) cols.push(col = { up: true, lo: col.lo + 1, hi: top, i0: i, i });
  }
  return cols;
}
