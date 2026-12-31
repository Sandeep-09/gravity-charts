import { stockChartDefaults, isStockId, autoRowTicks } from '../data/watchlist.js';
import { switchChartSymbol } from '../data/chart-settings.js';
// Chart engine: one instance per chart cell. Canvas 2D, index-based time axis, panes, interactions.
import { T, font } from './theme.js';
import { resolveColor } from './theme-roles.js';
import { hub, fpRows, timing, API } from '../data/hub.js';
import { Emitter, clamp, lowerBound, fmtPrice, fmtHMS, localParts, tzOffset, nextBarTime, sessionStart, MONTHS } from '../util.js';
import { drawFootprint, drawFootprintCompact, footprintGeometry, drawProfiles, drawBubbles, drawCVDPane, cvdRange, drawDevelopingProfile, drawDeltaProfile, drawBookProfile } from './orderflow.js';
import { adaptiveFootprint, hasFootprintRows } from './adaptive-footprint.js';
import { STUDY, studyOn, studyVisible, studyInputs, studySettings, studyDefaults } from './studies.js';
import { studyStatus } from './indicator-status.js';
import { normalizeTfs, shownOn } from './indicator-visibility.js';
import { applySnapshot, packInputs } from './indicator-inputs.js';
import { drawBox } from './canvas-ui.js';
import { presets } from '../data/indicator-presets.js';
import { mountMbo } from './mbo/index.js';
import { mountMboTools } from './mbo-tools/index.js';
import { bindFootprintLens, drawFootprintOverlay } from './footprint-paint.js';
import { HeatLayer } from './heatmap.js';
import { IndicatorSet } from './indicators.js';
import { Drawings } from './drawings.js';
import { Legend } from './legend.js';
import { SessionProfiles } from '../data/session-profile.js';
import { SessionProfileLayer } from './session-profile-layer.js';
import { drawLVNZones } from './lvn-overlay.js';
import { LvnLayer } from './lvn-layer.js';
import { fitTPOView } from './market-profile-renderer.js';
import { drawType } from './types/index.js';
import { scaleMode, toScale, fromScale, fmtScale, paneY, paneValue, scaleRange, tiedSpacing, fitSlots, drawUpright } from './types/scale.js';
import { markMode, hasLabel, hasLine, axisLevels, spreadLabels } from './types/axis-marks.js';
import { sessionBands, bandAt, inRegularHours, runs, marketState, nextOpen, closedNote } from './types/sessions.js';
import { clockHM, clockHMS, clockCrosshair } from './types/clock.js';
import { paneKeys, arrangePanes, bindPaneDrag } from './types/panes.js';
import { CompareSet, MAX_COMPARE, COMPARE_COLORS, compareChange } from './types/compare.js';
import { openScaleMenu, openTimeMenu } from './types/menus.js';

const sessionProfiles = new SessionProfiles();
sessionProfiles.setConnected(hub.feed.state === 'open');
hub.feed.on('state', state => sessionProfiles.setConnected(state === 'open'));

export const AXIS_W = 80;
export const TIME_H = 30;
const SOLO_HEAD = 46; // the title row above an indicator that is shown alone
const MIN_SPACING = 1, MAX_SPACING = 420, DEFAULT_SPACING = 6, RIGHT_BARS = 5;

// Trading calendars for the "closed, reopens in" note, fetched once a chart shows it.
const calendars = { data: null, at: -Infinity };
function loadCalendars(done) {
  if (Date.now() - calendars.at < (calendars.data ? 6 * 3600000 : 60000)) return;
  calendars.at = Date.now();
  API('holidays').then(r => { if (r?.exchanges) { calendars.data = r.exchanges; done(); } }).catch(e => console.warn('holidays', e));
}
const itemsOf = p => p.items || [p];

// ---------------------------------------------------------- frame scheduler (one rAF for all charts)
const pending = new Set();
let rafId = 0;
function schedule(c) {
  pending.add(c);
  if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; const list = [...pending]; pending.clear(); for (const ch of list) ch.frame(); });
}

export class Chart extends Emitter {
  constructor(host, settings, app) {
    super();
    this.app = app;
    settings.studyInputs={...settings.studyInputs,bubbles:{min:settings.root==='GC'?30:50,...settings.studyInputs?.bubbles}};
    if (isStockId(settings.root) && !settings.stockDefaultsApplied) { const meta = hub.meta(settings.root); if (meta) { stockChartDefaults(settings, meta, meta.lastPrice); settings.stockDefaultsApplied = true; } }
    this.s = settings; // persisted settings object (mutated in place, app saves)
    this.el = document.createElement('div');
    this.el.className = 'chart-cell';
    this.el.tabIndex = -1;
    this.main = document.createElement('canvas'); this.main.className = 'c-main';
    this.over = document.createElement('canvas'); this.over.className = 'c-over';
    this.el.append(this.main, this.over);
    host.append(this.el);
    this.ctx = this.main.getContext('2d');
    this.octx = this.over.getContext('2d');
    this.dpr = window.devicePixelRatio || 1;
    this.W = 0; this.H = 0;
    this.spacing = settings.spacing || DEFAULT_SPACING;
    this.ro = null; // right offset in bars (set on first data)
    this.panes = [];
    this.mouse = null; // {x,y}
    this.hoverIdx = -1;
    this.dirtyMain = true; this.dirtyOver = true;
    this.heat = new HeatLayer(this);
    this.inds = new IndicatorSet(this);
    this.drawings = new Drawings(this);
    this.legend = new Legend(this);
    this.compare = new CompareSet(this, hub);
    bindPaneDrag(this, this.legend.panesEl);
    this.noteTimer = setInterval(() => { if (this.s.closedNote) this.legend.updateThrottled(); }, 20000);
    this.liveBtn = document.createElement('button');
    this.liveBtn.className = 'to-live hidden'; this.liveBtn.title = 'Scroll to the live bar';
    this.liveBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 17 5-5-5-5"/><path d="m13 17 5-5-5-5"/></svg>';
    this.liveBtn.onclick = () => { this.scrollToLive(); };
    this.el.append(this.liveBtn);
    this.applyAxisSide();
    this.loading = document.createElement('div'); this.loading.className = 'chart-loading';
    this.loading.innerHTML = '<div class="skel">' + Array.from({ length: 28 }, (_, i) => `<i style="height:${18 + Math.round(40 * Math.abs(Math.sin(i * 0.9)))}%"></i>`).join('') + '</div>';
    this.el.append(this.loading);
    this.layerBar = document.createElement('div'); this.layerBar.className = 'layer-loading hidden';
    this.layerBar.innerHTML = '<span class="shimmer"></span><span class="lbl"></span>';
    this.el.append(this.layerBar);
    this.sessionProfile = new SessionProfileLayer(sessionProfiles, () => { this.invalidate(); this.legend.updateThrottled(); });
    this.lvnLayer = new LvnLayer(() => { this.invalidate(); this.legend.updateThrottled(); });
    this.releaseLens = bindFootprintLens(this);
    this.bindInput();
    this.ro_ = new ResizeObserver(() => this.resize());
    this.ro_.observe(this.el);
    this.attach();
  }

  // ------------------------------------------------------------------ data binding
  get meta() { return hub.meta(this.s.root) || this.sym.meta; }
  get tick() { return this.sym.meta.tick; }
  get decimals() { return this.sym.meta.decimals; }
  get bars() { return this.series ? this.series.bars : []; }
  get tfms() {
    if (this.s.tf > 0) return this.s.tf * 1000;
    // Tick/range bars have no fixed duration. Estimate only for projection beyond loaded bars.
    const bars = this.series?.bars || [], count = Math.min(24, bars.length - 1);
    const span = count > 0 && bars.at(-1).t - bars.at(-count - 1).t;
    return span > 0 ? Math.max(1, Math.round(span / count)) : 1000;
  }
  slotMs(i) {
    return typeof this.s.tf === 'string' && this.bars[i + 1]
      ? Math.max(1, this.bars[i + 1].t - this.bars[i].t) : this.tfms;
  }

  attach() {
    this.detach();
    this._footprintView = 'off'; this._footprintGeometry = null;
    const root = this.s.root;
    hub.subscribe(root);
    this.sym = hub.sym(root);
    // first page sized to the screen (the rest pages in as you pan)
    const w = this.W || this.el.getBoundingClientRect().width || 1200;
    hub.barsHint = Math.ceil(Math.max(200, w - AXIS_W) / this.spacing) + 60;
    this.series = hub.getSeries(root, this.s.tf);
    this.mbo = mountMbo(this, this.app.mboSource);
    this.mboTools = mountMboTools(this, null, {
      source: this.app.mboSource, storageKey: 'mboTools.' + this.app.ws.id + '.' + this.app.ws.charts.indexOf(this.s)
    });
    this.offs = [
      this.series.on('reset', () => this.onReset()),
      this.series.on('prepend', n => { this.inds.recompute(); this.applyKeptRange(); this.invalidate(); this.legend.update(); void n; }),
      this.series.on('update', appended => this.onLive(appended)),
      this.sym.on('bigreset', () => this.invalidate()),
      this.sym.on('bigtrade', () => this.invalidate()),
      this.sym.on('heat', m => this.heat.onLive(m)),
      this.sym.on('book', () => { if (this.studyVis('obprof') || markMode(this.s, 'bidAsk') !== 'off') this.invalidate(); }),
      this.series.on('loading', () => this.updateLoading()),
      this.sym.on('loading', () => { this.updateLoading(); this.legend.updateThrottled(); }),
      this.sym.on('tapeload', () => { this.inds.recompute(); this.legend.updateThrottled(); this.invalidate(); }),
    ];
    this.subRoot = root;
    this.ro = null;
    this.compare.sync();
    this.heat.reset();
    this.drawings.load();
    this.loading.classList.toggle('hidden', this.series.ready);
    if (this.series.ready) this.onReset();
    this.legend.render();
    this.invalidate();
  }
  detach() {
    this.mbo?.close(); this.mboTools?.close();
    this.compare?.sync(false);
    this.sessionProfile?.close();
    this.lvnLayer?.close();
    if (this.offs) for (const f of this.offs) f();
    this.offs = null;
    if (this.series) { this.series.release(); this.series = null; }
    if (this.subRoot) { hub.unsubscribe(this.subRoot); this.subRoot = null; }
  }
  destroy() { this.releaseLens(); clearInterval(this.noteTimer); this.detach(); this.inds.close(); this.ro_.disconnect(); this.legend.destroy(); this.el.remove(); pending.delete(this); }

