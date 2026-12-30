import { calculationFrame } from '../indicators/lib/timeframe.js';
import { isPreviousColors } from './color-presets.js';
import { previousStatsColor } from './previous-colors.js';
import { statsRanges,statsColor,statsTextColor } from './stats-colors.js';
// Indicator host: loads web/src/indicators/index.js, runs compute() on the series and renders the result format
// from CONTRACT.md including the v1.1 extensions (visible/breaks/widths/candles/ext/smooth, numeric fills,
// per-bar fill colours, dotted levels, rich shapes, Bar Statistics rows, readout tables).
import { T, font } from './theme.js';
import { fpRows } from '../data/hub.js';
import { fmtVol } from '../util.js';
import { OF_INDICATORS } from './of-indicators.js';
import { studyInputs } from './studies.js';
import { IndicatorSources } from '../data/indicator-sources.js';
import { drawMarketProfiles, drawOptionsProfile, profilePriceBounds, fitTPOView } from './market-profile-renderer.js';
import { periodId } from '../indicators/lib/session.js';
import { resolveColor, resolveShape, resolveInputColors, LINE_FALLBACK } from './theme-roles.js';
import { SAVE_VERSION, chosenColors, mergeInputs, packInputs, applySnapshot } from './indicator-inputs.js';
import { normalizeTfs, shownOn, supportsInterval } from './indicator-visibility.js';
import { indicatorStatus } from './indicator-status.js';
import { drawBox, drawPaneMessage, roundRectFill, TAG_RADIUS } from './canvas-ui.js';
import { presets } from '../data/indicator-presets.js';
import { hasFootprintRows } from './adaptive-footprint.js';
import { optionInputs } from '../ui/options/client.js';
import { drawBoard } from '../ui/options/draw.js';

let REG = null, regP = null;
export function loadRegistry() { return regP || (regP = loadRegistry_()); }
async function loadRegistry_() {
  try {
    const m = await import('../indicators/index.js');
    if (!m.INDICATORS || !Object.keys(m.INDICATORS).length) throw new Error('empty registry');
    REG = { defs: { ...m.INDICATORS, ...OF_INDICATORS }, defaultInputs: m.defaultInputs, source: 'library' };
  } catch (e) {
    console.error('[gravity] indicator library failed to load:', e);
    REG = { defs: { ...OF_INDICATORS }, defaultInputs: null, source: 'missing' };
  }
  return REG;
}
export const registry = () => (REG ? REG.defs : {});
export const registrySource = () => (REG ? REG.source : 'loading');
export const defaultInputsFor = id => {
  if (REG && REG.defaultInputs && !OF_INDICATORS[id]) try { return REG.defaultInputs(id); } catch { /* fall through */ }
  const d = registry()[id]; const o = {}; for (const i of (d && d.inputs) || []) o[i.name] = i.default; return o;
};
export const MAX_INDICATORS = 10; // order-flow studies do not count toward this
export const isOrderFlow = def => !!def && def.group === 'Order Flow';

let uidSeq = 1;
const HEADER_H = 28; // a pane reduced to its header row
const plotColor = (pl, k) => resolveColor(pl.color || LINE_FALLBACK[k % LINE_FALLBACK.length]);
const finite = v => v != null && Number.isFinite(v);

