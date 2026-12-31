// Pure bar arithmetic shared by the series in hub.js and data/intervals/.

/** Footprint rows of a bar (sorted [pt, sell, buy]). */
export function fpRows(b) {
  if (b.fpm && b.fpDirty) {
    b.fp = [...b.fpm.entries()].sort((x, y) => x[0] - y[0]).map(([p, v]) => [p, v[0], v[1]]);
    b.fpDirty = false;
  }
  return b.fp || [];
}

/**
 * Session cumulative volume delta, written to bars[from..] as cvo (open) and cvd (close).
 *  - `sessionOf(t)` names the session of a bar; `openLoaded` says whether the first bar's session is loaded
 *    from its open. Until it is, that session's total is unknown and stays NaN.
 *  - A bar without recorded flow is NaN itself, and the total carries on after it.
 */
export function sessionDelta(bars, from, sessionOf, openLoaded) {
  from = Math.max(0, from);
  if (from >= bars.length) return;
  const noFlow = (b) => b.flowCoverage === 'unavailable';
  let session = sessionOf(bars[from].t), cum = 0, j = from - 1;
  while (j >= 0 && noFlow(bars[j]) && sessionOf(bars[j].t) === session) j--;
  if (j < 0) cum = openLoaded ? 0 : NaN;
  else if (sessionOf(bars[j].t) === session) cum = bars[j].cvd;
  for (let i = from; i < bars.length; i++) {
    const b = bars[i], s = sessionOf(b.t);
    if (s !== session) { session = s; cum = 0; }
    if (noFlow(b)) { b.cvo = NaN; b.cvd = NaN; continue; }
    b.cvo = cum; cum += b.bv - b.sv; b.cvd = cum;
  }
}

/** One longer bar from consecutive shorter ones. Its footprint is only merged when something reads it. */
export class MergedBar {
  constructor(t) { this.t = t; }
  set(parts) {
    const first = parts[0], last = parts[parts.length - 1];
    let h = -Infinity, l = Infinity, v = null, bv = null, sv = null, n = 0, coverage = first.flowCoverage;
    for (const b of parts) {
      if (b.h > h) h = b.h;
      if (b.l < l) l = b.l;
      if (b.v != null) v += b.v; // an index has no volume: its bars stay null
      if (b.bv != null) bv += b.bv;
      if (b.sv != null) sv += b.sv;
      n += b.n || 0;
      if (b.flowCoverage !== coverage) coverage = 'partial';
    }
    this.o = first.o; this.h = h; this.l = l; this.c = last.c;
    this.v = v; this.bv = bv; this.sv = sv; this.n = n;
    if (coverage !== undefined) this.flowCoverage = coverage;
    if (first.volumeAvailable === false) this.volumeAvailable = false;
    this.parts = parts; this.rows = null;
    return this;
  }
  get fp() {
    if (this.rows) return this.rows;
    if (this.parts.length === 1) return (this.rows = fpRows(this.parts[0]));
    const at = new Map();
    for (const b of this.parts) for (const [pt, sell, buy] of fpRows(b)) {
      const e = at.get(pt);
      if (e) { e[1] += sell; e[2] += buy; } else at.set(pt, [pt, sell, buy]);
    }
    return (this.rows = [...at.values()].sort((a, b) => a[0] - b[0]));
  }
}

/**
 * Rebuild `out` (longer bars) from `bars`, starting with the longer bar that holds time `since`.
 * Bars before it are kept as they are. Returns the index of the first rebuilt bar.
 */
export function mergeBars(out, bars, bucketOf, since = -Infinity) {
  const start = since === -Infinity ? since : bucketOf(since);
  let i = out.length; while (i > 0 && out[i - 1].t >= start) i--;
  let j = bars.length; while (j > 0 && bars[j - 1].t >= start) j--;
  const old = out.splice(i), kept = i;
  for (let k = 0; j < bars.length;) {
    const t = bucketOf(bars[j].t);
    let e = j + 1; while (e < bars.length && bucketOf(bars[e].t) === t) e++;
    while (k < old.length && old[k].t < t) k++;
    const bar = old[k]?.t === t ? old[k] : new MergedBar(t); // the same bar keeps its identity
    out.push(bar.set(bars.slice(j, e)));
    j = e;
  }
  return kept;
}