  // slim per-layer loading line + label (bars, tape, history, big trades, heatmap)
  updateLoading() {
    const L = [];
    const se = this.series;
    if (se && se.loading === 'bars') L.push('candles');
    if (se && se.loading === 'tape') L.push('live bar');
    const hist = se && se.loadingMore;
    if (this.sym && this.sym.bigLoading > 0 && this.studyVis('bubbles')) L.push('big trades');
    if (this.sym && this.sym.tapeLoading && this.inds.list.some(x => x.def.needs && x.def.needs.includes('trades'))) L.push('prints');
    if (this.heat && (this.heat.inflight || this.heat.timer && this.heat.pending) && (this.studyVis('heatmap') || this.s.type === 'heatmap')) L.push('heatmap');
    if (!L.length && timing.firstCandles && !timing.full && this.app.active === this) { timing.full = Math.round(performance.now()); if (this.app._swLoadedFn) setTimeout(this.app._swLoadedFn, 500); }
    if (hist) L.push('history');
    this.layerBar.classList.toggle('hidden', !L.length);
    this.layerBar.querySelector('.lbl').textContent = L.length ? 'Loading ' + L.join(' · ') + '…' : '';
  }

  onReset() {
    if (this.s.stockAutoRowPending && this.bars.length) { this.s.studyInputs.footprint.rowTicks = autoRowTicks(this.bars.at(-1).c, this.tick); this.s.stockAutoRowPending = false; this.emit('settings'); }
    this.loading.classList.add('hidden');
    const n = this.bars.length;
    if (this.ro == null) this.ro = this.s.type === 'footprint' && this.spacing >= 40 ? 1 : RIGHT_BARS;
    this.applyKeptRange();
    // big trades for what is on screen (plus a margin); older ones load as you pan
    const a0 = n ? Math.max(0, Math.floor(this.idxAtX(0)) - 50) : 0;
    this.sym.loadBig(Math.max(n ? this.bars[0].t : 0, n ? this.bars[a0].t : Date.now() - 6 * 3600000));
    this.inds.recompute();
    for (const p of this.panes) p.auto = true;
    if (isStockId(this.s.root)) this.legend.render(); else this.legend.update();
    this.invalidate();
    this.emit('data');
    this.updateLoading();
  }
  onLive(appended) {
    if (appended && this.ro != null) {
      // stay pinned to the live edge if it is visible; otherwise keep the view still
      const last = this.bars.length - 1;
      const lastVisible = this.idxAtX(this.plotW) >= last - 1 - appended;
      if (!lastVisible) this.ro -= appended;
    }
    this.inds.liveUpdate(appended);
    this.invalidate();
    this.legend.updateThrottled();
    this.emit('live');
  }

  setSymbol(root) {
    if (root === this.s.root) return;
    this.inds.close();switchChartSymbol(this.s,root);
    this.app.syncBigTradeThresholds();
    this.spacing = this.s.spacing || DEFAULT_SPACING;
    this.inds = new IndicatorSet(this);
    this.attach(); if (this.app.active === this) hub.focus(root); this.emit('settings');
  }
  setTf(tf) {
    if (tf === this.s.tf) return;
    this.keepRangeFor(tf);
    this.s.tf = tf;
    this.layout(); // which indicators have a pane depends on the interval
    this.attach(); this.emit('settings');
  }
  // Keep the visible time range across an interval change (s.keepRange). At the live edge only the start is kept.
  keepRangeFor(tf) {
    this._keep = null;
    if (!this.s.keepRange || !this.bars.length || this.ro == null) return;
    this._keep = { from: this.timeAtX(0), to: this.lastInView() ? null : this.timeAtX(this.plotW) };
    if (tf > 0 && this.s.tf > 0) this.spacing = clamp(this.spacing * tf / this.s.tf, MIN_SPACING, MAX_SPACING); // sizes the first page of bars
  }
  applyKeptRange() {
    const k = this._keep, n = this.bars.length;
    if (!k || !n) return;
    const to = k.to == null ? n - 0.5 + RIGHT_BARS : this.idxAtTime(k.to) - 0.5;
    const v = fitSlots(this.idxAtTime(k.from) - 0.5, to, n, this.plotW, MIN_SPACING, MAX_SPACING);
    this.spacing = this.s.spacing = v.spacing; this.ro = v.ro;
    if (this.bars[0].t <= k.from || v.spacing === MIN_SPACING) this._keep = null; // older bars will not change it
  }
  setType(type) {
    this._footprintView = 'off'; this._footprintGeometry = null;
    const wasFp = this.s.type === 'footprint';
    // footprint and TPO bring their own bar width; the earlier one returns with the next ordinary type
    const fitted = t => t === 'footprint' || t === 'tpo', wasFitted = fitted(this.s.type);
    if (type === 'footprint' && !wasFp) this.s.prevType = this.s.type;
    if (fitted(type) && !wasFitted) this.s.prevSpacing = this.spacing;
    this.s.type = type;
    if (wasFitted && !fitted(type)) { this.spacing = this.s.prevSpacing || DEFAULT_SPACING; this.s.spacing = this.spacing; this.ro = RIGHT_BARS; this.resetPrice(); }
    if (type === 'tpo') {
      const v = fitTPOView(this.bars, this.sym.meta.symbol || this.s.root, this.plotW);
      if (v) { this.spacing = this.s.spacing = v.spacing; this.ro = v.rightOffset; }
      this.resetPrice();
    }
    if (type === 'footprint') {
      if (this.s.studyHidden) delete this.s.studyHidden.footprint;
      // readable cells right away: ~100 px per bar, anchored at the live edge, price auto-fit
      this.spacing = 100; this.s.spacing = 100; this.ro = 1; this.resetPrice();
      this.clampView();
    }
    this.invalidate(); this.legend.render(); this.emit('settings');
  }
  // ---- built-in order-flow studies (studies.js)
  studyOn(id) { return studyOn(this.s, id); }
  studyVis(id) { return studyVisible(this.s, id); }
  studyIn(id) { return studyInputs(this.s, id); }
  studySettings(id) { return studySettings(this.s, id); }
  studyStatus(id) {
    const { hasVolume } = this.inds.facts();
    return studyStatus(STUDY[id], { visible: !this.s.studyHidden?.[id], tfs: this.s.studyTfs?.[id], tf: this.s.tf, hasVolume });
  }
  // tfs: the intervals it shows on, null for all, undefined to leave them alone
  setStudy(id, on, inputs, tfs) {
    const st = STUDY[id], s = this.s;
    if (on && !inputs) {
      const mine = !this.studyOn(id) && !hasOwnSettings(s, st) && presets.defaultFor('study:' + id);
      if (mine) {
        const set = applySnapshot(st, studyDefaults(id, s.root), mine, this.studyIn(id));
        inputs = packInputs(st, set.inputs, set.own); tfs = mine.tfs || null;
      }
      // switching it on from a menu or shortcut has to show it here
      const now = tfs === undefined ? s.studyTfs?.[id] : tfs;
      if (!shownOn(now, s.tf)) tfs = [...now, s.tf];
    }
    if (tfs !== undefined) {
      const list = normalizeTfs(tfs);
      s.studyTfs = { ...(s.studyTfs || {}) };
      if (list) s.studyTfs[id] = list; else delete s.studyTfs[id];
    }
    if (inputs) {
      if(id==='footprint'&&inputs.rowTicks!==undefined)s.stockAutoRowPending=false;
      s.studyInputs = { ...(s.studyInputs || {}), [id]: inputs };
      if (id === 'bubbles' && inputs.min) this.app.setBigMin(s.root, Math.max(1, +inputs.min),this);
      if (id === 'heatmap') this.heat.reset();
      if (id === 'footprint') this.inds.recompute(); // the imbalance count follows its row size
      this._vp = null; this._dsp = null;
    }
    if (on != null) {
      if (on && s.studyHidden) delete s.studyHidden[id];
      if (st.flag === 'type:footprint') {
        if (on && s.type !== 'footprint') return this.setType('footprint');
        if (!on && s.type === 'footprint') return this.setType(s.prevType && s.prevType !== 'footprint' ? s.prevType : 'candles');
      } else s[st.flag] = !!on;
    }
    this.layout(); this.invalidate(); this.legend.render(); this.emit('settings');
  }
  toggleStudyHidden(id) {
    const s = this.s; s.studyHidden = { ...(s.studyHidden || {}) };
    if (s.studyHidden[id]) delete s.studyHidden[id]; else s.studyHidden[id] = true;
    this.layout(); this.invalidate(); this.legend.render(); this.emit('settings');
  }
  activeStudies() { return Object.keys(STUDY).filter(id => this.studyOn(id) && (!this.inds.hidesPrice() || STUDY[id].position === 'pane')); }
  setOpt(k, v) {
    this.s[k] = v;
    if (k === 'axisSide') this.applyAxisSide();
    if (k === 'invertScale' && this.panes[0]) this.panes[0].auto = true;
    this.layout(); this.invalidate(); this.legend.render(); this.emit('settings');
  }
  // ---- compared symbols
  addCompare(root) {
    const list = this.s.compare || [];
    if (root === this.s.root || list.length >= MAX_COMPARE || list.some(c => c.root === root)) return false;
    const color = COMPARE_COLORS.find(c => !list.some(x => x.color === c));
    this.setCompare([...list, { root, color }]);
    return true;
  }
  removeCompare(root) { this.setCompare((this.s.compare || []).filter(c => c.root !== root)); }
  setCompare(list) { this.s.compare = list; this.compare.sync(); this.setOpt('compare', list); }
  /** For the legend: [{ root, color, change }] at bar i, in percent since the left edge. */
  compareRows(i) {
    const held = this.compare?.held.length ? this.visRange() : null;
    if (!held) return [];
    return this.compare.lines(...held).map(l => ({ root: l.root, color: T[l.color], change: compareChange(l.closes, clamp(i - held[0], 0, l.closes.length - 1)) }));
  }
  /** "Closed, reopens in 3h 5m", or '' while the market is open or the note is off. */
  closedNote() {
    if (!this.s.closedNote) return '';
    loadCalendars(() => this.legend.updateThrottled());
    const now = Date.now() + (this.app.clockSkew || 0), meta = { ...this.meta, root: this.s.root }, cal = calendars.data;
    if (marketState(now, meta, cal).open) { this._reopen = null; return ''; }
    const c = this._reopen;
    if (!c || c.cal !== cal || c.root !== meta.root || !c.open || c.open.at <= now) this._reopen = { cal, root: meta.root, open: nextOpen(now, meta, cal) };
    return closedNote(now, meta, cal, this._reopen.open);
  }