export class IndicatorSet {
  constructor(ch) {
    this.ch = ch;
    this.list = [];
    this.lastRun = 0;
    this.timer = 0;
    this.sourceTimer = setInterval(() => { if (this.list.some(x => this.shown(x) && x.def.needs?.some(n => ['sessionBars', 'options', 'htfBars', 'entryMinutes', 'book', 'external', 'optView', 'optHistory'].includes(n)))) { this.recompute(); this.ch.legend.updateThrottled(); this.ch.invalidate(); } }, 15000);
    this.sources = new IndicatorSources(() => { this.recompute(); this.ch.legend.updateThrottled(); this.ch.invalidate(); });
    for (const s of ch.s.indicators || []) this.add(s.id, s.inputs, s.visible, true, { tfs: s.tfs, legacy: !(s.v >= SAVE_VERSION), behind: s.behind, solo: s.solo });
  }
  // `saved` layouts are restored silently. A new indicator without given inputs starts from "my default", if there is one.
  // Colours in `inputs` are the user's own; opts: { tfs, legacy } (see indicator-inputs.js).
  add(id, inputs, visible = true, silent = false, opts = {}) {
    const def = registry()[id];
    if (!def || (!isOrderFlow(def) && this.counted() >= MAX_INDICATORS)) return null;
    const defaults = defaultInputsFor(id);
    const mine = !silent && !inputs ? presets.defaultFor('ind:' + id) : null;
    const own = mine ? applySnapshot(def, defaults, mine).own : chosenColors(def, inputs, { legacy: opts.legacy });
    const merged = mine ? applySnapshot(def, defaults, mine).inputs : mergeInputs(def, defaults, inputs, own);
    const ind = { uid: uidSeq++, id, def, inputs: merged, own, tfs: normalizeTfs(mine ? mine.tfs : opts.tfs), visible: visible !== false, behind: typeof opts.behind === 'boolean' ? opts.behind : def.behind === true, solo: opts.solo === true, result: null, error: null };
    if (def.needs?.includes('sessionBars')) {
      if(ind.inputs.display==='Letters')ind.inputs.display='Blocks + letters';
      if (ind.visible && ind.inputs.layout !== 'Compact overlay' && (!silent || ind.inputs._tpoViewVersion !== 2)) { this.profileFitPending = true; ind.inputs._tpoViewVersion = 2; }
    }
    this.list.push(ind);
    if (!silent) { this.fitProfileView(); this.compute(ind); this.changed(true); }
    return ind;
  }
  /** Switched on, and meant for the chart's current interval. */
  shown(ind) { const solo = this.solo; return ind.visible && this.onInterval(ind) && (!solo || solo === ind); }
  /** The one indicator this chart shows, or null. It lets go while that indicator is hidden or not meant for the interval. */
  get solo() { return this.list.find(x => x.solo && x.visible && this.onInterval(x)) || null; }
  setSolo(uid) {
    for (const x of this.list) x.solo = x.uid === uid;
    const x = this.list.find(i => i.uid === uid); if (x) x.visible = true;
    for (const p of this.ch.panes) p.auto = true;
    this.changed(true);
  }
  setBehind(uid, on) { const x = this.list.find(i => i.uid === uid); if (x) { x.behind = !!on; this.changed(false); } }
  onInterval(ind) { return supportsInterval(ind.def, this.ch.s.tf) && shownOn(ind.tfs, this.ch.s.tf); }
  save() {
    this.ch.s.indicators = this.list.map(x => ({ id: x.id, inputs: packInputs(x.def, x.inputs, x.own), visible: x.visible, v: SAVE_VERSION, ...(x.tfs ? { tfs: x.tfs } : {}), ...(!!x.behind !== (x.def.behind === true) ? { behind: !!x.behind } : {}), ...(x.solo ? { solo: true } : {}) }));
  }
  counted() { return this.list.filter(x => !isOrderFlow(x.def)).length; }
  close() { clearTimeout(this.timer);clearInterval(this.sourceTimer);this.sources.close(); }
  remove(uid) { this.list = this.list.filter(x => x.uid !== uid); this.changed(true); }
  toggle(uid) { const x = this.list.find(i => i.uid === uid); if (x) { x.visible = !x.visible; if(x.visible && x.def.needs?.includes('sessionBars') && x.inputs._tpoViewVersion!==2){this.profileFitPending=true;x.inputs._tpoViewVersion=2;this.fitProfileView();} this.changed(false); } }
  /** settings: { inputs, own, tfs } from the settings dialog; `own` holds every colour the user chose. */
  setSettings(uid, { inputs, own, tfs }) {
    const x = this.list.find(i => i.uid === uid); if (!x) return;
    x.own = own || {};
    x.inputs = mergeInputs(x.def, defaultInputsFor(x.id), { ...x.inputs, ...inputs }, x.own);
    x.tfs = normalizeTfs(tfs);
    this.compute(x); this.changed(true);
  }
  changed(layout) {
    this.save();
    if (layout) this.ch.layout();
    this.ch.legend.render();
    this.ch.invalidate();
    this.ch.emit('settings');
  }
  hidesPrice() { return !!this.solo || this.list.some(x=>this.shown(x) && x.def.needs?.includes('sessionBars') && x.inputs.showCandles !== true && x.inputs.layout !== 'Compact overlay' && x.result?.profiles?.length); }
  hidesVolumeBars() { return this.list.some(x=>this.shown(x) && x.result?.profiles?.length && x.result.profileOptions?.showVolumeBars===false); }
  fitProfileView() {
    const ch=this.ch;
    if (!this.profileFitPending || !ch.sym || ch.s.tf<60 || ch.s.tf>=86400) return;
    const view=fitTPOView(ch.bars,ch.sym.meta.symbol||ch.s.root,ch.plotW);
    if (!view) return;
    this.profileFitPending=false;ch.spacing=view.spacing;ch.s.spacing=view.spacing;ch.ro=view.rightOffset;
    for(const pane of ch.panes)pane.auto=true;
    this.save();
    ch.emit('settings');
  }
  compute(ind) {
    const ch = this.ch, bars = ch.bars;
    ind.theme = T.name;
    if (!bars.length || !this.onInterval(ind)) { ind.result = null; ind.error = null; return; }
    fpRows(bars[bars.length - 1]);
    try {
      let trades = ch.sym.tape;
      if (ind.def.needs && ind.def.needs.includes('trades')) { ch.sym.ensureTape(bars[Math.max(0, Math.floor(ch.idxAtX(0)))].t); trades = ch.sym.fullTape(); }
      if (ind.def.needs?.includes('footprint')) for (const bar of bars) fpRows(bar);
      const symbol = ch.sym.meta.symbol || ch.s.root;
      const [a,b] = ch.visRange();
      const supported=!ind.def.supportsSymbol || ind.def.supportsSymbol(symbol);
      const session = supported && ind.def.needs?.includes('sessionBars') && ch.s.tf >= 60 && ch.s.tf < 86400 ? this.sources.sessionBars(bars.slice(a,b+1),symbol,ind.inputs) : null;
      const sessionVolume=supported && ind.def.needs?.includes('sessionVolume') && session?this.sources.sessionVolumeProfiles(bars.slice(a,b+1),symbol,ind.inputs):null;
      const optionData = optionInputs(this.sources, ind.def, ch.s.root, ind.inputs);
      const options = ind.def.needs?.includes('options') ? this.sources.options(symbol) : null;
      const htf = supported && ind.def.needs?.includes('htfBars') && ind.def.zoneFrames ? this.sources.htfBars(symbol, [...new Set(ind.def.zoneFrames(ind.inputs, ch.s.tf).map(ind.def.zoneSourceTf || (x => x)))]) : null;
      const daily = ind.id === 'pivots' && ind.inputs.pivotSource === 'Recorded daily candles'
        ? this.sources.pivotHistory(symbol, bars.at(-1).t, ch.s.tf, ind.inputs) : null;
      const entryMinutes = ind.def.entryMinutes?.(this.sources, bars, calculationFrame(ind.inputs, ch.s.tf), symbol, a, b);
      ind.result = ind.def.compute({ bars, entryMinutes, inputs: resolveInputColors(ind.def, ind.inputs), tick: ch.tick, trades, symbol, chartTf: ch.s.tf, asOf: ch.sym.lastTs,
        footprintRowTicks: studyInputs(ch.s, 'footprint').rowTicks, // in ticks; 0 = auto, which regroups with zoom
        htfBars: htf?.bars, dailyBars: daily?.value?.bars,
        sessionBars: session?.bars, sessionVolumeProfiles:sessionVolume?.profiles, options: options?.value, ...optionData }) || null;
      if (daily?.status === 'loading' && ind.result) ind.result.status = 'Loading recorded daily candles';
      if (session && ind.result) ind.result.status = [session.status,ind.result.sourceNote,sessionVolume?.status].filter(Boolean).join(' · ');
      if (ind.def.needs?.includes('sessionBars') && (ch.s.tf<60 || ch.s.tf>=86400) && ind.result) { ind.result.profiles = []; ind.result.status = 'Use a minute-based intraday chart for TPO'; }
      if (options?.status === 'unavailable' && options.value && ind.result) ind.result.status = 'Stale option snapshot · refresh unavailable';
      if (options && ind.result && !options.value) ind.result.status = options.status === 'loading' ? 'Loading Dhan option chain' : 'Option chain unavailable';
      ind.error = null;
    } catch (e) { ind.error = String(e.message || e); ind.result = null; console.warn('indicator', ind.id, e); }
  }
  /** Colours given to compute() belong to one theme; run again after a switch. */
  syncTheme() { for (const x of this.list) if (x.result && x.theme !== T.name) this.compute(x); }
  facts() {
    const ch = this.ch, sym = ch.sym || {}, meta = sym.meta || {}, series = ch.series || {};
    return {
      tf: ch.s.tf, bars: ch.bars.length, seriesLoading: !series.ready, seriesError: series.error, historyLoading: !!series.loadingMore,
      tapeLoading: !!sym.tapeLoading, hasTape: !!(sym.tape?.length || sym.tapeHist?.length), hasBook: !!sym.book,
      hasVolume: meta.kind !== 'INDEX' && meta.volumeAvailable !== false, hasOrders: meta.provider !== 'Dhan',
      hasFootprint: () => ch.bars.some(hasFootprintRows),
    };
  }
  status(ind) { return indicatorStatus(ind, this.facts()); }
  recompute() {
    this.fitProfileView();
    const surfaceBefore=this.hidesPrice();
    const before = this.list.map(x => x.result && x.result.rows ? x.result.rows.length : -1).join();
    for (const x of this.list) this.compute(x);
    this.lastRun = performance.now();
    const after = this.list.map(x => x.result && x.result.rows ? x.result.rows.length : -1).join();
    if (before !== after || surfaceBefore !== this.hidesPrice()) this.ch.layout();
    if (surfaceBefore !== this.hidesPrice()) this.ch.legend?.render();
  }
  viewChanged(a,b) {
    if (!this.list.some(x=>this.shown(x) && x.def.needs?.some(n=>n==='sessionBars'||n==='entryMinutes'))) return;
    const bars=this.ch.bars,symbol=this.ch.sym.meta.symbol||this.ch.s.root;
    if (!bars[a] || !bars[b]) return;
    const key=`${symbol}:${periodId(bars[a]?.t,'session',symbol)}:${periodId(bars[b]?.t,'session',symbol)}`;
    if (key!==this.viewKey) { this.viewKey=key; this.recompute(); }
  }
  liveUpdate(appended) {
    if (!this.list.length) return;
    const now = performance.now();
    if (appended || now - this.lastRun > 250) { clearTimeout(this.timer); this.timer = 0; this.recompute(); return; }
    if (!this.timer) this.timer = setTimeout(() => { this.timer = 0; this.recompute(); this.ch.invalidate(); }, 260);
  }
  paneHeight(ind) {
    if (!this.onInterval(ind)) return HEADER_H;
    if (ind.def.display === 'table') { const n = ind.result && ind.result.rows ? ind.result.rows.length : 4; return 32 + n * 18; }
    return null;
  }

