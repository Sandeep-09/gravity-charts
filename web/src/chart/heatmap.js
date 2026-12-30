// Order-book heatmap layer: /api/heatmap history + live `heat` columns, rendered from an offscreen image
// (one pixel per column x tick), sliced per run of contiguous bars so session gaps stay aligned.
import { HEAT_LUT, T } from './theme.js';
import { studyInputs } from './studies.js';
import { API, timing } from '../data/hub.js';
import { projectResponse } from '../data/volume-display.js';

// Colour scale (v2). Sizes at or under the floor (a high percentile of the resting sizes on screen) stay
// transparent, so the ordinary book does not tint the chart; colour ramps from the floor to the top percentile,
// so mostly real liquidity walls light up. Sensitivity > 1 lowers both (more colour), < 1 raises them.
export const HEAT_FLOOR_PCT = 0.93, HEAT_TOP_PCT = 0.995;
// the shared LUT with the low end faded in, so levels just over the floor stay faint
const LUT = (() => { const l = new Uint8ClampedArray(HEAT_LUT); for (let i = 0; i < 256; i++) l[i * 4 + 3] = Math.round(HEAT_LUT[i * 4 + 3] * Math.min(1, 0.3 + (i / 255) * 1.4)); return l; })();
function heatV(size, sc) { if (size <= sc.floor) return -1; const t = Math.min(1, (size - sc.floor) / (sc.top - sc.floor)); return Math.min(255, Math.round(Math.pow(t, 0.8) * 225 + 30)); }
const RES = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 86400].map(s => s * 1000);
const MAX_COLS = 3200, SPARE = 400, PX_BUDGET = 6e6;
// rows the image may hold for a given width (the server keeps ±400 ticks around mid, so wide ranges are cheap)
const rowCap = cols => Math.max(1400, Math.min(3200, Math.floor(PX_BUDGET / (Math.min(cols, MAX_COLS) + SPARE))));
const PF = (typeof window !== 'undefined' && window.__prefetch) || null;

export class HeatLayer {
  constructor(ch) { this.ch = ch; this.reset(); }
  reset() { this.img = null; this.pending = null; this.inflight = false; clearTimeout(this.timer); this.gen = (this.gen || 0) + 1; }

  pickRes() {
    const ch = this.ch;
    const msPerPx = ch.tfms / ch.spacing;
    let res = RES[RES.length - 1];
    for (const r of RES) if (r >= msPerPx * 2) { res = r; break; }
    return Math.max(1000, Math.min(res, ch.tfms));
  }

  draw(ctx, p, a, b) {
    const ch = this.ch, bars = ch.bars;
    if (!bars.length || b < a) return;
    const tick = ch.tick;
    const res = this.pickRes();
    const ptLo = Math.floor(ch.vAtY(p, p.top + p.h) / tick), ptHi = Math.ceil(ch.vAtY(p, p.top) / tick);
    const tA = bars[a].t, tB = bars[b].t + ch.tfms;
    const img = this.img;
    // the rows we need: the visible range, clipped to what one image may hold (otherwise a tall range refetches forever)
    const cap = rowCap(Math.ceil((tB - tA) / res * 1.7));
    let nLo = ptLo, nHi = ptHi;
    if (nHi - nLo + 1 > cap) { const c = Math.round((nLo + nHi) / 2); nLo = c - (cap >> 1) + 1; nHi = nLo + cap - 1; }
    this.saveHint(ptLo, ptHi);
    const ok = img && img.res === res && img.t0 <= tA + res && (img.tEnd >= Math.min(tB, Date.now() - 5000) || Date.now() - img.builtAt < 15000) && img.lo <= nLo && img.hi >= nHi;
    if (!ok) this.request(res, tA, tB, nLo, nHi, cap);
    if (!img || img.res !== res) return;
    const top = Math.min(ptHi, img.hi), bot = Math.max(ptLo, img.lo);
    if (top < bot) return;
    const sy = img.hi - top, sh = top - bot + 1;
    const dy = ch.y(p, (top + 0.5) * tick), dh = ch.y(p, (bot - 0.5) * tick) - dy;
    const hopt = studyInputs(ch.s, 'heatmap');
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = Math.min(1, (+hopt.opacity || 0.7) / 0.7);
    const sp = ch.spacing, tfms = ch.tfms;
    // contiguous runs of bars -> one drawImage each
    let i = a;
    while (i <= b) {
      let j = i;
      while (j < b && bars[j + 1].t === bars[j].t + tfms) j++;
      const t0 = bars[i].t, t1 = bars[j].t + tfms;
      let c0 = (t0 - img.t0) / res, c1 = (t1 - img.t0) / res;
      c0 = Math.max(0, c0); c1 = Math.min(img.cols, c1);
      if (c1 > c0) {
        const xLeft = ch.xAt(i) - sp / 2;
        const dx = xLeft + ((img.t0 + c0 * res) - t0) / tfms * sp;
        const dw = (c1 - c0) * res / tfms * sp;
        ctx.drawImage(img.canvas, c0, sy, c1 - c0, sh, dx, dy, dw, dh);
        if (hopt.bestLines !== false) { ctx.globalAlpha = 1; this.drawBest(ctx, p, img, Math.floor(c0), Math.ceil(c1), dx, (res / tfms) * sp, c0); ctx.globalAlpha = Math.min(1, (+hopt.opacity || 0.7) / 0.7); }
      }
      i = j + 1;
    }
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = 1;
  }