  // ------------------------------------------------------------------ geometry
  resize() {
    const r = this.el.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.W = Math.max(50, Math.floor(r.width)); this.H = Math.max(50, Math.floor(r.height));
    for (const c of [this.main, this.over]) {
      c.width = Math.round(this.W * this.dpr); c.height = Math.round(this.H * this.dpr);
      c.style.width = this.W + 'px'; c.style.height = this.H + 'px';
    }
    this.layout();
    this.legend?.render();
    if (this.ro == null && this.bars.length) this.ro = RIGHT_BARS;
    this.dirtyMain = this.dirtyOver = true;
    this.frame();
  }
  get plotW() { return this.W - AXIS_W; }
  get plotH() { return this.H - TIME_H; }
  // All drawing uses x from 0 to plotW for the plot and plotW to W for the price axis. With the axis on the left the
  // canvas is shifted (space) and the pointer is mapped back (localX).
  get axisLeft() { return this.s.axisSide === 'left'; }
  get plotLeft() { return this.axisLeft ? AXIS_W : 0; }
  space(ctx, axis) { ctx.setTransform(this.dpr, 0, 0, this.dpr, (this.axisLeft ? axis ? -this.plotW : AXIS_W : 0) * this.dpr, 0); }
  localX(x, inPlot) { return !this.axisLeft ? x : inPlot || x >= AXIS_W ? x - AXIS_W : this.plotW + x; }
  applyAxisSide() {
    this.legend.el.style.left = this.plotLeft ? 12 + AXIS_W + 'px' : '';
    this.legend.panesEl.style.left = this.plotLeft ? AXIS_W + 'px' : '';
    this.liveBtn.style.right = this.plotLeft ? '12px' : '';
  }
  layout() {
    const old = new Map(this.panes.map(p => [p.id, p]));
    const subs = [];
    const parts = new Map(), solo = this.inds.solo;
    if (!solo && this.studyVis('cvd')) parts.set('cvd', { id: 'cvd', kind: 'cvd' });
    const keys = paneKeys(this.inds.list);
    this.inds.list.forEach((ind, i) => { if (ind.def.position === 'pane' && (!solo || solo === ind)) parts.set(keys[i], { id: 'ind:' + ind.uid, kind: 'ind', ind }); });
    for (const group of arrangePanes([...parts.keys()], this.s.paneLayout)) {
      const items = group.map(k => parts.get(k));
      subs.push({ ...items[0], keys: group, items });
    }
    const ph = this.plotH;
    const defH = clamp(Math.round(ph * 0.17), 64, 150);
    const hs = subs.map(s => (s.kind === 'ind' && this.inds.paneHeight(s.ind)) || defH);
    let total = hs.reduce((x, y) => x + y, 0);
    if (total > ph * 0.6) { const k = ph * 0.6 / total; for (let i = 0; i < hs.length; i++) hs[i] = Math.floor(hs[i] * k); total = hs.reduce((x, y) => x + y, 0); }
    // one indicator alone: its pane takes the chart, and the price pane is only the title row
    if (solo?.def.position === 'pane') { hs[0] = Math.max(1, ph - SOLO_HEAD); total = hs[0]; }
    const mainH = ph - total;
    const panes = [{ id: 'main', kind: 'main', top: 0, h: mainH }];
    let y = mainH;
    subs.forEach((s, i) => { panes.push({ ...s, top: y, h: hs[i] }); y += hs[i]; });
    for (const p of panes) {
      const o = old.get(p.id);
      p.auto = o ? o.auto : true; p.lo = o ? o.lo : 0; p.hi = o ? o.hi : 1;
    }
    this.panes = panes;
  }
  paneGroups() { return this.panes.filter(p => p.keys).map(p => p.keys); }
  paneKeyOf(uid) { return paneKeys(this.inds.list)[this.inds.list.findIndex(x => x.uid === uid)]; }
  // a table fills its pane, so it cannot share one
  canMerge(key) { return key === 'cvd' || this.inds.list[paneKeys(this.inds.list).indexOf(key)]?.def.display !== 'table'; }
  setPaneLayout(groups) { for (const p of this.panes) if (p.kind !== 'main') p.auto = true; this.setOpt('paneLayout', groups); }
  pane(id) { return this.panes.find(p => p.id === id); }
  paneAt(y) { return (this.inds.solo?.def.position === 'pane' ? this.panes.slice(1) : this.panes).find(p => y >= p.top && y < p.top + p.h) || null; }

  // x mapping
  xAt(i) { return this.plotW - (this.bars.length - 1 + this.ro - i + 0.5) * this.spacing; }
  idxAtX(x) { return this.bars.length - 1 + this.ro + 0.5 - (this.plotW - x) / this.spacing; }
  visRange() {
    const n = this.bars.length;
    return [Math.max(0, Math.floor(this.idxAtX(0))), Math.min(n - 1, Math.ceil(this.idxAtX(this.plotW)))];
  }
  timeAtIdx(i) {
    const b = this.bars, n = b.length;
    if (!n) return Date.now();
    if (i >= 0 && i < n) return b[Math.floor(i)].t + (i - Math.floor(i)) * this.slotMs(Math.floor(i));
    if (i >= n) return b[n - 1].t + (i - (n - 1)) * this.tfms;
    return b[0].t + i * this.tfms;
  }
  // float bar index for an epoch time (bar slot j covers [t_j, t_j + tf))
  idxAtTime(t) {
    const b = this.bars, n = b.length;
    if (!n) return 0;
    if (t >= b[n - 1].t) return n - 1 + (t - b[n - 1].t) / this.tfms;
    if (t < b[0].t) return (t - b[0].t) / this.tfms;
    let j = lowerBound(b, t + 1, x => x.t) - 1;
    const f = Math.min(0.999, (t - b[j].t) / this.slotMs(j));
    return j + f;
  }
  // x for an epoch time: left edge of the bar slot + fraction
  xAtTime(t) { return this.xAt(this.idxAtTime(t)) - this.spacing / 2; }
  timeAtX(x) { return this.timeAtIdx(this.idxAtX(x) + 0.5); }

  // y mapping per pane (main pane may be log)
  fwd(p, v) { return p.log ? Math.log(Math.max(1e-9, v)) : v; }
  inv(p, v) { return p.log ? Math.exp(v) : v; }
  y(p, v) { return paneY(p, this.fwd(p, v)); }
  vAtY(p, y) { return this.inv(p, paneValue(p, y)); }
  py(v) { return this.y(this.panes[0], v); }

