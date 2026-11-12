// Today's LVN zones (TD), the same rules as the MotiveWave "LVN Zones" study (local.lvn;LVN_ZONES,
// LvnZones.detect/scan) and touch_lab.today_zones:
//  - row size = average range of the prior 10 sessions (in ticks) / 250
//  - from 30 min after the 18:00 ET open, today's profile so far is scanned every 5 minutes
//  - a valley found in 3 scans in a row is locked for the session, unless price is inside it
// Locked zones never move or disappear, so each one is a single "new LVN" event.

export const LVN_TD = Object.freeze({
  compDays: 10, rowsPerDay: 250, smooth: 2, peakWindow: 20, depthPct: 60, pocPct: 40, edgePct: 15,
  minWidth: 2, startMin: 30, everyMin: 5, lockScans: 3,
});
// Maximum zone width in ticks, per root (as set on the MotiveWave charts).
export const LVN_MAXW = { NQ: 60, GC: 30 };

export function gauss(x, sig) {
  const r = sig * 3, k = [];
  for (let i = -r; i <= r; i++) k.push(Math.exp(-0.5 * i * i / (sig * sig)));
  const y = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let a = 0, w = 0;
    for (let j = -r; j <= r; j++) { const q = i + j; if (q < 0 || q >= x.length) continue; a += x[q] * k[j + r]; w += k[j + r]; }
    y[i] = a / w;
  }
  return y;
}

/** Valleys in a volume-at-price map (tick index -> volume). Returns [{loPt, hiPt, inValue}] in ticks. */
export function detect(vol, bin, maxWidthTicks, o = LVN_TD) {
  const out = [];
  if (vol.size < 10) return out;
  let lo = Infinity, hi = -Infinity;
  for (const k of vol.keys()) { if (k < lo) lo = k; if (k > hi) hi = k; }
  const base = Math.floor(lo / bin) * bin, n = Math.floor((hi - base) / bin) + 1;
  const raw = new Float64Array(n); let total = 0;
  for (const [k, v] of vol) { raw[Math.floor((k - base) / bin)] += v; total += v; }
  const s = gauss(raw, o.smooth);
  let max = 0, poc = 0;
  for (let i = 0; i < n; i++) if (s[i] > max) { max = s[i]; poc = i; }
  let vaL = poc, vaH = poc, inside = raw[poc];
  while (inside < total * 0.7 && (vaL > 0 || vaH < n - 1)) {
    const dn = vaL > 0 ? raw[vaL - 1] : -1, up = vaH < n - 1 ? raw[vaH + 1] : -1;
    if (up >= dn) inside += raw[++vaH]; else inside += raw[--vaL];
  }
  const depth = o.depthPct / 100, pocF = o.pocPct / 100, edge = o.edgePct / 100, minW = o.minWidth, win = o.peakWindow;
  const maxRows = Math.max(minW, Math.trunc(maxWidthTicks / bin));
  const margin = Math.max(2, o.smooth * 2);
  for (let i = margin; i < n - margin; i++) {
    if (!(s[i] < s[i - 1] && s[i] <= s[i + 1])) continue;
    let lp = 0, rp = 0;
    for (let j = Math.max(0, i - win); j < i; j++) lp = Math.max(lp, s[j]);
    for (let j = i + 1; j <= Math.min(n - 1, i + win); j++) rp = Math.max(rp, s[j]);
    const peak = Math.min(lp, rp);
    if (s[i] > depth * peak || s[i] > pocF * max) continue;
    const th = s[i] + edge * (peak - s[i]);
    let a = i, b = i;
    while (a - 1 >= 0 && s[a - 1] < th) a--;
    while (b + 1 < n && s[b + 1] < th) b++;
    if (a === 0 || b === n - 1 || b - a + 1 < minW) { i = b; continue; }   // a tail, or too thin
    const next = b;
    if (b - a + 1 > maxRows) { a = Math.max(a, i - Math.trunc(maxRows / 2)); b = a + maxRows - 1; }   // core of a wide valley
    out.push({ loPt: base + a * bin, hiPt: base + (b + 1) * bin - 1, inValue: i > vaL && i < vaH });
    i = next;
  }
  return out;
}

/** Row size in ticks from the prior sessions' ranges (ticks). */
export function binFor(rangesTicks, o = LVN_TD) {
  const r = rangesTicks.filter((x) => x > 0);
  return Math.max(1, Math.round((r.length ? r.reduce((a, b) => a + b, 0) / r.length : 100) / o.rowsPerDay));
}

/**
 * One session's TD engine. Feed it with advance(); it pulls data through `src`:
 *   src.firstTradeAtOrAfter(ts) -> {ts, price} | null
 *   src.addVolume(map, fromInclusive, toInclusive)   adds tick-index volume into map
 */
export class TodayLvn {
  constructor({ start, end, bin, tick, maxWidthTicks, o = LVN_TD }) {
    Object.assign(this, { start, end, bin, tick, maxWidthTicks, o });
    this.vol = new Map(); this.upto = start - 1;
    this.cands = []; this.zones = []; this.scans = 0; this.lastScan = null;
    this.nextScan = start + o.startMin * 60000;
  }

  advance(src, limit = Infinity) {
    const every = this.o.everyMin * 60000;
    for (;;) {
      if (this.nextScan >= this.end || this.nextScan > limit) return;
      const tk = src.firstTradeAtOrAfter(this.nextScan);
      if (!tk || tk.ts >= this.end || tk.ts > limit) return;
      src.addVolume(this.vol, this.upto + 1, tk.ts); this.upto = tk.ts;
      this.scan(tk.ts, tk.price);
      this.nextScan = this.start + (Math.floor((tk.ts - this.start) / every) + 1) * every;
    }
  }

  scan(t, price) {
    const p = Math.round(price / this.tick);
    const found = detect(this.vol, this.bin, this.maxWidthTicks, this.o);
    this.cands = found.map((z) => {
      const prev = this.cands.find((c) => c.loPt <= z.hiPt && z.loPt <= c.hiPt);
      return { ...z, n: prev ? prev.n + 1 : 1 };
    });
    for (const c of this.cands) {
      if (c.n < this.o.lockScans || (c.loPt <= p && p <= c.hiPt)) continue;
      if (this.zones.some((z) => z.loPt <= c.hiPt && c.loPt <= z.hiPt)) continue;
      this.zones.push({ loPt: c.loPt, hiPt: c.hiPt, inValue: c.inValue, from: t, side: (c.loPt + c.hiPt) / 2 > p ? 1 : -1 });
    }
    this.scans++; this.lastScan = t;
  }

  toJSON() {
    const d = (String(this.tick).split('.')[1] || '').length;
    const px = (pt) => +(pt * this.tick).toFixed(d);
    return {
      sessionStart: this.start, sessionEnd: this.end, bin: this.bin, scans: this.scans, lastScan: this.lastScan,
      nextScan: this.nextScan < this.end ? this.nextScan : null,
      zones: this.zones.map((z) => ({ lo: px(z.loPt), hi: px(z.hiPt), loPt: z.loPt, hiPt: z.hiPt, from: z.from, inValue: z.inValue, side: z.side })),
      watching: this.cands.filter((c) => !this.zones.some((z) => z.loPt <= c.hiPt && c.loPt <= z.hiPt))
        .map((c) => ({ lo: px(c.loPt), hi: px(c.hiPt), scans: c.n })),
    };
  }
}