  // stepped best bid / best ask lines over the heatmap (spec §10.3)
  drawBest(ctx, p, img, c0, c1, dx0, colW, cStart) {
    const ch = this.ch, tick = ch.tick;
    for (const [arr, col] of [[img.bestB, T.bestBid], [img.bestA, T.bestAsk]]) {
      ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.beginPath();
      let open = false;
      for (let c = Math.max(0, c0); c < Math.min(c1, img.cols); c++) {
        const v = arr[c];
        if (!(v > -1e9)) { open = false; continue; }
        const y = Math.round(ch.y(p, v * tick)) + 0.5;
        const xa = dx0 + (c - cStart) * colW, xb = xa + colW;
        if (!open) { ctx.moveTo(xa, y); open = true; } else ctx.lineTo(xa, y);
        ctx.lineTo(xb, y);
      }
      ctx.stroke();
    }
  }

  // remember the visible rows around the last price, so index.html can prefetch the right rows next time
  saveHint(ptLo, ptHi) {
    const ch = this.ch, n = Date.now();
    if (n - (this._hintAt || 0) < 5000 || !ch.lastInView()) return;
    const last = ch.lastPrice(); if (last == null) return;
    this._hintAt = n;
    const lp = Math.round(last / ch.tick);
    try { localStorage.setItem('gravity.heatHint', JSON.stringify({ root: ch.s.root, tf: ch.s.tf, up: Math.max(0, ptHi - lp), dn: Math.max(0, lp - ptLo) })); } catch { /* */ }
  }