  // ------------------------------------------------------------------ autoscale
  autoscale() {
    const [a, b] = this.visRange();
    this.inds.viewChanged(a,b);
    const bars = this.bars;
    const mp = this.panes[0];
    mp.log = !!this.s.log; mp.flip = !!this.s.invertScale;
    // percent and index count from the first close in view; without a positive one the axis stays in prices
    mp.base = bars[a]?.c; mp.mode = mp.base > 0 ? scaleMode(this.s) : 'price';
    if (mp.auto && bars.length && b >= a) {
      let lo = Infinity, hi = -Infinity;
      if (!this.inds.hidesPrice()) for (let i = a; i <= b; i++) { const x = bars[i]; if (x.l < lo) lo = x.l; if (x.h > hi) hi = x.h; }
      const ov = this.inds.overlayRange(a, b);
      if (ov) { lo = Math.min(lo, ov[0]); hi = Math.max(hi, ov[1]); }
      const cmp = this.compare?.range(a, b);
      if (cmp && !this.inds.hidesPrice()) { lo = Math.min(lo, cmp[0]); hi = Math.max(hi, cmp[1]); }
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      if (hi - lo < this.tick * 4) { hi += this.tick * 2; lo -= this.tick * 2; }
      // Reserve candidate footprint space independently of the last render mode.
      // Otherwise the mode changes the scale, which can flip readability every frame.
      const fp = this.s.type === 'footprint' && this.studyVis('footprint') && !this.inds.hidesPrice()
        && this.spacing >= (this.studyIn('footprint').zoomBehavior === 'Always footprint' ? 3 : 60);
      // Keep a small label margin; expanding studies must not squeeze the chart.
      const topM = fp ? Math.min(0.18, Math.max(0.08, (this.legendBottom() + 10 - mp.top) / mp.h)) : 0.08, botM = fp ? 0.1 : 0.08;
      const flo = this.fwd(mp, lo), fhi = this.fwd(mp, hi);
      const span = (fhi - flo) / (1 - topM - botM);
      mp.hi = fhi + span * (mp.flip ? botM : topM); mp.lo = flo - span * (mp.flip ? topM : botM);
    }
    for (const p of this.panes) {
      if (p.kind === 'main' || !p.auto) continue;
      let r = null;
      for (const it of itemsOf(p)) {
        const q = it.kind === 'cvd' ? cvdRange(this, a, b) : it.kind === 'ind' ? this.inds.paneRange(it.ind, a, b) : null;
        if (q && isFinite(q[0]) && isFinite(q[1])) r = r ? [Math.min(r[0], q[0]), Math.max(r[1], q[1])] : q;
      }
      if (r && isFinite(r[0]) && isFinite(r[1])) {
        let [lo, hi] = r; if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
        const pad = (hi - lo) * 0.1; p.lo = lo - pad; p.hi = hi + pad;
      }
    }
  }

  // bottom of the legend block in chart pixels (cached; the legend re-renders on its own events)
  legendBottom() {
    const el = this.legend && this.legend.el;
    if (!el || !el.offsetParent) return 0;
    const values = el.querySelector('.lg-ohlc');
    const title = el.querySelector('.lg-title');
    const bottom = values?.offsetHeight ? values.getBoundingClientRect().bottom : title?.getBoundingClientRect().bottom;
    return Number.isFinite(bottom) ? bottom - this.el.getBoundingClientRect().top : el.offsetTop + el.offsetHeight;
  }
  footprintView() { return this._footprintView || (this.s.type === 'footprint' ? 'candles' : 'off'); }
  resolveFootprintView(hidePrice = false) {
    this._footprintGeometry = null;
    let view = 'off';
    if (!hidePrice && this.s.type === 'footprint' && this.studyVis('footprint')) {
      const geometry = footprintGeometry(this);
      if (this.studyIn('footprint').zoomBehavior === 'Always footprint') {
        view = geometry ? 'footprint' : this.spacing >= 3 ? 'compact' : 'candles';
      } else {
        view = adaptiveFootprint({ spacing: this.spacing, geometry, previous: this.footprintView() });
        if (view === 'footprint') {
          const [a, b] = this.visRange();
          let recorded = false;
          for (let i = a; i <= b && !recorded; i++) recorded = hasFootprintRows(this.bars[i]);
          if (!recorded) view = 'candles';
        }
      }
      if (view === 'footprint') this._footprintGeometry = geometry;
    }
    const changed = this._footprintView !== view;
    this._footprintView = view;
    return changed;
  }
  fpMode() { return this.footprintView() === 'footprint'; }
  fpCompact() { return this.footprintView() === 'compact'; }

  // ------------------------------------------------------------------ view ops
  clampView() {
    const n = this.bars.length;
    const vis = this.plotW / this.spacing;
    this.ro = clamp(this.ro, -(n - 3), vis - 3);
    // page older history in well before the left edge comes into view (about one screen ahead)
    const first = this.idxAtX(0);
    if (first < Math.max(300, vis * 1.5) && this.series && this.series.ready && !this.series.buffer) this.series.loadMore(vis);
    const lastX = this.xAt(n - 1);
    this.liveBtn.classList.toggle('hidden', !(n && lastX < this.plotW * 0.6 && this.ro < -3) && !(n && lastX < 0));
  }
  zoomAt(x, factor) {
    const i = this.idxAtX(x), before = this.spacing, mp = this.panes[0];
    this._keep = null;
    this.spacing = clamp(this.spacing * factor, MIN_SPACING, MAX_SPACING);
    if (this.s.lockRatio && this.spacing !== before) { mp.auto = false; [mp.lo, mp.hi] = scaleRange(mp.lo, mp.hi, before / this.spacing); }
    this.ro = i - (this.bars.length - 1) - 0.5 + (this.plotW - x) / this.spacing;
    this.s.spacing = this.spacing;
    this.emit('settings');
    this.clampView(); this.invalidate();
  }
  // Price zoom from the axis. With the ratio locked the bar width follows, and its limits also limit the price.
  zoomPrice(pane, { lo, hi, sp }, factor, at) {
    pane.auto = false;
    if (this.s.lockRatio && pane.kind === 'main') {
      const t = tiedSpacing(sp, factor, MIN_SPACING, MAX_SPACING);
      factor = t.factor; this._keep = null;
      this.spacing = this.s.spacing = t.spacing; this.emit('settings');
    }
    [pane.lo, pane.hi] = scaleRange(lo, hi, factor, at);
    this.invalidate(); this.legend.render();
  }
  zoomTo(sp) { this.zoomAt(this.plotW - this.ro * this.spacing - this.spacing, sp / this.spacing); }
  pan(dx) { this._keep = null; this.ro -= dx / this.spacing; this.clampView(); this.invalidate(); }
  scrollToLive() { this._keep = null; this.ro = RIGHT_BARS; this.clampView(); this.invalidate(); }
  resetView() { this.spacing = this.s.type === 'footprint' ? 96 : DEFAULT_SPACING; this.s.spacing = this.spacing; this.resetPrice(); this.scrollToLive(); this.emit('settings'); }
  lastInView() { const n = this.bars.length; return n > 0 && this.xAt(n - 1) <= this.plotW && this.xAt(n - 1) >= 0; }
  resetPrice() { for (const p of this.panes) p.auto = true; this.invalidate(); }

  invalidate() { this.dirtyMain = true; this.dirtyOver = true; schedule(this); }
  invalidateOverlay() { this.dirtyOver = true; schedule(this); }

  // ------------------------------------------------------------------ render
  frame() {
    if (!this.W) return;
    if (this.dirtyMain) { this.dirtyMain = false; this.drawMain(); }
    if (this.dirtyOver) { this.dirtyOver = false; this.drawOverlay(); }
  }

  drawMain() {
    const ctx = this.ctx, dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = T.bg; ctx.fillRect(0, 0, this.W, this.H);
    this.space(ctx);
    if (this.ro == null || !this.series) return this.drawFrameLines();
    this.clampView();
    this.autoscale();
    const mp = this.panes[0];
    const [a, b] = this.visRange();
    const hidePrice = this.inds.hidesPrice();
    const footprintChanged = this.resolveFootprintView(hidePrice);
    const pw = this.plotW;

    // main pane; layers that only draw the right way up go through upright() on an inverted scale
    const upright = draw => drawUpright(ctx, mp, draw);
    const solo = this.inds.solo;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, mp.top, pw, mp.h); ctx.clip();
    if (!hidePrice && (this.studyVis('heatmap') || this.s.type === 'heatmap')) upright(() => this.heat.draw(ctx, mp, a, b));
    const marksPane = hidePrice || this.app.replay?.active ? null : mp;
    this.mboTools?.depth(ctx, marksPane, a, b);
    this.drawSessionShade(ctx, mp, a, b);
    if (this.s.grid) this.drawGrid(ctx, mp);
    this.drawSessionMarks(ctx, a, b);
    const last = this.bars[b];
    const viewTs = last ? (b === this.bars.length - 1 ? Math.max(last.t, this.sym.lastTs || last.t) : last.t) : NaN;
    this.sessionProfile.update({ ts: viewTs, meta: this.sym.meta, tf: this.s.tf, svpOn: !hidePrice && this.studyVis('svp'), svpInputs: this.studyIn('svp') });
    this.lvnLayer.update({ ts: viewTs, meta: this.sym.meta, tf: this.s.tf, on: !hidePrice && this.studyVis('lvn') });
    if (!hidePrice && this.studyVis('lvn')) upright(() => drawLVNZones(this, ctx, mp));
    if (!hidePrice && (this.studyVis('svp') || this.studyVis('vvp'))) upright(() => drawProfiles(this, ctx, mp, a, b));
    if (!hidePrice && this.studyVis('dprof')) upright(() => drawDeltaProfile(this, ctx, mp, a, b));
    if (!hidePrice && this.studyVis('obprof')) upright(() => drawBookProfile(this, ctx, mp));
    const fp = !hidePrice && this.fpMode(), fpc = !hidePrice && !fp && this.fpCompact();
    if (!solo && this.s.volume !== false && !fp && !this.inds.hidesVolumeBars()) this.drawVolume(ctx, mp, a, b);
    this.inds.drawBehind?.(ctx, mp, a, b);
    if (hidePrice) { /* The optional TPO surface owns the price pane. */ }
    else if (fp) upright(() => drawFootprint(this, ctx, mp, a, b, this._footprintGeometry));
    else if (fpc) upright(() => drawFootprintCompact(this, ctx, mp, a, b));
    else this.drawPrice(ctx, mp, a, b);
    if (!hidePrice) this.compare?.draw(ctx, mp, a, b);
    if (!hidePrice && this.studyVis('dsp')) upright(() => drawDevelopingProfile(this, ctx, mp, a, b));
    this.inds.drawOverlays(ctx, mp, a, b);
    if (!hidePrice && (this.studyVis('bubbles') || this.s.type === 'heatmap')) drawBubbles(this, ctx, mp, a, b);
    const fpHint = !hidePrice && this.s.type === 'footprint' && this.studyIn('footprint').zoomBehavior === 'Always footprint' && !fp;
    if (footprintChanged || this._fpHint !== fpHint) { this._fpHint = fpHint; this.legend.updateThrottled(); }
    this._levels = axisLevels({ s: this.s, bars: this.bars, a, b, root: this.s.root, tf: this.s.tf, prevClose: this.meta?.prevClose, book: this.sym.book });
    if (!solo) {
      this.drawLevelLines(ctx, mp);
      if (hasLine(markMode(this.s, 'last'))) this.drawLastLine(ctx, mp);
      this.drawings.draw(ctx, mp);
    }
    if (marksPane) this.app.paper?.overlay.draw(this, ctx, mp);
    ctx.restore();