  // ---- ranges for autoscale
  offOf(pl) { return this.ch.bars.length - pl.values.length; }
  range(ind, a, b, includeLevels) {
    const r = ind.result; if (!r || !this.shown(ind)) return null;
    let lo = Infinity, hi = -Infinity;
    const take = v => { if (finite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } };
    for (const pl of r.plots || []) {
      if (!pl.values) continue;
      const off = this.offOf(pl);
      for (let i = a; i <= b; i++) {
        take(pl.values[i - off]);
        if (pl.type === 'candles') { take(pl.high && pl.high[i - off]); take(pl.low && pl.low[i - off]); }
      }
      if (pl.type === 'histogram') { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    }
    if (r.profiles) {
      const bounds=profilePriceBounds(r.profiles,this.ch.bars[a]?.t,this.ch.bars[b]?.t+this.ch.tfms);
      if(bounds){take(bounds[0]);take(bounds[1]);}
    }
    if (includeLevels) for (const l of r.levels || []) take(l.value);
    return isFinite(lo) ? [lo, hi] : null;
  }
  overlayRange(a, b) {
    let out = null;
    const bars = this.ch.bars; const ref = bars[b] ? bars[b].c : null;
    for (const x of this.list) {
      if (x.def.position !== 'overlay') continue;
      const r = this.range(x, a, b, false); if (!r) continue;
      if (ref && (r[0] < ref * 0.85 || r[1] > ref * 1.15)) continue; // keep far-away overlays from flattening the candles
      out = out ? [Math.min(out[0], r[0]), Math.max(out[1], r[1])] : r;
    }
    return out;
  }
  paneRange(ind, a, b) { return this.range(ind, a, b, true); }

  // ---- drawing
  /** Overlays the user put behind the candles. Call before drawOverlays(). */
  drawBehind(ctx, p, a, b) { if (this.list.some(x => x.behind)) this.drawOverlays(ctx, p, a, b, true); }
  drawOverlays(ctx, p, a, b, behind = false) {
    if (behind || !this.list.some(x => x.behind)) { this.syncTheme(); this.ch._shapeHits = []; }
    for (const x of this.list) if (x.def.position !== 'pane' && !!x.behind === behind && this.shown(x) && x.result) this.drawResult(ctx, p, x, a, b);
  }
  drawPane(ctx, p, ind, a, b) {
    const status = this.status(ind);
    if (status?.blocking) return drawPaneMessage(ctx, p, this.ch.plotW, status.detail || status.text);
    if (ind.def.display === 'table' && ind.result.rows) return this.drawStatsTable(ctx, p, ind, a, b);
    for (const l of ind.result.levels || []) {
      const y = Math.round(this.ch.y(p, l.value)) + 0.5;
      ctx.strokeStyle = resolveColor(l.color || 'theme:muted/45'); ctx.lineWidth = 1;
      ctx.setLineDash(l.style === 'dotted' ? [1, 3] : l.dash === false ? [] : [4, 4]);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(this.ch.plotW, y); ctx.stroke(); ctx.setLineDash([]);
    }
    this.drawResult(ctx, p, ind, a, b);
  }
  // x of plot index k (may be beyond the data for ext values)
  drawResult(ctx, p, ind, a, b) {
    const ch = this.ch, bars = ch.bars, r = ind.result, n = bars.length;
    if (r.board) drawBoard(ch, ctx, p, r.board);
    if (r.profiles) drawMarketProfiles(ch,ctx,p,r,a,b);
    if (r.optionsProfile) drawOptionsProfile(ch,ctx,p,r);
    if (r.status && (ind.inputs.timeframe || ind.id === 'pivots' || (r.profiles && !r.profiles.length) || (ind.def.needs?.includes('options') && !r.optionsProfile))) {
      const ordinal = this.list.filter(x=>this.shown(x) && x.def.needs?.some(n=>n==='options'||n==='sessionBars')).indexOf(ind);
      ctx.font=font(11); ctx.fillStyle=T.text2; ctx.textBaseline='top';
      ctx.fillText(`${ind.def.title}: ${r.status}`,10,p.top+72+Math.max(0,ordinal)*15,Math.max(50,ch.plotW-20));
    }
    const plots = r.plots || [];
    const byId = new Map();
    plots.forEach((pl, k) => byId.set(pl.id, { pl, off: n - (pl.values ? pl.values.length : n), k }));
    const lastVisible = Math.min(b, n - 1);

    // ---- fills
    for (const f of r.fills || []) {
      const get = (ref, i) => {
        if (typeof ref === 'number') return ref;
        const P = byId.get(ref); if (!P) return null;
        if (i >= n) { const e = P.pl.ext; return e ? e[i - n] : null; }
        return P.pl.values[i - P.off];
      };
      const colAt = i => (i >= n ? (f.extColors && f.extColors[i - n]) : (f.colors && f.colors[i])) || f.color || 'theme:accent/10';
      const extLen = Math.max(...[f.from, f.to].map(ref => { const P = typeof ref === 'number' ? null : byId.get(ref); return P && P.pl.ext ? P.pl.ext.length : 0; }), 0);
      const end = Math.min(b, n - 1 + extLen);
      if (f.colors || f.extColors) {
        // per-bar quads
        for (let i = Math.max(a, 1); i <= end; i++) {
          const a0 = get(f.from, i - 1), b0 = get(f.to, i - 1), a1 = get(f.from, i), b1 = get(f.to, i);
          if (![a0, b0, a1, b1].every(finite)) continue;
          const c = resolveColor(colAt(i)); if (!c) continue;
          const x0 = ch.xAt(i - 1), x1 = ch.xAt(i);
          ctx.fillStyle = c; ctx.beginPath();
          ctx.moveTo(x0, ch.y(p, a0)); ctx.lineTo(x1, ch.y(p, a1)); ctx.lineTo(x1, ch.y(p, b1)); ctx.lineTo(x0, ch.y(p, b0)); ctx.closePath(); ctx.fill();
        }
        continue;
      }
      ctx.fillStyle = resolveColor(f.color || 'theme:accent/10');
      let seg = [];
      const flush = () => {
        if (seg.length > 1) {
          ctx.beginPath();
          seg.forEach(([x, ya], j) => (j ? ctx.lineTo(x, ya) : ctx.moveTo(x, ya)));
          for (let j = seg.length - 1; j >= 0; j--) ctx.lineTo(seg[j][0], seg[j][2]);
          ctx.closePath(); ctx.fill();
        }
        seg = [];
      };
      for (let i = Math.max(0, a - 1); i <= Math.min(end + 1, n - 1 + extLen); i++) {
        const va = get(f.from, i), vb = get(f.to, i);
        if (!finite(va) || !finite(vb)) { flush(); continue; }
        seg.push([ch.xAt(i), ch.y(p, va), ch.y(p, vb)]);
      }
      flush();
    }

    // ---- plots
    plots.forEach((pl, k) => {
      if (pl.visible === false || !pl.values) return;
      const off = n - pl.values.length;
      const c = plotColor(pl, k);
      const w = pl.width || 1.5;
      const extLen = pl.ext ? pl.ext.length : 0;
      const val = i => { const v = i >= n ? (pl.ext ? pl.ext[i - n] : null) : pl.values[i - off]; return finite(v) ? v : null; };
      const colAt = i => resolveColor(i >= n ? (pl.extColors && pl.extColors[i - n]) : (pl.colors && pl.colors[i - off])) || c;
      const breaks = pl.breaks ? (pl._bs || (pl._bs = new Set(pl.breaks))) : null;
      const i0 = Math.max(0, a - 1), i1 = Math.min(n - 1 + extLen, b + 1);
      if (pl.type === 'histogram') {
        const bw = Math.max(1, ch.barWidth());
        const base = p.kind === 'main' ? p.top + p.h : ch.y(p, 0);
        for (let i = a; i <= lastVisible; i++) {
          const v = val(i); if (v == null) continue;
          const y = ch.y(p, v);
          ctx.fillStyle = colAt(i);
          ctx.fillRect(ch.snap(ch.xAt(i) - bw / 2), Math.min(y, base), bw, Math.max(1, Math.abs(base - y)));
        }
        return;
      }
      if (pl.type === 'candles' && pl.open) {
        const bw = Math.max(1, ch.barWidth());
        for (let i = a; i <= lastVisible; i++) {
          const o = pl.open[i - off], cl = pl.values[i - off];
          if (!finite(o) || !finite(cl)) continue;
          const hi = finite(pl.high && pl.high[i - off]) ? pl.high[i - off] : Math.max(o, cl);
          const lo = finite(pl.low && pl.low[i - off]) ? pl.low[i - off] : Math.min(o, cl);
          ctx.fillStyle = resolveColor(pl.colors && pl.colors[i - off]) || (cl >= o ? T.up : T.down);
          const xc = ch.snap(ch.xAt(i));
          const yh = ch.y(p, hi), yl = ch.y(p, lo), yo = ch.y(p, o), yc = ch.y(p, cl);
          ctx.fillRect(xc - 0.5, yh, 1, Math.max(1, yl - yh));
          ctx.fillRect(ch.snap(xc - bw / 2), Math.min(yo, yc), bw, Math.max(1, Math.abs(yc - yo)));
        }
        return;
      }
      if (pl.type === 'dots') {
        for (let i = a; i <= Math.min(b, n - 1 + extLen); i++) {
          const v = val(i); if (v == null) continue;
          const r0 = pl.widths && finite(pl.widths[i - off]) ? pl.widths[i - off] : Math.max(1.5, w);
          ctx.fillStyle = colAt(i);
          ctx.beginPath(); ctx.arc(ch.xAt(i), ch.y(p, v), r0, 0, Math.PI * 2); ctx.fill();
        }
        return;
      }
      ctx.lineWidth = w; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      if (pl.dash) ctx.setLineDash(Array.isArray(pl.dash) ? pl.dash : [4, 4]);
      const step = pl.type === 'step';
      const multi = !!(pl.colors || pl.extColors);
      if (multi) {
        for (let i = Math.max(i0, 1); i <= i1; i++) {
          if (breaks && breaks.has(i)) continue;
          const v0 = val(i - 1), v1 = val(i); if (v0 == null || v1 == null) continue;
          ctx.strokeStyle = colAt(i);
          ctx.beginPath();
          const x0 = ch.xAt(i - 1), x1 = ch.xAt(i), y0 = ch.y(p, v0), y1 = ch.y(p, v1);
          ctx.moveTo(x0, y0); if (step) ctx.lineTo(x1, y0); ctx.lineTo(x1, y1); ctx.stroke();
        }
      } else {
        ctx.strokeStyle = c; ctx.beginPath();
        let pts = [];
        const flush = () => {
          if (pts.length > 1) {
            ctx.moveTo(pts[0][0], pts[0][1]);
            if (pl.smooth && !step && pts.length > 2) {
              for (let j = 1; j < pts.length - 1; j++) { const xm = (pts[j][0] + pts[j + 1][0]) / 2, ym = (pts[j][1] + pts[j + 1][1]) / 2; ctx.quadraticCurveTo(pts[j][0], pts[j][1], xm, ym); }
              ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
            } else for (let j = 1; j < pts.length; j++) { if (step) ctx.lineTo(pts[j][0], pts[j - 1][1]); ctx.lineTo(pts[j][0], pts[j][1]); }
          }
          pts = [];
        };
        for (let i = i0; i <= i1; i++) {
          const v = val(i);
          if (v == null || (breaks && breaks.has(i))) flush();
          if (v == null) continue;
          pts.push([ch.xAt(i), ch.y(p, v)]);
        }
        flush();
        ctx.stroke();
        if (pl.type === 'area') {
          ctx.globalAlpha = 0.14; ctx.fillStyle = c;
          ctx.beginPath(); let first = null, lastX = 0;
          for (let i = a; i <= lastVisible; i++) { const v = val(i); if (v == null) continue; const x = ch.xAt(i); if (first == null) { first = x; ctx.moveTo(x, p.top + p.h); } ctx.lineTo(x, ch.y(p, v)); lastX = x; }
          if (first != null) { ctx.lineTo(lastX, p.top + p.h); ctx.closePath(); ctx.fill(); }
          ctx.globalAlpha = 1;
        }
      }
      ctx.setLineDash([]);
    });

    // ---- shapes
    const hits = this.ch._shapeHits || (this.ch._shapeHits = []);
    for (const s of r.shapes || []) this.drawShape(ctx, p, s, a, b, hits);

    // ---- readout table
    if (r.table && r.table.rows && r.table.rows.length) this.drawReadout(ctx, p, r.table);
  }
  shapeX(s) {
    const ch = this.ch;
    if (s.atTime && finite(s.t)) return ch.xAtTime(s.t);
    if (finite(s.i)) return ch.xAt(s.i);
    if (finite(s.t)) return ch.xAtTime(s.t) + ch.spacing / 2;
    return null;
  }
  drawShape(ctx, p, s, a, b, hits) {
    const ch = this.ch;
    s = resolveShape(s);
    const i = finite(s.i) ? s.i : null;
    const i2 = finite(s.i2) ? s.i2 : null;
    if (s.kind === 'rect') { this.drawRect(ctx, p, s, hits); return; }
    if (s.kind !== 'line' && i != null && (i < a - 2 || i > b + 2)) return;
    if (s.kind === 'line' && i != null && Math.max(i, i2 != null ? i2 : i) < a - 2 && !s.extend) return;
    const x = this.shapeX(s); if (x == null || !finite(s.price)) return;
    const y = ch.y(p, s.price);
    if (s.compactText && ch.spacing * s.nearestBars < 36) {
      s = { ...s, kind: s.position === 'below' ? 'triangle-up' : 'triangle-down', color: s.background, size: 9 };
    }
    const col = s.color || T.drawing;
    ctx.save();
    if (s.kind === 'line') {
      let x2 = i2 != null ? ch.xAt(i2) : finite(s.t2) ? ch.xAtTime(s.t2) + ch.spacing / 2 : x;
      let y2 = ch.y(p, finite(s.price2) ? s.price2 : s.price);
      if (s.extend) { const dx = x2 - x; const k = dx > 0 ? (ch.plotW - x) / dx : 1; if (dx > 0 && k > 1) { y2 = y + (y2 - y) * k; x2 = ch.plotW; } else if (dx === 0) x2 = ch.plotW; }
      ctx.strokeStyle = col; ctx.lineWidth = s.width || 1.5;
      if (s.dash) ctx.setLineDash(Array.isArray(s.dash) ? s.dash : [5, 4]);
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x2, y2); ctx.stroke();
    } else if (s.kind === 'label') {
      const fs = s.textSize || s.size || 11;
      ctx.font = font(fs, 600);
      const compact = s.compactText && ch.spacing * s.nearestBars < 94;
      const txt = String(compact ? s.compactText : s.text || '');
      const lines = txt.split('\n');
      const tw = Math.max(...lines.map(l => ctx.measureText(l).width));
      const lh = fs + 3, th = lines.length * lh;
      const pos = s.position || 'above';
      let cx = x, cy = y;
      if (pos === 'above') cy = y - 6 - th / 2; else if (pos === 'below') cy = y + 6 + th / 2;
      else if (pos === 'left') cx = x - 6 - tw / 2; else if (pos === 'right') cx = x + 6 + tw / 2;
      if (s.background) { ctx.fillStyle = s.background; roundRectFill(ctx, cx - tw / 2 - 5, cy - th / 2 - 2, tw + 10, th + 4, 4); }
      ctx.fillStyle = s.textColor || col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      lines.forEach((l, j) => ctx.fillText(l, cx, cy - th / 2 + lh * (j + 0.5)));
      if (s.tooltip) hits.push({ x: cx, y: cy, w: tw + 14, h: th + 8, r: Math.max(tw, th) / 2 + 4, text: s.tooltip, accent: s.accent || s.color });
    } else if (s.kind === 'circle' || s.kind === 'square') {
      const d = s.size || 8, r0 = d / 2;
      if (s.glow) { ctx.shadowColor = s.stroke || col; ctx.shadowBlur = s.glow; }
      ctx.fillStyle = col; ctx.beginPath();
      if (s.kind === 'circle') ctx.arc(x, y, r0, 0, Math.PI * 2); else ctx.rect(x - r0, y - r0, d, d);
      ctx.fill(); ctx.shadowBlur = 0;
      if (s.stroke) { ctx.strokeStyle = s.stroke; ctx.lineWidth = s.strokeWidth || 1; ctx.stroke(); }
      if (s.text && d >= 14) {
        ctx.fillStyle = s.textColor || T.text; ctx.font = font(s.textSize || (d >= 24 ? 11 : 10), 600);
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(s.text), x, y + 0.5);
      }
      if (s.tooltip) hits.push({ x, y, r: Math.max(r0, 5), text: s.tooltip });
    } else if (s.kind === 'triangle-up' || s.kind === 'triangle-down') {
      const d = (s.size || 6) * 1.2, up = s.kind === 'triangle-up';
      const ty = s.position === 'below' ? y + 4 + d : s.position === 'above' ? y - 4 - d : y;
      ctx.fillStyle = col; ctx.beginPath();
      if (up) { ctx.moveTo(x, ty - d / 2); ctx.lineTo(x + d / 2, ty + d / 2); ctx.lineTo(x - d / 2, ty + d / 2); }
      else { ctx.moveTo(x, ty + d / 2); ctx.lineTo(x + d / 2, ty - d / 2); ctx.lineTo(x - d / 2, ty - d / 2); }
      ctx.closePath(); ctx.fill();
      if (s.tooltip) hits.push({ x, y: ty, r: d + 4, text: s.tooltip, accent: s.accent || s.color });
    }
    ctx.restore();
  }
  // Zone box: t (left edge time) .. t2 (end time, or the right edge of the plot when absent), price .. price2.
  drawRect(ctx, p, s, hits) {
    const ch = this.ch;
    if (!finite(s.t) || !finite(s.price) || !finite(s.price2) || !ch.bars.length) return;
    const x1 = Math.max(0, ch.xAtTime(s.t));
    const x2 = finite(s.t2) ? Math.min(ch.plotW, ch.xAtTime(s.t2) + ch.spacing) : ch.plotW;
    if (x2 <= 0 || x1 >= ch.plotW || x2 <= x1) return;
    const y1 = ch.y(p, Math.max(s.price, s.price2)), y2 = ch.y(p, Math.min(s.price, s.price2));
    const h = Math.max(1, y2 - y1);
    if (y2 < p.top || y1 > p.top + p.h) return;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, p.top, ch.plotW, p.h); ctx.clip();
    ctx.fillStyle = s.color || T.drawing; ctx.fillRect(x1, y1, x2 - x1, h);
    if (s.stroke && s.width > 0) { ctx.strokeStyle = s.stroke; ctx.lineWidth = s.width; ctx.strokeRect(x1 + 0.5, y1 + 0.5, x2 - x1 - 1, h - 1); }
    if (s.text && h >= 9 && x2 - x1 > 30) {
      ctx.font = font(10, 600); ctx.fillStyle = s.textColor || T.text; ctx.textAlign = 'right'; ctx.textBaseline = 'top';
      ctx.fillText(String(s.text), x2 - 4, y1 + 2);
    }
    ctx.restore();
    if (s.tooltip) hits.push({ x: (x1 + x2) / 2, y: (y1 + y2) / 2, r: Math.min(12, h / 2 + 2), text: s.tooltip });
  }
  drawReadout(ctx, p, table) {
    const ch = this.ch;
    ctx.font = font(11, 500);
    const rows = table.rows;
    const w1 = Math.max(...rows.map(r => ctx.measureText(String(r[0] ?? '')).width));
    const w2 = Math.max(...rows.map(r => ctx.measureText(String(r[1] ?? '')).width));
    const W = w1 + w2 + 30, H = rows.length * 18 + 10;
    const pos = table.position || 'top_right';
    const x = pos.includes('left') ? 12 : ch.plotW - W - 12;
    // in a pane, the left corner belongs to the header row
    const y = pos.includes('bottom') ? p.top + p.h - H - 12 : p.top + (p.kind === 'main' ? 110 : pos.includes('left') ? HEADER_H : 8);
    drawBox(ctx, x + 0.5, y + 0.5, W - 1, H - 1);
    rows.forEach((r, j) => {
      const yy = y + 5 + j * 18 + 9;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left'; ctx.fillStyle = j === 0 ? T.text : T.text2; ctx.font = font(11, j === 0 ? 600 : 400);
      ctx.fillText(String(r[0] ?? ''), x + 10, yy);
      ctx.textAlign = 'right'; ctx.fillStyle = T.text; ctx.font = font(11, 500);
      ctx.fillText(String(r[1] ?? ''), x + W - 10, yy);
    });
  }
  // Bar Statistics: one row per metric under the bars, heat-graded cells, values when there is room
  drawStatsTable(ctx, p, ind, a, b) {
    const ch = this.ch, rows = ind.result.rows, disp = ind.result.display || {}, previous=isPreviousColors();
    const rh = Math.max(12, Math.min(18, (p.h - 32) / rows.length));
    const top = p.top + 28;
    const showText = ch.spacing >= 34;
    const labelRight = disp.labelSide === 'Right';
    rows.forEach((row, j) => {
      const y = top + j * rh;
      const vals = row.values, off = ch.bars.length - vals.length;
      const ranges=statsRanges(row,ch.bars,{grading:previous?'Visible range':disp.grading,root:ch.s.root,a,b,lookback:ind.inputs?.rvol_len||20});
      for (let i = a; i <= b; i++) {
        const v = vals[i - off]; if (!finite(v)) continue;
        const range=ranges(i);
        const color=previous?previousStatsColor(row,v,Math.max(Math.abs(range.min),Math.abs(range.max))):statsColor(row,v,range,disp.theme);
        const x0 = ch.xAt(i) - ch.spacing / 2 + 0.5;
        ctx.fillStyle = color; ctx.fillRect(x0, y, ch.spacing - 1, rh - 1);
        if (showText) {
          ctx.fillStyle = previous?T.text:statsTextColor(color); ctx.font = font(10, 500); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(fmtStat(v, row.format, ch.decimals), ch.xAt(i), y + rh / 2);
        }
      }
      // row label
      ctx.font = font(10, 600);
      const tw = ctx.measureText(row.title).width + 10;
      const lx = labelRight ? ch.plotW - tw - 4 : 4;
      ctx.fillStyle = T.tableLabel; ctx.fillRect(lx, y, tw, rh - 1);
      ctx.fillStyle = T.text2; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(row.title, lx + 5, y + rh / 2);
    });
  }
  drawTags(ctx, p) {
    const ind = p.ind; if (!ind || !this.shown(ind) || !ind.result || ind.def.display === 'table') return;
    this.tagsFor(ctx, p, ind);
  }
  drawOverlayTags(ctx, p) {
    for (const ind of this.list) if (ind.def.position !== 'pane' && this.shown(ind) && ind.result) this.tagsFor(ctx, p, ind);
  }
  tagsFor(ctx, p, ind) {
    const ch = this.ch;
    (ind.result.plots || []).forEach((pl, k) => {
      if (pl.visible === false || pl.priceLabel === false || !pl.values || !pl.values.length) return;
      const v = pl.values[pl.values.length - 1]; if (!finite(v)) return;
      const y = ch.y(p, v); if (y < p.top + 6 || y > p.top + p.h - 6) return;
      const c = resolveColor(pl.colors && pl.colors[pl.colors.length - 1]) || plotColor(pl, k);
      ctx.fillStyle = c; roundRectFill(ctx, ch.plotW + 3, Math.round(y - 9), 74, 18, TAG_RADIUS);
      ctx.fillStyle = textOn(c); ctx.font = font(11, 600); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(p.kind === 'main' ? v.toFixed(ch.decimals) : ch.fmtAxis(p, v), ch.plotW + 9, y);
    });
  }
  valuesAt(ind, i) {
    const r = ind.result; if (!r) return [];
    const n = this.ch.bars.length;
    return (r.plots || []).filter(pl => pl.visible !== false && pl.values).map((pl, k) => {
      const off = n - pl.values.length;
      return { title: pl.title || pl.id, v: pl.values[i - off], color: resolveColor(pl.colors && pl.colors[i - off]) || plotColor(pl, k) };
    });
  }
}

function textOn(c) {
  let r = 200, g = 200, b = 200;
  const m = /^#([0-9a-f]{6})/i.exec(c);
  if (m) { const n = parseInt(m[1], 16); r = n >> 16; g = (n >> 8) & 255; b = n & 255; }
  else { const k = String(c).match(/\d+(\.\d+)?/g); if (k && k.length >= 3) [r, g, b] = k.map(Number); }
  return (0.299 * r + 0.587 * g + 0.114 * b) > 140 ? '#121214' : '#ffffff';
}
function fmtStat(v, f, dec) {
  if (f === 'percent') return (v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0) + '%';
  if (f === 'price') return v.toFixed(dec);
  if (f === 'signedSi') return (v > 0 ? '+' : '') + fmtVol(v);
  if (f === 'raw') return Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2);
  return fmtVol(v);
}