  request(res, tA, tB, lo, hi, cap) {
    const ch = this.ch;
    // first load: take the request index.html already started (when it covers only part of the rows, it is drawn
    // first and the next draw asks for the rest)
    if (!this.img && !this.inflight && PF && PF.heat && !PF._used_heat && PF.root === ch.s.root && PF.heatQ.res === res
      && PF.heatQ.from <= tA + res && Math.min(PF.heatQ.hi, hi) - Math.max(PF.heatQ.lo, lo) > (hi - lo) * 0.5) {
      PF._used_heat = true;
      this.pending = { ...PF.heatQ, pf: PF.heat, needLo: lo, needHi: hi };
      clearTimeout(this.timer); this.timer = setTimeout(() => this.fetch(), 0);
      ch.updateLoading();
      return;
    }
    const span = Math.max(tB - tA, res * 10);
    const from = Math.floor((tA - span * 0.4) / res) * res;
    const to = Math.min(Date.now(), tB + span * 0.3);
    let r = res, f = from;
    while ((to - f) / r > MAX_COLS) f = to - MAX_COLS * r;
    const rows = hi - lo + 1, maxRows = Math.max(cap, rowCap(Math.ceil((to - f) / r)));
    let qlo = Math.floor(lo - rows * 0.6), qhi = Math.ceil(hi + rows * 0.6);
    if (qhi - qlo + 1 > maxRows) { const extra = Math.max(0, maxRows - rows); qlo = lo - (extra >> 1); qhi = qlo + Math.max(maxRows, rows) - 1; }
    this.pending = { res: r, from: Math.floor(f / r) * r, to, lo: qlo, hi: qhi, needLo: lo, needHi: hi };
    if (this.inflight) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.fetch(), this.img ? 220 : 0);
    ch.updateLoading();
  }

  async fetch() {
    const q = this.pending; if (!q) return;
    this.pending = null; this.inflight = true;
    const gen = this.gen;
    const ch = this.ch;
    try {
      const r = await (q.pf || API('heatmap', { symbol: ch.s.root, from: q.from, to: Math.round(q.to), res: q.res, lo: q.lo, hi: q.hi }));
      if (gen !== this.gen) return;
      this.build(r, q); this.retryDelay = 0;
      if (!timing.heat) timing.heat = Math.round(performance.now());
      this.pending = null; // requests queued while this one was in flight are stale: the next draw asks again if needed
      ch.invalidate();
    } catch (e) { console.warn('heatmap', e); if (gen !== this.gen) return; if (!this.pending) this.pending = q.pf ? { ...q, pf: null } : q; this.retryDelay = Math.min(10000, (this.retryDelay || 500) * 2); }
    finally {
      if (gen === this.gen) { // after a reset these belong to the new symbol's request
        this.inflight = false; this.timer = 0;
        if (this.pending) this.timer = setTimeout(() => this.fetch(), this.retryDelay || 50);
      }
      this.ch.updateLoading();
    }
  }

  build(r, q) {
    r = projectResponse('heatmap', r);
    const res = r.res || q.res;
    const cols = r.cols || [];
    const t0 = Math.floor(q.from / res) * res;
    const nCols = Math.max(1, Math.ceil((q.to - t0) / res) + 1);
    const rows = q.hi - q.lo + 1;
    // colour scale from the sizes in the visible rows (stride-sampled so big responses stay cheap)
    const sample = [];
    let nLv = 0; for (const c of cols) nLv += c.b.length + c.a.length;
    const stride = Math.max(1, Math.floor(nLv / 150000));
    const vLo = q.needLo != null ? q.needLo : q.lo, vHi = q.needHi != null ? q.needHi : q.hi;
    let k = 0;
    for (const c of cols) for (const side of [c.b, c.a]) for (const l of side) if ((k++ % stride) === 0 && l[0] >= vLo && l[0] <= vHi) sample.push(l[1]);
    sample.sort((x, y) => x - y);
    const sens = +studyInputs(this.ch.s, 'heatmap').sensitivity || 1;
    const pct = p => sample.length ? sample[Math.min(sample.length - 1, Math.floor(sample.length * p))] : 0;
    const top = Math.max(2, pct(HEAT_TOP_PCT) / sens);
    const scale = { floor: Math.min(top - 1, pct(HEAT_FLOOR_PCT) / sens), top };
    this.builtSens = sens;
    const W = Math.min(nCols + SPARE, MAX_COLS + SPARE);
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = rows;
    const cx = canvas.getContext('2d');
    const id = cx.createImageData(W, rows);
    const d = id.data;
    const put = (c, pt, size) => {
      const row = q.hi - pt; if (row < 0 || row >= rows) return;
      const v = heatV(size, scale); if (v < 0) return;
      const o = (row * W + c) * 4;
      if (d[o + 3] && LUT[v * 4 + 3] < d[o + 3]) return;
      d[o] = LUT[v * 4]; d[o + 1] = LUT[v * 4 + 1]; d[o + 2] = LUT[v * 4 + 2]; d[o + 3] = LUT[v * 4 + 3];
    };
    let lastC = -1;
    const bestB = new Float64Array(W).fill(NaN), bestA = new Float64Array(W).fill(NaN);
    for (const c of cols) {
      const ci = Math.floor((c.t - t0) / res);
      if (ci < 0 || ci >= W) continue;
      let bb = -Infinity, ba = Infinity;
      for (const l of c.b) if (l[0] > bb) bb = l[0];
      for (const l of c.a) if (l[0] < ba) ba = l[0];
      if (isFinite(bb)) bestB[ci] = bb; if (isFinite(ba)) bestA[ci] = ba;
      for (const l of c.b) put(ci, l[0], l[1]);
      for (const l of c.a) put(ci, l[0], l[1]);
      if (ci > lastC) lastC = ci;
    }
    cx.putImageData(id, 0, 0);
    this.img = { canvas, cx, res, t0, cols: Math.max(lastC + 1, 0), W, lo: q.lo, hi: q.hi, rows, scale, tEnd: t0 + (lastC + 1) * res, live: null, builtAt: Date.now(), bestB, bestA };
  }

  onLive(m) {
    const img = this.img; if (!img) return;
    const ch = this.ch;
    if (!(ch.studyVis('heatmap') || ch.s.type === 'heatmap')) return;
    const c = Math.floor((m.t - img.t0) / img.res);
    if (c < 0) return;
    if (c >= img.W) {
      if (c >= img.W + SPARE) return; // too far ahead: next draw refetches
      const W = img.W + SPARE;
      const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = img.rows;
      const cx = canvas.getContext('2d'); cx.drawImage(img.canvas, 0, 0);
      img.canvas = canvas; img.cx = cx;
      const nb = new Float64Array(W).fill(NaN), na = new Float64Array(W).fill(NaN);
      nb.set(img.bestB); na.set(img.bestA); img.bestB = nb; img.bestA = na; img.W = W;
    }
    if (!img.live || img.live.c !== c) img.live = { c, vals: new Float32Array(img.rows) };
    const vals = img.live.vals;
    const add = (pt, s) => { const row = img.hi - pt; if (row >= 0 && row < img.rows && s > vals[row]) vals[row] = s; };
    for (const l of m.b || []) add(l[0], l[1]);
    for (const l of m.a || []) add(l[0], l[1]);
    let bb = -Infinity, ba = Infinity;
    for (const l of m.b || []) if (l[0] > bb) bb = l[0];
    for (const l of m.a || []) if (l[0] < ba) ba = l[0];
    if (isFinite(bb)) img.bestB[c] = bb; if (isFinite(ba)) img.bestA[c] = ba;
    const id = img.cx.createImageData(1, img.rows);
    for (let row = 0; row < img.rows; row++) {
      const s = vals[row]; if (!s) continue;
      const v = heatV(s, img.scale); if (v < 0) continue;
      id.data.set(LUT.subarray(v * 4, v * 4 + 4), row * 4);
    }
    img.cx.putImageData(id, c, 0);
    img.cols = Math.max(img.cols, c + 1);
    img.tEnd = Math.max(img.tEnd, img.t0 + (c + 1) * img.res);
    ch.invalidate();
  }
}