    // sub panes
    for (const p of this.panes) {
      if (p.kind === 'main') continue;
      ctx.save(); ctx.beginPath(); ctx.rect(0, p.top, pw, p.h); ctx.clip();
      for (const it of itemsOf(p)) {
        if (it.kind === 'cvd') drawCVDPane(this, ctx, p, a, b);
        else if (it.kind === 'ind') this.inds.drawPane(ctx, p, it.ind, a, b);
      }
      ctx.restore();
    }
    this.space(ctx, true); this.drawPriceAxes(ctx); this.space(ctx);
    this.mbo?.draw(ctx, marksPane, a, b);
    if (marksPane) this.mboTools?.marks(ctx);
    this.drawTimeAxis(ctx, a, b);
    this.drawFrameLines();
    if (!timing.firstCandles && this.bars.length && this.app.active === this) timing.firstCandles = Math.round(performance.now());
  }

  drawFrameLines() {
    const ctx = this.ctx, pw = this.plotW, ph = this.plotH;
    ctx.fillStyle = T.border;
    const x0 = -this.plotLeft;
    ctx.fillRect(this.axisLeft ? -1 : pw, 0, 1, this.H);
    ctx.fillRect(x0, ph, this.W, 1);
    for (const p of this.panes) if (p.top > 0) ctx.fillRect(x0, p.top, this.W, 1);
  }

  drawSessionMarks(ctx, a, b) {
    if (this.s.sessionBreaks === false || this.s.tf >= 3600 * 4 || this.spacing < 1.5) return;
    const bars = this.bars;
    ctx.strokeStyle = T.sessionMark; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
    ctx.beginPath();
    for (let i = Math.max(1, a); i <= b; i++) {
      if (sessionStart(bars[i].t, this.s.root) !== sessionStart(bars[i - 1].t, this.s.root)) {
        const x = Math.round(this.xAt(i) - this.spacing / 2) + 0.5;
        ctx.moveTo(x, 0); ctx.lineTo(x, this.plotH);
      }
    }
    ctx.stroke(); ctx.setLineDash([]);
  }
  // extended-hours shading and session bands, behind everything but the heatmap
  drawSessionShade(ctx, p, a, b) {
    const { shadeExtended, sessionBands: bandsOn } = this.s;
    if (!(shadeExtended || bandsOn) || this.s.tf > 3600) return;
    const meta = { ...this.sym.meta, root: this.s.root };
    const fill = (r, color, alpha) => {
      const x0 = this.xAt(r.from) - this.spacing / 2, w = (r.to - r.from + 1) * this.spacing;
      ctx.globalAlpha = alpha; ctx.fillStyle = color; ctx.fillRect(x0, p.top, w, p.h); ctx.globalAlpha = 1;
      return [x0, w];
    };
    if (bandsOn) {
      const bands = sessionBands(meta);
      ctx.font = font(10, 600); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      for (const r of runs(this.bars, a, b, t => bandAt(t, bands))) {
        const [x0, w] = fill(r, T[r.key.color], 0.07), x = Math.max(0, x0) + 6;
        if (x0 + w - x > ctx.measureText(r.key.name).width + 6) { ctx.fillStyle = T[r.key.color]; ctx.fillText(r.key.name, x, p.top + p.h - 6); }
      }
    }
    if (shadeExtended) for (const r of runs(this.bars, a, b, t => inRegularHours(t, meta) ? null : 1)) fill(r, T.text2, 0.1);
  }
  drawGrid(ctx, p) {
    ctx.fillStyle = T.grid;
    for (const v of this.priceTicks(p).ticks) ctx.fillRect(0, Math.round(this.y(p, v)), this.plotW, 1);
  }

  drawVolume(ctx, p, a, b) {
    const bars = this.bars;
    let max = 0;
    for (let i = a; i <= b; i++) if (bars[i].v > max) max = bars[i].v;
    if (!max) return;
    const hMax = p.h * 0.3, base = p.top + p.h;
    const w = Math.max(1, this.barWidth());
    const up = new Path2D(), dn = new Path2D();
    for (let i = a; i <= b; i++) {
      const x = bars[i];
      const xc = this.xAt(i);
      const h = Math.max(1, x.v / max * hMax);
      const x0 = this.snap(xc - w / 2);
      (x.c >= x.o ? up : dn).rect(x0, this.snap(base - h), Math.max(1 / this.dpr, this.snap(xc + w / 2) - x0), h + 1);
    }
    const dim = this.studyVis('heatmap') || this.s.type === 'heatmap';
    ctx.fillStyle = dim ? T.upVolDim : T.upVol; ctx.fill(up);
    ctx.fillStyle = dim ? T.downVolDim : T.downVol; ctx.fill(dn);
  }

  snap(v) { return Math.round(v * this.dpr) / this.dpr; }
  barWidth() {
    const s = this.spacing, d = this.dpr;
    let w = Math.max(1, Math.round(s * 0.8 * d));
    if (s < 4 && w > 1) w -= 1;
    return w / d;
  }

  // Heikin Ashi bars, cached until the series changes
  haBars() {
    const bars = this.bars, n = bars.length;
    const c = this._ha;
    const last = bars[n - 1];
    if (c && c.n === n && c.first === bars[0] && c.lc === last.c && c.lh === last.h && c.ll === last.l) return c.out;
    const out = new Array(n);
    let po = bars[0].o, pc = bars[0].c;
    for (let i = 0; i < n; i++) {
      const x = bars[i];
      const hc = (x.o + x.h + x.l + x.c) / 4, ho = i ? (po + pc) / 2 : (x.o + x.c) / 2;
      out[i] = { o: ho, c: hc, h: Math.max(x.h, ho, hc), l: Math.min(x.l, ho, hc) };
      po = ho; pc = hc;
    }
    this._ha = { n, first: bars[0], lc: last.c, lh: last.h, ll: last.l, out };
    return out;
  }
  drawPrice(ctx, p, a, b, type = this.s.type) {
    let bars = this.bars;
    if (drawType(this, ctx, p, a, b, type)) return;
    if (type === 'line' || type === 'area') {
      ctx.beginPath();
      for (let i = a; i <= b; i++) { const x = this.xAt(i), y = this.y(p, bars[i].c); i === a ? ctx.moveTo(x, y) : ctx.lineTo(x, y); }
      ctx.strokeStyle = T.accent; ctx.lineWidth = 1.5; ctx.lineJoin = 'round'; ctx.stroke();
      if (type === 'area' && b >= a) {
        ctx.lineTo(this.xAt(b), p.top + p.h); ctx.lineTo(this.xAt(a), p.top + p.h); ctx.closePath();
        const g = ctx.createLinearGradient(0, p.top, 0, p.top + p.h);
        g.addColorStop(0, resolveColor('theme:accent/28')); g.addColorStop(1, resolveColor('theme:accent/2'));
        ctx.fillStyle = g; ctx.fill();
      }
      return;
    }
    if (type === 'ha') bars = this.haBars();
    const w = type === 'heatmap' ? Math.max(1, this.barWidth() * 0.5) : this.barWidth();
    const one = 1 / this.dpr;
    const wickW = this.spacing < 2 ? one : Math.max(one, Math.round(this.dpr) / this.dpr);
    const upB = new Path2D(), dnB = new Path2D(), upW = new Path2D(), dnW = new Path2D();
    const hollow = type === 'hollow', ohlc = type === 'bars';
    for (let i = a; i <= b; i++) {
      const x = bars[i];
      const up = x.c >= x.o;
      const xc = this.snap(this.xAt(i));
      const yh = this.y(p, x.h), yl = this.y(p, x.l), yo = this.y(p, x.o), yc = this.y(p, x.c);
      const W_ = up ? upW : dnW, B = up ? upB : dnB;
      if (ohlc) {
        const tw = Math.max(1, Math.round(w / 2));
        W_.rect(xc - wickW / 2, this.snap(yh), wickW, Math.max(one, this.snap(yl) - this.snap(yh)));
        W_.rect(xc - tw, this.snap(yo) - wickW / 2, tw, wickW);
        W_.rect(xc, this.snap(yc) - wickW / 2, tw, wickW);
        continue;
      }
      const top = this.snap(Math.min(yo, yc)), bot = this.snap(Math.max(yo, yc));
      const bh = Math.max(one, bot - top);
      const x0 = this.snap(xc - w / 2), x1 = this.snap(xc + w / 2);
      if (w >= 2) {
        // wick above and below the body
        if (top > yh) W_.rect(xc - wickW / 2, this.snap(yh), wickW, top - this.snap(yh));
        if (yl > bot) W_.rect(xc - wickW / 2, bot, wickW, this.snap(yl) - bot);
        if (hollow && up) {
          const bw = Math.max(x1 - x0, one);
          W_.rect(x0, top, bw, one); W_.rect(x0, top + bh - one, bw, one);
          W_.rect(x0, top, one, bh); W_.rect(x0 + bw - one, top, one, bh);
        } else B.rect(x0, top, Math.max(x1 - x0, one), bh);
      } else {
        W_.rect(xc - wickW / 2, this.snap(yh), Math.max(wickW, x1 - x0), Math.max(one, this.snap(yl) - this.snap(yh)));
      }
    }
    const alpha = type === 'heatmap' ? 0.9 : 1;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = T.up; ctx.fill(upW); ctx.fill(upB);
    ctx.fillStyle = T.down; ctx.fill(dnW); ctx.fill(dnB);
    ctx.globalAlpha = 1;
  }

  lastPrice() {
    const n = this.bars.length;
    return n ? this.bars[n - 1].c : this.sym.lastPrice;
  }
  drawLastLine(ctx, p) {
    const lp = this.lastPrice(); if (lp == null) return;
    const y = Math.round(this.y(p, lp)) + 0.5;
    const lb = this.bars[this.bars.length - 1];
    ctx.strokeStyle = !lb || lb.c >= lb.o ? T.lastUp : T.lastDown; ctx.lineWidth = 1; ctx.setLineDash([2.5, 2.5]);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(this.plotW, y); ctx.stroke();
    ctx.setLineDash([]);
  }

  levelColor(id) { return id === 'bid' ? T.up : id === 'ask' ? T.down : id === 'prevClose' ? T.accent : T.text2; }
  drawLevelLines(ctx, p) {
    ctx.lineWidth = 1; ctx.setLineDash([1, 3]);
    for (const l of this._levels) if (l.line) {
      const y = Math.round(this.y(p, l.price)) + 0.5;
      ctx.strokeStyle = this.levelColor(l.id); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(this.plotW, y); ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // ---------------------------------------------------------------- axes
  niceStep(range, px, minPx, tick) {
    const target = range / Math.max(1, px / minPx);
    const pow = Math.pow(10, Math.floor(Math.log10(target)));
    let step = pow * 10;
    for (const m of [1, 2, 2.5, 5, 10]) if (pow * m >= target) { step = pow * m; break; }
    if (tick) step = Math.max(tick, Math.round(step / tick) * tick);
    return step;
  }
  priceTicks(p) {
    const lo = this.inv(p, p.lo), hi = this.inv(p, p.hi);
    if (p.mode && p.mode !== 'price') {
      // round percentages or index points, placed at their prices
      const u0 = toScale(p.mode, p.base, lo), u1 = toScale(p.mode, p.base, hi), step = this.niceStep(u1 - u0, p.h, 36, 0), ticks = [], units = [];
      for (let k = Math.ceil(u0 / step); k * step <= u1; k++) { units.push(k * step); ticks.push(fromScale(p.mode, p.base, k * step)); }
      return { step, ticks, units };
    }
    const tick = p.kind === 'main' ? this.tick : 0;
    const step = this.niceStep(hi - lo, p.h, p.kind === 'main' ? 36 : 26, tick);
    const ticks = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(+v.toFixed(8));
    return { step, ticks };
  }
  fmtAxis(p, v) {
    if (p.mode && p.mode !== 'price') return fmtScale(p.mode, toScale(p.mode, p.base, v));
    if (p.kind === 'main' || p.kind === 'maintag') return fmtPrice(v, this.decimals);
    const a = Math.abs(v);
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e4) return (v / 1e3).toFixed(1) + 'K';
    if (a >= 100) return v.toFixed(0);
    return v.toFixed(a >= 10 ? 1 : 2);
  }
  drawPriceAxes(ctx) {
    const x0 = this.plotW + 9;
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    const solo = this.inds.solo, soloPane = solo?.def.position === 'pane';
    for (const p of this.panes) {
      if (soloPane && p.kind === 'main') continue;
      const { step, ticks, units } = this.priceTicks(p);
      // no scale beside a pane that shows nothing, or that draws its own
      const blocked = itemsOf(p).every(it => it.kind === 'ind' && (this.inds.status(it.ind)?.blocking || (it.ind.result?.board && !it.ind.result.plots?.length)));
      for (const [k, v] of (blocked ? [] : ticks).entries()) {
        const y = this.y(p, v);
        if (y < p.top + 8 || y > p.top + p.h - 8) continue;
        const u = (units ? units[k] : v) / (step * 3), major = Math.abs(u - Math.round(u)) < 1e-6;
        ctx.font = font(p.kind === 'main' ? 12 : 11, major ? 600 : 500);
        ctx.fillStyle = major ? T.axisMajor : T.axisDim;
        ctx.fillText(this.fmtAxis(p, v), x0, y);
      }
      for (const it of itemsOf(p)) if (it.kind === 'ind') this.inds.drawTags(ctx, { ...p, ind: it.ind });
      if (itemsOf(p).some(it => it.kind === 'cvd')) {
        const last = this.bars[this.bars.length - 1];
        if (last && last.cvd != null) this.priceTag(ctx, this.y(p, last.cvd), this.fmtAxis(p, last.cvd), last.cvd >= last.cvo ? T.tagUp : T.tagDown, T.tagText);
      }
    }
    const mp = this.panes[0], n = this.bars.length;
    if (soloPane) return;
    // overlay tags print prices for the main pane; under another kind they use fmtAxis and so follow the scale
    this.inds.drawOverlayTags(ctx, mp.mode && mp.mode !== 'price' ? { ...mp, kind: 'maintag' } : mp);
    if (solo) return;
    this.drawings.drawAxisLabels(ctx);
    if (!n) return;
    // last price tag, with the countdown below it
    const lb = this.bars[n - 1], y = this.y(mp, lb.c), inside = y > mp.top - 10 && y < mp.top + mp.h + 10;
    const label = hasLabel(markMode(this.s, 'last')), cd = markMode(this.s, 'countdown'), bg = lb.c >= lb.o ? T.tagUp : T.tagDown, taken = [];
    let left = 0;
    if (cd !== 'off' && this.s.tf >= 5) {
      const end = nextBarTime(lb.t, this.s.tf, this.s.root) - (Date.now() + (this.app.clockSkew || 0));
      if (end > 0 && end < this.tfms * 1.01) left = end;
    }
    const sub = left && hasLabel(cd) ? fmtCountdown(left) : null;
    if (inside) {
      const top = Math.round(y - 9);
      if (label) this.priceTag(ctx, y, this.fmtAxis(mp, lb.c), bg, T.tagText, sub);
      else if (sub) this.priceTag(ctx, y, sub, bg, T.tagText);
      let bottom = label || sub ? top + 18 + (label && sub ? 16 : 0) : Math.round(y);
      // the countdown line empties as the bar runs out
      if (left && hasLine(cd)) { ctx.fillStyle = bg; ctx.fillRect(this.plotW + 1, bottom + 1, (AXIS_W - 13) * Math.min(1, left / this.tfms), 2); bottom += 4; }
      if (bottom > top + 9) taken.push([top, bottom]);
    }
    this.drawLevelTags(ctx, mp, taken);
  }
  drawLevelTags(ctx, p, taken) {
    const list = (this._levels || []).filter(l => l.label).map(l => ({ ...l, y: this.y(p, l.price) })).filter(l => l.y >= p.top - 1 && l.y <= p.top + p.h + 1);
    if (!list.length) return;
    const x = this.plotW + 3, w = AXIS_W - 6;
    spreadLabels(list.map(l => l.y), 16, p.top, p.top + p.h, taken).forEach((y, k) => {
      if (y == null) return;
      const l = list[k], color = this.levelColor(l.id);
      ctx.fillStyle = T.bg; roundRect(ctx, x, y - 8, w, 16, 3); ctx.fill();
      ctx.strokeStyle = color; ctx.lineWidth = 1; roundRect(ctx, x + 0.5, y - 7.5, w - 1, 15, 3); ctx.stroke();
      ctx.font = font(10, 600); ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      ctx.fillStyle = color; ctx.fillText(l.tag, x + 4, y + 0.5);
      ctx.fillStyle = T.text; ctx.textAlign = 'right'; ctx.fillText(this.fmtAxis(p, l.price), x + w - 4, y + 0.5, w - 24);
    });
    ctx.textAlign = 'left';
  }
  // pentagon tag: tip 6px into the plot, body to the axis edge (spec §8)
  priceTag(ctx, y, text, bg, fg, sub) {
    const tip = this.plotW - 5, x1 = this.plotW + AXIS_W - 12, h = 18, r = 3;
    const top = Math.round(y - h / 2), bot = top + h, xb = tip + 6;
    if (this.axisLeft) return this.priceTagLeft(ctx, top, text, bg, fg, sub);
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.moveTo(tip, top + h / 2); ctx.lineTo(xb, top);
    ctx.lineTo(x1 - r, top); ctx.arcTo(x1, top, x1, top + r, r);
    ctx.lineTo(x1, bot - r); ctx.arcTo(x1, bot, x1 - r, bot, r);
    ctx.lineTo(xb, bot); ctx.closePath(); ctx.fill();
    ctx.fillStyle = fg; ctx.font = font(11, 600); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(text, this.plotW + 7, top + h / 2 + 0.5);
    if (sub) {
      ctx.fillStyle = bg; roundRect(ctx, xb, bot + 1, x1 - xb, 15, 3); ctx.fill();
      ctx.fillStyle = fg; ctx.font = font(10, 500); ctx.fillText(sub, this.plotW + 7, bot + 9);
    }
  }

  // the same tag beside a left axis, pointing right into the plot
  priceTagLeft(ctx, top, text, bg, fg, sub) {
    const x0 = this.plotW + 6, x1 = this.plotW + AXIS_W - 1, h = 18;
    ctx.fillStyle = bg;
    ctx.beginPath(); ctx.moveTo(x1 + 6, top + h / 2); ctx.lineTo(x1, top); ctx.lineTo(x0 + 3, top); ctx.arcTo(x0, top, x0, top + 3, 3);
    ctx.lineTo(x0, top + h - 3); ctx.arcTo(x0, top + h, x0 + 3, top + h, 3); ctx.lineTo(x1, top + h); ctx.closePath(); ctx.fill();
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = fg; ctx.font = font(11, 600);
    ctx.fillText(text, x0 + 5, top + h / 2 + 0.5);
    if (!sub) return;
    ctx.fillStyle = bg; roundRect(ctx, x0, top + h + 1, x1 - x0, 15, 3); ctx.fill();
    ctx.fillStyle = fg; ctx.font = font(10, 500); ctx.fillText(sub, x0 + 5, top + h + 9);
  }

  timeStep() {
    const C = [1e3, 5e3, 15e3, 3e4, 6e4, 3e5, 9e5, 18e5, 36e5, 72e5, 144e5, 216e5, 432e5, 864e5, 6048e5]; // spec §8
    for (const c of C) if (c >= this.tfms && c / this.tfms * this.spacing >= 80) return c;
    return 0; // monthly
  }
  drawTimeAxis(ctx, a, b) {
    const tz = this.app.tz;
    const y = this.plotH + 18 - 4;
    ctx.font = font(12, 500); ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    const step = this.timeStep();
    const lastI = Math.ceil(this.idxAtX(this.plotW));
    const firstI = Math.floor(this.idxAtX(0));
    let prevKey = null, lastX = -1e9;
    for (let i = firstI; i <= lastI; i++) {
      const t = this.timeAtIdx(i);
      let key;
      if (step === 0) { const p = localParts(t, tz); key = p.y * 12 + p.mo; }
      else if (step >= 864e5) { const off = tzOffset(tz, t); key = Math.floor((t + off) / step); }
      else key = Math.floor(t / step);
      if (prevKey !== null && key !== prevKey) {
        const x = this.xAt(i);
        if (x - lastX > 60 && x > 16 && x < this.plotW - 16) {
          let label;
          const lp = localParts(t, tz), pp = localParts(this.timeAtIdx(i - 1), tz);
          const newDay = lp.d !== pp.d;
          if (step === 0) label = lp.mo === 0 ? String(lp.y) : MONTHS[lp.mo];
          else if (step >= 864e5) label = lp.mo !== pp.mo ? MONTHS[lp.mo] : String(lp.d);
          else if (newDay && step >= 36e5) label = String(lp.d);
          else if (step < 6e4) label = clockHMS(this.s.clock12, t, tz);
          else label = clockHM(this.s.clock12, t, tz);
          ctx.font = font(12, newDay ? 600 : 500);
          ctx.fillStyle = T.timeText; ctx.fillText(label, x, y);
          lastX = x;
        }
      }
      prevKey = key;
    }
  }

  // ---------------------------------------------------------------- overlay (crosshair, previews)
  drawOverlay() {
    const ctx = this.octx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    if (this.ro == null) return;
    this.space(ctx);
    if (this.paneDrop) this.drawPaneDrop(ctx, this.paneDrop);
    const m = this.mouse;
    if (this.panes[0] && !this.inds.hidesPrice()) {
      if (this.studyVis('heatmap') || this.s.type === 'heatmap') this.heat.drawOverlay(ctx, this.panes[0], m);
      drawFootprintOverlay(this, ctx);
      this.mbo?.tooltip(ctx);
      this.mboTools?.tooltip(ctx);
    }
    this.drawings.drawPreview(ctx);
    if (!m || m.x > this.plotW || m.y > this.plotH) { if (this.app.syncX != null && this.app.syncSource !== this) this.drawSyncLine(ctx); return; }
    const pane = this.paneAt(m.y);
    const i = Math.round(this.idxAtX(m.x) - 0.5 + 0.5);
    const xi = clamp(Math.round(this.idxAtX(m.x)), -1e6, 1e6);
    const x = Math.round(this.xAt(xi)) + 0.5;
    let y = Math.round(m.y) + 0.5;
    let price = pane ? this.vAtY(pane, m.y) : null;
    if (pane && pane.kind === 'main' && (this.app.magnet || this.fpMode() || this.fpCompact())) {
      const sn = this.drawings.snapPrice(xi, price, m.y);
      if (sn != null) { price = sn; y = Math.round(this.y(pane, sn)) + 0.5; }
    }
    void i;
    /* === W2 === crosshair modes from the drawing toolbar (crosshair / dot / arrow) */
    const cmode = this.app.crosshairMode || 'crosshair';
    ctx.strokeStyle = T.cross; ctx.lineWidth = 1;
    if (cmode === 'dot') {
      ctx.setLineDash([]);
      ctx.fillStyle = T.cross; ctx.beginPath(); ctx.arc(m.x, m.y, 3, 0, Math.PI * 2); ctx.fill();
    } else if (cmode !== 'default') {
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, this.plotH);
      if (pane) { ctx.moveTo(0, y); ctx.lineTo(this.plotW, y); }
      ctx.stroke(); ctx.setLineDash([]);
    }
    // price label: full axis width, white, square corners
    const ownScale = pane && pane.kind === 'ind' && itemsOf(pane).every(it => it.ind?.result?.board && !it.ind.result.plots?.length);
    if (pane && !ownScale && cmode !== 'default') {
      const txt = this.fmtAxis(pane, pane.kind === 'main' ? Math.round(price / this.tick) * this.tick : price);
      this.space(ctx, true);
      ctx.fillStyle = T.crossLabel; ctx.fillRect(this.plotW + 1, Math.round(y - 9), AXIS_W - 1, 18);
      ctx.fillStyle = T.crossLabelText; ctx.font = font(12, 600); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(txt, this.plotW + 9, y + 0.5);
      this.space(ctx);
    }
    this.drawHoverTip(ctx, m);
    // time label: the time axis darkens around a two-line label
    const t = this.timeAtIdx(xi);
    const l1 = clockCrosshair(this.s.clock12, t, this.app.tz, this.s.tf);
    const l2 = fmtAgo(Date.now() - t);
    if (cmode !== 'default') {
      ctx.font = font(13, 700);
      const tw = Math.max(ctx.measureText(l1).width, 60) + 28;
      const lx = clamp(x - tw / 2, 0, this.plotW - tw);
      ctx.fillStyle = T.timeHover; ctx.fillRect(lx, this.plotH + 1, tw, TIME_H - 1);
      ctx.fillStyle = T.timeText; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(l1, lx + tw / 2, this.plotH + 11);
      ctx.font = font(10, 500); ctx.fillStyle = T.ageText;
      ctx.fillText(l2, lx + tw / 2, this.plotH + 23);
    }
  }
  drawPaneDrop(ctx, { pane, where }) {
    ctx.fillStyle = T.accent;
    if (where === 'merge') { ctx.globalAlpha = 0.18; ctx.fillRect(0, pane.top, this.plotW, pane.h); ctx.globalAlpha = 1; }
    else ctx.fillRect(0, Math.min(this.plotH - 3, where === 'before' ? pane.top : pane.top + pane.h - 1), this.plotW, 3);
  }
  drawHoverTip(ctx, m) {
    let best = null, bd = 1e9;
    for (const h of (this._bubbles || []).concat(this._shapeHits || [])) {
      const d = Math.hypot(m.x - h.x, m.y - h.y);
      const inside = h.w && h.h
        ? (Math.abs(m.x - h.x) <= h.w / 2 && Math.abs(m.y - h.y) <= h.h / 2)
        : d <= h.r + 2;
      if (inside && d < bd) { bd = d; best = h; }
    }
    if (!best) return;
    let text = best.text;
    if (!text && best.row) {
      const [ts, price, size, side, fills] = best.row;
      text = `${side > 0 ? 'Buy' : 'Sell'} ${Math.round(size)} @ ${fmtPrice(price, this.decimals)} · ${fills || 1} fills · ${clockHMS(this.s.clock12, ts, this.app.tz, true)}`;
    }
    const lines = String(text || '').split('\n');
    if (lines.length <= 1) {
      ctx.font = font(11, 500);
      const w = ctx.measureText(lines[0]).width + 16, h = 24;
      const x = clamp(m.x + 14, 4, this.plotW - w - 4), y = clamp(m.y - 34, 4, this.plotH - h - 4);
      drawBox(ctx, x, y, w, h);
      ctx.fillStyle = T.text; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(lines[0], x + 8, y + h / 2);
      return;
    }
    const padX = 12, padY = 8, lh = 17, accentW = best.accent ? 4 : 0;
    let maxW = 0;
    for (let j = 0; j < lines.length; j++) {
      ctx.font = j === 0 ? font(11.5, 700) : font(11, 400);
      maxW = Math.max(maxW, ctx.measureText(lines[j]).width);
    }
    const w = Math.min(Math.max(120, maxW + padX * 2 + accentW + 2), Math.max(180, this.plotW - 12));
    const h = lines.length * lh + padY * 2;
    let x = m.x + 16;
    if (x + w > this.plotW - 6) x = m.x - w - 16;
    x = clamp(x, 6, Math.max(6, this.plotW - w - 6));
    let y = m.y - h - 14;
    if (y < 6) y = m.y + 18;
    y = clamp(y, 6, Math.max(6, this.plotH - h - 6));
    ctx.save();
    drawBox(ctx, x, y, w, h);
    if (best.accent) {
      ctx.fillStyle = best.accent;
      roundRect(ctx, x + 1, y + 1, accentW, h - 2, 3);
      ctx.fill();
    }
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const tx = x + padX + accentW;
    const maxTextW = w - padX * 2 - accentW;
    lines.forEach((ln, j) => {
      ctx.font = j === 0 ? font(11.5, 700) : j <= 2 ? font(11, 600) : font(11, 400);
      ctx.fillStyle = j === 0 ? (best.accent || T.text) : j <= 2 ? T.text : T.text2;
      ctx.fillText(ln, tx, y + padY + lh * (j + 0.5), maxTextW);
    });
    ctx.restore();
  }
  drawSyncLine(ctx) {
    const t = this.app.syncX;
    const x = Math.round(this.xAtTime(t) + this.spacing / 2) + 0.5;
    if (x < 0 || x > this.plotW) return;
    ctx.strokeStyle = T.cross; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, this.plotH); ctx.stroke(); ctx.setLineDash([]);
  }

  hoverBar() {
    if (!this.mouse || this.mouse.x > this.plotW) return this.bars.length - 1;
    const i = Math.round(this.idxAtX(this.mouse.x));
    return clamp(i, 0, this.bars.length - 1);
  }

  // ---------------------------------------------------------------- input
  zone(x, y) {
    if (x > this.plotW && y <= this.plotH) return 'paxis';
    if (y > this.plotH && x <= this.plotW) return 'taxis';
    if (x > this.plotW) return 'corner';
    return 'plot';
  }
  bindInput() {
    const c = this.over;
    let drag = null;
    // a drag that began in the plot keeps plot coordinates when it crosses a left axis
    const pos = e => { const r = c.getBoundingClientRect(); return { x: this.localX(e.clientX - r.left, !!drag && drag.kind !== 'pscale'), y: e.clientY - r.top }; };
    // Axis menus. Captured on the cell, ahead of the chart's own price menu, which stays reachable from the entry.
    this.el.addEventListener('contextmenu', e => {
      if (e.target !== c || drag) return;
      const p = pos(e), z = this.zone(p.x, p.y);
      if (z !== 'paxis' && z !== 'taxis') return;
      e.preventDefault(); e.stopImmediatePropagation();
      this.app.setActive(this);
      if (z === 'taxis') return openTimeMenu(this, e);
      const alerts = this.app.alerts, main = this.paneAt(p.y)?.kind === 'main';
      openScaleMenu(this, e, { symbols: [...hub.symbols.values()], onAlert: main && alerts ? at => alerts.chartMenu(this, at) : null });
    }, true);
    c.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      this.app.setActive(this);
      const p = pos(e);
      const z = this.zone(p.x, p.y);
      c.setPointerCapture(e.pointerId);
      if (z === 'plot') {
        if (this.drawings.onDown(p, e)) { drag = { kind: 'draw' }; return; }
        const pane = this.paneAt(p.y);
        drag = { kind: this.app.zoomMode ? 'zoom' : 'pan', x: p.x, y: p.y, sp: this.spacing, ro: this.ro, pane, lo: pane && pane.lo, hi: pane && pane.hi, moved: false };
        c.style.cursor = this.app.zoomMode ? 'ns-resize' : 'grabbing';
      } else if (z === 'paxis') {
        const pane = this.paneAt(p.y);
        if (pane) drag = { kind: 'pscale', y: p.y, pane, lo: pane.lo, hi: pane.hi, sp: this.spacing };
      } else if (z === 'taxis') {
        drag = { kind: 'tscale', x: p.x, sp: this.spacing, anchor: this.plotW - 1 };
      }
    });
    c.addEventListener('pointermove', e => {
      const p = pos(e);
      this.mouse = p;
      const z = this.zone(p.x, p.y);
      if (drag) {
        if (drag.kind === 'draw') { this.drawings.onMove(p, e); }
        else if (drag.kind === 'zoom') {
          const target = clamp(drag.sp * Math.exp(-(p.y - drag.y) * 0.006), MIN_SPACING, MAX_SPACING);
          this.zoomAt(drag.x, target / this.spacing);
        }
        else if (drag.kind === 'pan') {
          const dx = p.x - drag.x, dy = p.y - drag.y;
          if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
          this._keep = null;
          this.ro = drag.ro - dx / this.spacing;
          if (drag.pane && !drag.pane.auto) {
            const k = (drag.hi - drag.lo) / drag.pane.h * (drag.pane.flip ? -1 : 1);
            drag.pane.lo = drag.lo + dy * k; drag.pane.hi = drag.hi + dy * k;
          }
          this.clampView(); this.invalidate();
        } else if (drag.kind === 'pscale') {
          this.zoomPrice(drag.pane, drag, Math.exp((p.y - drag.y) * 0.006));
        } else if (drag.kind === 'tscale') {
          const f = Math.exp((p.x - drag.x) * 0.006);
          const target = clamp(drag.sp * f, MIN_SPACING, MAX_SPACING);
          this.zoomAt(this.plotW, target / this.spacing);
        }
      } else {
        this.drawings.onHover(p);
        if (this.navBar) this.navBar.classList.toggle('show', z === 'plot' && p.y > this.panes[0].h - 80 && p.y < this.panes[0].h);
        c.style.cursor = z === 'paxis' ? 'ns-resize' : z === 'taxis' ? 'ew-resize' : (this.drawings.cursor() || (this.app.cursorCss ? this.app.cursorCss() : 'crosshair'));
      }
      this.app.syncCrosshair(this, z === 'plot' ? this.timeAtIdx(Math.round(this.idxAtX(p.x))) : null);
      this.invalidateOverlay();
      this.legend.updateThrottled();
    });
    const end = e => {
      if (drag && drag.kind === 'draw') this.drawings.onUp(pos(e), e);
      drag = null; c.style.cursor = '';
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', () => {
      if (drag?.kind === 'draw') this.drawings.cancel();
      drag = null; c.style.cursor = '';
    });
    c.addEventListener('pointerleave', e => { if (this.navBar && !this.navBar.contains(e.relatedTarget)) this.navBar.classList.remove('show'); if (!drag) { this.mouse = null; this.app.syncCrosshair(this, null); this.invalidateOverlay(); this.legend.update(); } });
    c.addEventListener('dblclick', e => {
      const p = pos(e); const z = this.zone(p.x, p.y);
      if (z === 'paxis') { const pane = this.paneAt(p.y); if (pane) { pane.auto = true; this.invalidate(); this.legend.render(); } }
      else if (z === 'taxis') this.resetView();
      else if (z === 'plot') this.drawings.onDblClick(p);
    });
    c.addEventListener('wheel', e => {
      e.preventDefault();
      const p = pos(e); const z = this.zone(p.x, p.y);
      if (z === 'paxis') {
        const pane = this.paneAt(p.y); if (!pane) return;
        this.zoomPrice(pane, { lo: pane.lo, hi: pane.hi, sp: this.spacing }, Math.exp(e.deltaY * 0.002), paneValue(pane, p.y));
        return;
      }
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) { this.pan(-e.deltaX); return; }
      const d = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
      if (e.shiftKey && !e.ctrlKey) { this.pan(-d); return; }
      const f = Math.pow(1.1, -d / (e.ctrlKey ? 10 : 100));
      // spec §14: keep the right edge anchored while the last bar is in view, else zoom around the cursor
      this.zoomAt(z === 'taxis' || this.lastInView() ? this.plotW : Math.min(p.x, this.plotW), f);
    }, { passive: false });
    c.addEventListener('contextmenu', e => { e.preventDefault(); this.drawings.cancel(); });
  }
}

function fmtAgo(ms) {
  if (ms < 60000) return ms < 0 ? 'now' : Math.round(ms / 1000) + 's ago';
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d) return d + 'd ' + (h % 24) + 'h ago';
  if (h) return h + 'h ' + (m % 60) + 'm ago';
  return m + 'm ago';
}
function fmtCountdown(ms) {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(ss).padStart(2, '0');
}
// Settings a chart got by itself do not count: every chart starts with a bubble size for its symbol.
const hasOwnSettings = (s, study) => Object.keys(s.studyInputs?.[study.id] || {}).some(k => !study.inputs.find(i => i.name === k)?.perSymbol);

export function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); roundRectPath(ctx, x, y, w, h, r); }
function roundRectPath(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
export { fpRows };
