import { indicatorArtwork } from './ui/indicator-art.js';
import { applyColorPreset } from './chart/color-presets.js';
import { T, applyTheme } from './chart/theme.js';
import { migrateUnifiedMarkets, migrateNseMarkets } from './data/unified-markets.js';
import { migrateWatchlist, isStockId, cashStockId } from './data/watchlist.js';
import { createChartSettings, migrateChartSettings, LayoutAutosave, shouldApplyDeepLink, chartSettingsUrl } from './data/chart-settings.js';
// Gravity Chart — app shell: top bar, ticker bar, tool sidebar, chart grid, side panels, status bar, menus, dialogs.
import { icon } from './icons.js';
import { hub, API } from './data/hub.js';
import { chartFeedStatus, chartMarketSession, refreshChartFeedLegends } from './data/feed-status.js';
import { applyNiftyComparisonPreset } from './data/nifty-preset.js';
import { Chart } from './chart/chart.js';
import { DrawToolbar } from './chart/drawings/toolbar.js';
import { TOOL_GROUPS, toolDef } from './chart/drawings.js';
import { Agents } from './ui/agents.js';
import { loadRegistry, registry, registrySource, defaultInputsFor, MAX_INDICATORS, isOrderFlow } from './chart/indicators.js';
import { STUDIES, STUDY, studyDefaults, studyTitle, studyDescription } from './chart/studies.js';
import { Dock } from './ui/panels.js';
import { hhmm } from './data/nse-hours.js';
import { AlertCenter } from './ui/alerts.js';
import { openPopover, closePopover, sec, sep, item, toggleItem, openDialog, toast, initTooltips } from './ui/popover.js';
import { Emitter, store, TFS, PILL_TFS, tfLabel, tfLong, tzLabel, LOCAL_TZ, fmtHMS, fmtPriceComma, fmtVol, fmtPrice, escapeHTML, tzOffset, isDhanSymbol } from './util.js';

const $ = (s, r = document) => r.querySelector(s);

const NSE_ONLY = document.documentElement.dataset.marketScope === 'nse';
const CHART_DEFAULT = { root: NSE_ONLY ? 'NIFTY' : 'NQ', tf: 300, type: 'candles', volume: true, bubbles: true, heat: false, svp: true, vvp: false, cvd: false, dsp: false, dprof: false, obprof: false, ofv: 1, studyInputs: {}, studyHidden: {}, grid: false, log: false, countdown: true, indicators: [], spacing: 6, heatv: 2 };
const EXTRA_CHARTS = NSE_ONLY ? [{ root: 'NIFTY_SPOT', tf: 300 }, { root: 'NIFTY', tf: 60 }, { root: 'NIFTY_SPOT', tf: 60 }] : [{ root: 'GC', tf: 300 }, { root: 'NQ', tf: 60 }, { root: 'GC', tf: 60 }];
const CHART_TYPES = [
  { sec: 'Order flow' }, { id: 'footprint', label: 'Volume Footprint' }, { id: 'heatmap', label: 'Order Book Heatmap' },
  { sec: 'Candles' }, { id: 'candles', label: 'Candle' }, { id: 'hollow', label: 'Hollow Candle' }, { id: 'ha', label: 'Heikin Ashi' },
  { sec: 'Bars' }, { id: 'bars', label: 'Bars' },
  { sec: 'Lines' }, { id: 'line', label: 'Line' },
  { sec: 'Areas' }, { id: 'area', label: 'Area' },
];
const CU = '#cc7c5e', CD = '#cecece';
const TYPE_ICONS = {
  candles: `<svg width="22" height="14" viewBox="0 0 22 14"><rect x="2" y="5" width="2" height="5" fill="${CD}"/><rect x="2.75" y="3" width=".5" height="9" fill="${CD}"/><rect x="7" y="6" width="2" height="3" fill="${CU}"/><rect x="7.75" y="4" width=".5" height="7" fill="${CU}"/><rect x="12" y="4" width="2" height="5" fill="${CD}"/><rect x="12.75" y="2" width=".5" height="9" fill="${CD}"/><rect x="17" y="2" width="2" height="4" fill="${CU}"/><rect x="17.75" y="1" width=".5" height="7" fill="${CU}"/></svg>`,
  hollow: `<svg width="22" height="14" viewBox="0 0 22 14" fill="none" stroke-width="1"><rect x="2.5" y="5.5" width="2" height="4" stroke="${CD}" fill="${CD}"/><rect x="7.5" y="4.5" width="2" height="4" stroke="${CU}"/><rect x="12.5" y="3.5" width="2" height="5" stroke="${CD}" fill="${CD}"/><rect x="17.5" y="2.5" width="2" height="4" stroke="${CU}"/></svg>`,
  ha: `<svg width="22" height="14" viewBox="0 0 22 14"><rect x="2" y="6" width="3" height="4" fill="${CD}"/><rect x="7" y="5" width="3" height="3" fill="${CD}"/><rect x="12" y="3" width="3" height="4" fill="${CU}"/><rect x="17" y="1" width="3" height="4" fill="${CU}"/></svg>`,
  bars: `<svg width="22" height="14" viewBox="0 0 22 14" stroke-width="1.2" fill="none"><path d="M3 3v9M1.5 5H3M3 10h1.5" stroke="${CD}"/><path d="M9 2v8M7.5 8H9M9 4h1.5" stroke="${CU}"/><path d="M15 4v8M13.5 6H15M15 9h1.5" stroke="${CD}"/><path d="M20 1v7M18.5 6H20M20 2h1.5" stroke="${CU}"/></svg>`,
  line: `<svg width="22" height="14" viewBox="0 0 22 14" fill="none" stroke="${CU}" stroke-width="1.4"><path d="M1 10l5-4 4 3 5-6 6 4"/></svg>`,
  area: `<svg width="22" height="14" viewBox="0 0 22 14"><path d="M1 10l5-4 4 3 5-6 6 4v7H1z" fill="${CU}" opacity=".35"/><path d="M1 10l5-4 4 3 5-6 6 4" fill="none" stroke="${CU}" stroke-width="1.4"/></svg>`,
  footprint: `<svg width="22" height="14" viewBox="0 0 22 14"><rect x="2" y="1" width="1.5" height="12" fill="${CU}"/><rect x="6" y="2" width="6" height="2" fill="${CD}" opacity=".7"/><rect x="12" y="2" width="4" height="2" fill="${CU}"/><rect x="8" y="5" width="4" height="2" fill="${CD}" opacity=".7"/><rect x="12" y="5" width="8" height="2" fill="${CU}"/><rect x="5" y="8" width="7" height="2" fill="${CD}" opacity=".7"/><rect x="12" y="8" width="3" height="2" fill="${CU}"/></svg>`,
  heatmap: '<svg width="22" height="14" viewBox="0 0 22 14"><rect x="1" y="2" width="20" height="2" fill="#35648a"/><rect x="1" y="6" width="12" height="2" fill="#37a666"/><rect x="5" y="10" width="16" height="2" fill="#481669"/><rect x="14" y="6" width="7" height="2" fill="#c9de20"/></svg>',
};
const LAYOUTS = [{ id: 'l1', n: 1, label: 'Single chart' }, { id: 'l2', n: 2, label: 'Two charts, side by side' }, { id: 'l2v', n: 2, label: 'Two charts, stacked' }, { id: 'l4', n: 4, label: 'Four charts' }];
const LAYOUT_IC = {
  l1: '<svg width="20" height="14" viewBox="0 0 20 14" fill="none" stroke="currentColor" stroke-width="1.3"><rect x=".65" y=".65" width="18.7" height="12.7" rx="1"/></svg>',
  l2: '<svg width="20" height="14" viewBox="0 0 20 14" fill="none" stroke="currentColor" stroke-width="1.3"><rect x=".65" y=".65" width="18.7" height="12.7" rx="1"/><path d="M10 1v12"/></svg>',
  l2v: '<svg width="20" height="14" viewBox="0 0 20 14" fill="none" stroke="currentColor" stroke-width="1.3"><rect x=".65" y=".65" width="18.7" height="12.7" rx="1"/><path d="M1 7h18"/></svg>',
  l4: '<svg width="20" height="14" viewBox="0 0 20 14" fill="none" stroke="currentColor" stroke-width="1.3"><rect x=".65" y=".65" width="18.7" height="12.7" rx="1"/><path d="M10 1v12M1 7h18"/></svg>',
};
const TZS = [['America/New_York', 'Exchange (New York)'], ['UTC', 'UTC'], ['local', 'Local'], ['America/Chicago', 'Chicago'], ['Europe/London', 'London'], ['Asia/Kolkata', 'Kolkata']];
const RTH = { NQ: [9 * 60 + 30, 16 * 60], GC: [8 * 60 + 20, 13 * 60 + 30] };

class App extends Emitter {
  constructor() {
    super();
    const saved = store.get('state', null);
    this.state = saved && saved.workspaces && saved.workspaces.length ? saved : {
      workspaces: [{ id: 1, name: NSE_ONLY ? 'Nifty Futures' : 'Nasdaq', layout: 'l1', active: 0, charts: [createChartSettings(CHART_DEFAULT)] }, { id: 2, name: 'Gold', layout: 'l1', active: 0, charts: [createChartSettings(CHART_DEFAULT,{root:'GC'})] }],
      ws: 0, tz: 'local', panels: [], magnet: false, lockDrawings: false, hideDrawings: false, stayInDrawMode: false, syncCrosshair: true, favTfs: PILL_TFS, bigAlerts: false, bigMin: {}, groupTool: {},
    };
    this.state.theme = applyTheme(this.state.theme);
    this.state.colorPreset = applyColorPreset(this.state.colorPreset);
    this.saver=new LayoutAutosave({read:()=>this.state,write:state=>store.set('state',state),onError:()=>{if(!this.saveErrorShown){this.saveErrorShown=true;toast('Chart settings could not be saved in this browser.',5000);}}});
    window.addEventListener('pagehide',()=>this.saver.flush());
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')this.saver.flush();});
    migrateChartSettings(this.state);
    migrateWatchlist(this.state);
    this.state.groupTool = this.state.groupTool || {};
    if (!this.state.niftyWorkspaceAdded) {
      if (!this.state.workspaces.some(w => w.charts.some(c => c.root === 'NIFTY'))) {
        const id = Math.max(...this.state.workspaces.map(w => w.id), 0) + 1;
        this.state.workspaces.push({ id, name: 'Nifty', layout: 'l1', active: 0, charts: [createChartSettings(CHART_DEFAULT,{root:'NIFTY',tf:60,svp:false})] });
      }
      this.state.niftyWorkspaceAdded = true; this.save();
    }
    if (!this.state.niftyComparisonVersion) { applyNiftyComparisonPreset(this.state); this.save(); }
    migrateUnifiedMarkets(this.state, CHART_DEFAULT);
    migrateNseMarkets(this.state, CHART_DEFAULT, NSE_ONLY ? 'nse' : 'all');
    const requested = cashStockId(new URLSearchParams(location.search).get('symbol')?.toUpperCase());
    const applyRequested=shouldApplyDeepLink(this.state,requested);
    this.requestedStock = applyRequested && isStockId(requested) ? requested : null;
    if (applyRequested && (NSE_ONLY ? ['NIFTY', 'NIFTY_SPOT'] : ['NQ', 'GC', 'NIFTY', 'NIFTY_SPOT']).includes(requested)) {
      const idx = this.state.workspaces.findIndex(w => w.charts.some(c => c.root === requested));
      if (idx >= 0) this.state.ws = idx;
    }
    for (const k of ['lockDrawings', 'hideDrawings', 'stayInDrawMode', 'zoomMode']) this[k] = !!this.state[k];
    this.magnet = this.state.magnet === true ? 'weak' : this.state.magnet || false;
    this.crosshairMode = this.state.crosshairMode || 'crosshair';
    this.tool = 'cursor';
    this.charts = [];
    this.active = null;
    this.syncX = null; this.syncSource = null;
    this.undo = []; this.redo = [];
    this.marketOpen = true;
    this.agents = new Agents(this);
    this.alerts = new AlertCenter(this);
    this.alerts.book.on('change', () => this.alertsChanged());
    this.alerts.sound.on('state', () => this.renderSoundState());
  }
  get ws() { return this.state.workspaces[this.state.ws] || this.state.workspaces[0]; }
  get tz() { return this.state.tz === 'local' ? LOCAL_TZ : this.state.tz; }
  save() { this.saver.save(); }

  async start() {
    initTooltips();
    this.buildTopbar(); this.buildTicker(); this.buildDrawbar(); this.buildStatus();
    this.dock = new Dock(this, $('#dock'));
    // Symbols come from the localStorage cache or the inline prefetch. The indicator library (17 modules) only blocks
    // the first draw when a chart on this workspace uses it; otherwise it loads once the first candles are up.
    const needsLib = !!this.requestedStock || this.ws.charts.some(c => c && c.indicators && c.indicators.length);
    await Promise.all([needsLib ? loadRegistry() : null, Promise.race([hub.ready, new Promise(r => setTimeout(r, 2500))])]);

    for (const [root, min] of Object.entries(this.state.bigMin || {})) hub.sym(root).setBigMin(min);
    await this.agents.initialize();
    this.mountCharts();
    this.alerts.start(); this.renderSoundState();
    if (this.requestedStock) { const requested = this.requestedStock; this.requestedStock = null; await this.openStock(requested, true); }
    this.save();
    if (!needsLib) { // after the first candles (or 2.5 s), when the connections are free
      const ser = this.active && this.active.series;
      const off = ser && !ser.ready ? ser.on('reset', () => { off(); setTimeout(loadRegistry, 400); }) : null;
      setTimeout(loadRegistry, off ? 2500 : 400);
    }
    this.bindKeys();
    hub.feed.on('state', () => { this.renderStatus(); for (const c of this.charts) c.legend.render(); });
    hub.on('latency', () => this.renderStatus());
    hub.on('status', () => { this.renderStatus(); for (const c of this.charts) c.legend.updateThrottled(); });
    hub.on('symbols', () => this.renderTicker());
    setInterval(() => this.tick1s(), 1000);
    this.tick1s();
    window.gravity = this; // console access for debugging
    this.initServiceWorker();
  }
  // app-shell cache (sw.js): reloads skip one tunnel round trip per static file. Registered after the first load.
  initServiceWorker() {
    const sw = navigator.serviceWorker;
    if (!sw || !window.isSecureContext) return;
    sw.addEventListener('message', e => {
      if (!e.data || e.data.type !== 'updated') return;
      toast('Gravity was updated. <button class="btn" style="margin-left:8px" data-reload>Reload</button>', 15000);
      const b = document.querySelector('.toast-wrap .toast:last-child [data-reload]'); if (b) b.onclick = () => location.reload();
    });
    const loaded = () => {
      if (this._swLoaded) return; this._swLoaded = true;
      sw.register('sw.js').then(() => sw.ready).then(reg => {
        // cache what this page already loaded (first visit), then let the worker revalidate
        const urls = ['/', ...performance.getEntriesByType('resource').map(r => r.name).filter(u => u.startsWith(location.origin) && !/\/(api|ws|dev)\b/.test(new URL(u).pathname))];
        (sw.controller || reg.active).postMessage({ type: 'loaded', urls: [...new Set(urls.map(u => new URL(u, location.href).origin + new URL(u, location.href).pathname))] });
      }).catch(e => console.warn('sw', e));
    };
    this._swLoadedFn = loaded;
    setTimeout(loaded, 6000);
  }

  // ---------------------------------------------------------------- charts
  mountCharts() {
    // a workspace with library indicators waits for the (lazily loaded) indicator library
    if (registrySource() === 'loading' && this.ws.charts.some(c => c && c.indicators && c.indicators.length)) { loadRegistry().then(() => this.mountCharts()); return; }
    for (const c of this.charts) c.destroy();
    this.charts = [];
    const host = $('#charts');
    host.className = 'charts ' + this.ws.layout;
    const n = LAYOUTS.find(l => l.id === this.ws.layout).n;
    while (this.ws.charts.length < n) this.ws.charts.push(createChartSettings(CHART_DEFAULT,EXTRA_CHARTS[(this.ws.charts.length - 1) % EXTRA_CHARTS.length]));
    for (let i = 0; i < n; i++) {
      const saved = this.ws.charts[i] || {};
      const previousOfv = saved.ofv, previousHeatV = saved.heatv;
      const s = this.ws.charts[i] = Object.assign(saved, createChartSettings(CHART_DEFAULT, saved));
      if (!previousOfv) { s.svp = true; s.bubbles = true; s.ofv = 1; } // v4 migration: order-flow defaults on
      if ((previousHeatV || 0) < 2) { // v5 migration: heatmap colour scale v2 — drop the old default sensitivity
        if (s.studyInputs && s.studyInputs.heatmap) { const h = { ...s.studyInputs.heatmap }; delete h.sensitivity; s.studyInputs = { ...s.studyInputs, heatmap: h }; }
        s.heatv = 2;
      }
      s.studyInputs = s.studyInputs || {}; s.studyHidden = s.studyHidden || {};
      const ch = new Chart(host, s, this);
      ch.index = i;
      this.charts.push(ch);
      this.decorateChart(ch);
      ch.on('settings', () => { this.save(); if (ch === this.active) { this.syncActiveUrl();this.renderTicker(); } this.decorateChart(ch); });
      ch.on('live', () => { if (ch === this.active) this.tickerDirty(); });
      ch.on('data', () => { if (ch === this.active) this.renderTicker(); });
    }
    this.setActive(this.charts[Math.min(this.ws.active || 0, n - 1)], true);
    this.renderTabs();
  }
  decorateChart(ch) {
    let ctl = ch.el.querySelector('.axis-ctrls');
    if (!ctl) {
      ctl = document.createElement('div'); ctl.className = 'axis-ctrls';
      ctl.innerHTML = `<button data-k="auto" data-tip="Auto-scale (double-click the price axis)" aria-label="Auto scale">A</button><button data-k="log" data-tip="Logarithmic scale" aria-label="Log scale">L</button><button data-k="countdown" data-tip="Candle countdown" aria-label="Candle countdown">${icon('timer', 12, 2)}</button>`;
      ctl.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.k === 'auto') ch.resetPrice();
        else ch.setOpt(b.dataset.k, !ch.s[b.dataset.k]);
        this.decorateChart(ch);
      });
      ch.el.append(ctl);
      // capture: the chart's own handler cancels an unfinished drawing, and that right-click should not open a menu
      ch.el.addEventListener('contextmenu', e => { if (e.target === ch.over && this.tool === 'cursor' && !this.zoomMode && !ch.drawings.creating) { this.setActive(ch); this.alerts.chartMenu(ch, e); } }, true);
      // floating nav toolbar (spec §14)
      const nav = document.createElement('div'); nav.className = 'nav-bar';
      nav.innerHTML = `<div class="grp"><button class="chart-btn" data-n="out" aria-label="Zoom out" data-tip="Zoom out">${icon('minus', 14, 1.5)}</button><button class="chart-btn" data-n="in" aria-label="Zoom in" data-tip="Zoom in">${icon('plus', 14, 1.5)}</button></div>
        <div class="grp"><button class="chart-btn" data-n="left" aria-label="Scroll to the left" data-tip="Scroll to the left">${icon('chevron-left', 14, 1.5)}</button><button class="chart-btn" data-n="right" aria-label="Scroll to the right" data-tip="Scroll to the right">${icon('chevron-right', 14, 1.5)}</button></div>
        <div class="grp"><button class="chart-btn" data-n="reset" aria-label="Reset chart" data-tip="Reset chart">${icon('rotate-ccw', 14, 1.5)}</button></div>`;
      nav.addEventListener('click', e => {
        const b = e.target.closest('[data-n]'); if (!b) return;
        const k = b.dataset.n;
        if (k === 'in') ch.zoomAt(ch.lastInView() ? ch.plotW : ch.plotW / 2, 1.25);
        if (k === 'out') ch.zoomAt(ch.lastInView() ? ch.plotW : ch.plotW / 2, 0.8);
        if (k === 'left') ch.pan(ch.plotW / 4);
        if (k === 'right') ch.pan(-ch.plotW / 4);
        if (k === 'reset') ch.resetView();
      });
      nav.addEventListener('pointerleave', () => nav.classList.remove('show'));
      ch.el.append(nav); ch.navBar = nav;
      ch.liveBtn.classList.add('chart-btn');
      const ex = document.createElement('button'); ex.className = 'chart-btn expand-btn'; ex.setAttribute('aria-label', 'Expand pane'); ex.dataset.tip = 'Expand pane';
      ex.onclick = () => this.toggleMaximize(ch);
      ch.el.append(ex); ch.expandBtn = ex;
    }
    ch.expandBtn.classList.toggle('hidden', this.ws.layout === 'l1');
    ch.expandBtn.innerHTML = icon($('#charts').classList.contains('maxed') ? 'minimize-2' : 'maximize-2', 12, 1.5);
    ctl.querySelector('[data-k=auto]').classList.toggle('on', !!(ch.panes[0] && ch.panes[0].auto));
    ctl.querySelector('[data-k=log]').classList.toggle('on', !!ch.s.log);
    ctl.querySelector('[data-k=countdown]').classList.toggle('on', ch.s.countdown !== false);
  }
  toggleMaximize(ch) {
    this.setActive(ch);
    $('#charts').classList.toggle('maxed');
    for (const c of this.charts) this.decorateChart(c);
    this.resizeAll();
  }
  async openStock(id, newWorkspace = false) {
    await loadRegistry();
    if (!isStockId(id) || !hub.meta(id)) return toast('Stock is unavailable in the verified Dhan directory');
    if (newWorkspace) {
      const existing = this.state.workspaces.findIndex(w => w.charts.some(c => c.root === id));
      if (existing >= 0) this.state.ws = existing;
      else {
        const wid = Math.max(0, ...this.state.workspaces.map(w => w.id)) + 1;
        this.state.workspaces.push({ id: wid, name: hub.meta(id).underlying, layout: 'l1', active: 0,
          charts: [createChartSettings(CHART_DEFAULT,{root:id})] });
        this.state.ws = this.state.workspaces.length - 1;
      }
      this.mountCharts();
    } else this.active?.setSymbol(id);
    hub.focus(id); this.save(); this.renderTicker(); this.renderTabs();
    this.dock.sync(this.state.panels, id);
    loadRegistry().then(() => { for (const ch of this.charts) if (ch.s.root === id) { ch.inds.recompute(); ch.invalidate(); } });
  }
  setActive(ch, force) {
    if (!ch || (ch === this.active && !force)) return;
    if (this.active) this.active.el.classList.remove('active');
    this.active = ch;
    hub.focus(ch.s.root);
    ch.el.classList.add('active');
    this.ws.active = this.charts.indexOf(ch);
    this.syncBigTradeThresholds();this.syncActiveUrl();
    this.save();
    this.renderTicker();
    this.dock.sync(this.state.panels, ch.s.root);
    for(const id of ['big','tape'])this.dock.get(id)?.schedule();
  }
  syncCrosshair(src, t) {
    if (!this.state.syncCrosshair || this.charts.length < 2) return;
    this.syncX = t; this.syncSource = src;
    for (const c of this.charts) if (c !== src) c.invalidateOverlay();
  }
  setLayout(id) { this.ws.layout = id; $('#charts').classList.remove('maxed'); this.save(); this.mountCharts(); }
  focusTime(t) {
    const ch = this.active; if (!ch) return;
    const i = ch.idxAtTime(t);
    ch.ro = i - (ch.bars.length - 1) + ch.plotW / ch.spacing / 2;
    ch.clampView(); ch.invalidate();
  }
  syncActiveUrl() {
    if(this.requestedStock || !this.active)return;
    if(new URLSearchParams(location.search).get('symbol')!==this.active.s.root)history.replaceState(history.state,'',chartSettingsUrl(location.href,this.active.s.root));
  }
  chartBigMin(root, chart) {
    const target=chart || (this.active?.s.root===root?this.active:this.charts.find(c=>c.s.root===root));
    return target?target.studyIn('bubbles').min:(this.state.bigMin?.[root] || (root==='GC'?30:50));
  }
  syncBigTradeThresholds() {
    const groups=new Map();
    for(const ch of this.charts||[]){const root=ch.s.root,min=this.chartBigMin(root,ch);groups.set(root,Math.min(groups.get(root)??Infinity,min));}
    for(const [root,min]of groups)hub.sym(root).setBigMin(min);
  }
  setBigMin(root, min, chart) {
    const target=chart || (this.active?.s.root===root?this.active:this.charts.find(c=>c.s.root===root));
    if(!target)return;
    target.s.studyInputs={...target.s.studyInputs,bubbles:{...target.studyIn('bubbles'),min}};
    this.syncBigTradeThresholds();this.save();target.legend.render();target.invalidate();
    for(const id of ['big','tape','alerts'])this.dock?.get(id)?.schedule();
  }
  // Drawing history retains the chart slot and symbol even across workspace remounts.
  recordDrawing(ch, before, after, root = ch.s.root) {
    this.undo.push({ settings: ch.s, root, before, after }); if (this.undo.length > 100) this.undo.shift();
    this.redo = []; this.renderUndo();
  }
  applyDrawingState(entry, json) {
    const ch = this.charts.find(c => c.s === entry.settings);
    if (ch) ch.drawings.applyJSON(json, entry.root);
    else {
      entry.settings.drawingsBySymbol ||= {};
      entry.settings.drawingsBySymbol[entry.root] = JSON.parse(json || '[]');
      if (entry.settings.root === entry.root) entry.settings.drawings = entry.settings.drawingsBySymbol[entry.root];
      this.save();
    }
  }
  undoDrawing() { const e = this.undo.pop(); if (!e) return; this.redo.push(e); this.applyDrawingState(e, e.before); this.renderUndo(); }
  redoDrawing() { const e = this.redo.pop(); if (!e) return; this.undo.push(e); this.applyDrawingState(e, e.after); this.renderUndo(); }
  renderUndo() {
    const sb = $('#statusbar');
    sb.querySelector('[data-k=undo]').disabled = !this.undo.length;
    sb.querySelector('[data-k=redo]').disabled = !this.redo.length;
  }

  // ---------------------------------------------------------------- top bar (§4)
  buildTopbar() {
    const el = $('#topbar');
    el.innerHTML = `
      <a class="brand" href="#" aria-label="Gravity">
        <svg viewBox="0 0 32 32" aria-hidden="true"><ellipse cx="16" cy="16" rx="13.5" ry="5.6" fill="none" stroke="#d97757" stroke-width="2.6" transform="rotate(-28 16 16)"/><circle cx="16" cy="16" r="6.2" fill="#d97757"/><circle cx="27" cy="9.8" r="2.6" fill="#e6e7ec"/></svg>
        <span>gravity</span></a>
      <button class="tb-layouts" data-tip="Layouts" aria-label="Layouts"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><rect x="3" y="4" width="18" height="14" rx="4"/><path d="M8 21h8"/></svg>${icon('chevron-down', 14, 2)}</button>
      <div class="tabs" role="tablist" aria-label="Workspaces"></div>
      <div class="tb-right">
        <button class="tb-icon" data-act="shot" data-tip="Save a screenshot of the charts" aria-label="Screenshot">${icon('camera', 14, 1.5)}</button>
        <button class="tb-icon" data-act="settings" data-tip="Settings" aria-label="Settings">${icon('settings', 14, 1.5)}</button>
        <button class="tb-icon" data-act="status" data-tip="Server status" aria-label="Server status">${icon('activity', 14, 1.5)}</button>
        <span class="tb-vsep"></span>
        <button class="avatar" data-act="menu" aria-label="Menu">G</button>
      </div>`;
    el.querySelector('.tb-layouts').onclick = e => this.openLayoutMenu(e.currentTarget);
    el.querySelector('.brand').onclick = e => e.preventDefault();
    el.querySelector('[data-act=shot]').onclick = () => this.screenshot();
    el.querySelector('[data-act=status]').onclick = () => this.openStatusDialog();
    el.querySelector('[data-act=settings]').onclick = e => this.openAppMenu(e.currentTarget);
    el.querySelector('[data-act=menu]').onclick = e => this.openAppMenu(e.currentTarget);
  }
  renderTabs() {
    const tabs = $('#topbar .tabs');
    tabs.innerHTML = this.state.workspaces.map((w, i) => {
      const root = (w.charts[0] && w.charts[0].root) || CHART_DEFAULT.root;
      return `<div class="tab${i === this.state.ws ? ' active' : ''}" role="tab" tabindex="0" aria-selected="${i === this.state.ws}" data-i="${i}" title="Double-click to rename">
        <span class="tab-ic ${root.toLowerCase()}">${escapeHTML(root === 'NIFTY_SPOT' ? 'NIFTY' : root.replace(/^EQ:/, ''))}</span>
        <span class="tab-name">${escapeHTML(w.name)}</span>
        ${this.state.workspaces.length > 1 ? `<button class="tab-x" data-x="${i}" aria-label="Close workspace">${icon('x', 12, 1.8)}</button>` : ''}
      </div>`;
    }).join('') + `<span class="tab-sep"></span><button class="tab-add" data-tip="New workspace" aria-label="New workspace">${icon('plus', 16, 1.8)}</button>`;
    tabs.querySelectorAll('.tab').forEach(t => {
      const go = () => { const i = +t.dataset.i; if (i === this.state.ws) return; this.state.ws = i; this.save(); this.mountCharts(); };
      t.onclick = e => { if (!e.target.closest('.tab-x')) go(); };
      t.onkeydown = e => { if (e.key === 'Enter') go(); };
      t.ondblclick = () => this.renameTab(t, +t.dataset.i);
    });
    tabs.querySelectorAll('.tab-x').forEach(b => b.onclick = e => {
      e.stopPropagation();
      const i = +b.dataset.x;
      this.state.workspaces.splice(i, 1);
      if (this.state.ws >= this.state.workspaces.length) this.state.ws = this.state.workspaces.length - 1;
      else if (this.state.ws > i) this.state.ws--;
      this.save(); this.mountCharts();
    });
    tabs.querySelector('.tab-add').onclick = () => {
      const id = Math.max(0, ...this.state.workspaces.map(w => w.id)) + 1;
      const root = this.active ? this.active.s.root : 'NQ';
      this.state.workspaces.push({ id, name: 'Workspace ' + id, layout: 'l1', active: 0, charts: [createChartSettings(CHART_DEFAULT,{root})] });
      this.state.ws = this.state.workspaces.length - 1; this.save(); this.mountCharts();
    };
  }
  renameTab(t, i) {
    const nameEl = t.querySelector('.tab-name');
    const inp = document.createElement('input'); inp.value = this.state.workspaces[i].name; inp.setAttribute('aria-label', 'Workspace name');
    nameEl.replaceWith(inp); inp.focus(); inp.select();
    let done = false;
    const fin = ok => { if (done) return; done = true; if (ok && inp.value.trim()) this.state.workspaces[i].name = inp.value.trim().slice(0, 40); this.save(); this.renderTabs(); };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') fin(true); if (e.key === 'Escape') fin(false); };
    inp.onblur = () => fin(true);
  }

  // ---------------------------------------------------------------- ticker bar (§5)
  buildTicker() {
    const el = $('#tickerbar');
    el.innerHTML = `
      <div class="tk-left">
        <button class="tk-search" data-tip="Symbol search" data-kbd="/" aria-label="Symbol search">${icon('search', 16, 1.8)}</button>
        <button class="tk-symbol" aria-label="Change symbol"><span class="ex">CME</span><span class="sym">NQ1!</span></button>
        <div class="pills" role="group" aria-label="Interval"></div>
        <button class="tk-drop" data-k="type" data-tip="Chart type" aria-label="Chart type"><span class="ti"></span>${icon('chevron-down', 12, 2)}</button>
        <button class="tk-drop" data-k="layout" data-tip="Layout" aria-label="Layout"><span class="li"></span>${icon('chevron-down', 12, 2)}</button>
        <div class="tk-pricewrap"><span class="tk-price">—</span><span class="tk-pct">—</span></div>
        <div class="tk-vol"><span class="lbl">24H VOLUME</span><span class="val num">—</span></div>
      </div>
      <div class="tk-right">
        <button class="tk-btn" data-k="ind" data-kbd="⌘K" data-tip="Indicators"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 20V10m-6 10V4M6 20v-6"/></svg><span class="lbl">Indicators</span><span class="div"></span><span class="cnt"><b>0</b>/${MAX_INDICATORS}</span></button>
        <button class="tk-btn" data-k="opt">${icon('grid-2x2', 12, 1.5)}<span class="lbl">Options</span></button>
        <button class="tk-ibtn" data-k="heat" data-tip="Order book heatmap" data-kbd="⌥⇧H" aria-label="Heatmap">${icon('flame', 12, 1.5)}</button>
        <button class="tk-ibtn" data-k="bubbles" data-tip="Big trade bubbles" aria-label="Big trade bubbles">${icon('circle-dot', 13, 1.8)}</button>
        <button class="tk-ibtn" data-k="book" data-tip="Orderbook" aria-label="Orderbook">${icon('book-open', 13, 1.8)}</button>
        <button class="tk-ibtn" data-k="tape" data-tip="Tape" aria-label="Tape">${icon('scroll-text', 13, 1.8)}</button>
        <button class="tk-ibtn" data-k="alerts" data-tip="Alerts" data-kbd="⌥A" aria-label="Alerts">${icon('bell', 13, 1.8)}</button>
        <button class="tk-ibtn" data-k="cvd" data-tip="CVD pane" aria-label="CVD pane">${icon('activity', 12, 1.6)}</button>
        <button class="tk-btn" data-k="watchlist" aria-label="F&O Watchlist">Watchlist</button><button class="tk-btn" data-k="panels">${icon('panels-top-left', 12, 1.5)}<span class="lbl">Panels</span><i class="tk-dot hidden"></i></button>
      </div>`;
    el.querySelector('.tk-search').onclick = () => this.openSymbolDialog();
    el.querySelector('.tk-symbol').onclick = () => this.openSymbolDialog();
    el.querySelector('[data-k=type]').onclick = e => this.openTypeMenu(e.currentTarget);
    el.querySelector('[data-k=layout]').onclick = e => this.openLayoutMenu(e.currentTarget);
    el.querySelector('[data-k=ind]').onclick = () => this.openIndicatorsDialog();
    el.querySelector('[data-k=opt]').onclick = e => this.openOptionsMenu(e.currentTarget);
    el.querySelector('[data-k=watchlist]').onclick = () => this.togglePanel('watchlist');
    el.querySelector('[data-k=panels]').onclick = e => this.openPanelsMenu(e.currentTarget);
    el.querySelector('[data-k=heat]').onclick = () => this.active && this.active.setStudy('heatmap', !this.active.studyVis('heatmap'));
    el.querySelector('[data-k=bubbles]').onclick = () => this.active && this.active.setStudy('bubbles', !this.active.studyVis('bubbles'));
    el.querySelector('[data-k=cvd]').onclick = () => this.active && this.active.setStudy('cvd', !this.active.studyVis('cvd'));
    el.querySelector('[data-k=book]').onclick = () => this.togglePanel('book');
    el.querySelector('[data-k=tape]').onclick = () => this.togglePanel('tape');
    el.querySelector('[data-k=alerts]').onclick = () => this.togglePanel('alerts');
    this.bigTradeOffs = new Map();
    const listen = () => { for (const root of hub.symbols.keys()) if (!this.bigTradeOffs.has(root)) this.bigTradeOffs.set(root, hub.sym(root).on('bigtrade', row => this.onBigTrade(root, row))); };
    listen(); hub.on('symbols', listen);
  }
  renderTicker() {
    const ch = this.active; if (!ch) return;
    const el = $('#tickerbar'), s = ch.s;
    const meta = hub.meta(s.root) || ch.sym.meta;
    el.querySelector('.tk-symbol .ex').textContent = (meta.exchange || 'CME') + (meta.kind === 'EQ' ? '.EQ' : meta.kind === 'INDEX' ? '.IDX' : '.F');
    el.querySelector('.tk-symbol .sym').textContent = (s.root === 'NIFTY_SPOT' ? 'NIFTY' : meta.kind === 'EQ' ? (meta.underlying || s.root.slice(3)) : s.root) + (isStockId(s.root) || meta.kind === 'INDEX' ? '' : '1!');
    el.querySelector('.tk-vol .lbl').textContent = isDhanSymbol(s.root) ? (s.root === 'NIFTY' ? 'SESSION QTY ÷10' : 'SESSION VOLUME') : '24H VOLUME';
    const favs = this.state.favTfs || PILL_TFS;
    const pills = [...favs]; if (!pills.includes(s.tf)) pills.push(s.tf);
    pills.sort((a, b) => a - b);
    const pg = el.querySelector('.pills');
    const prevGl = pg.querySelector('.pill-glider');
    const from = prevGl ? { l: prevGl.style.left, w: prevGl.style.width } : null;
    pg.innerHTML = '<span class="pill-glider"></span>' + pills.map(tf => `<button class="pill${tf === s.tf ? ' active' : ''}" data-tf="${tf}" aria-pressed="${tf === s.tf}" data-tip="${tfLong(tf)}">${tfLabel(tf)}</button>`).join('') + `<button class="pill chev" aria-label="All intervals">${icon('chevron-down', 12, 2)}</button>`;
    pg.querySelectorAll('[data-tf]').forEach(b => b.onclick = () => ch.setTf(+b.dataset.tf));
    pg.querySelector('.chev').onclick = e => this.openTfMenu(e.currentTarget, ch);
    const act = pg.querySelector('.pill.active'), gl = pg.querySelector('.pill-glider');
    if (from && from.l) { gl.style.transition = 'none'; gl.style.left = from.l; gl.style.width = from.w; void gl.offsetWidth; gl.style.transition = ''; }
    if (act) { gl.style.left = act.offsetLeft + 'px'; gl.style.width = act.offsetWidth + 'px'; } else gl.style.width = '0';
    el.querySelector('[data-k=type] .ti').innerHTML = TYPE_ICONS[s.type] || TYPE_ICONS.candles;
    el.querySelector('[data-k=layout] .li').innerHTML = LAYOUT_IC[this.ws.layout];
    el.querySelector('[data-k=ind] .cnt').innerHTML = `<b>${ch.inds.counted()}</b>/${MAX_INDICATORS}`;
    el.querySelector('[data-k=heat]').classList.toggle('on', ch.studyVis('heatmap') || s.type === 'heatmap');
    el.querySelector('[data-k=bubbles]').classList.toggle('on', ch.studyVis('bubbles'));
    el.querySelector('[data-k=cvd]').classList.toggle('on', ch.studyVis('cvd'));
    el.querySelector('[data-k=book]').classList.toggle('on', this.state.panels.includes('book'));
    el.querySelector('[data-k=tape]').classList.toggle('on', this.state.panels.includes('tape'));
    el.querySelector('[data-k=alerts]').classList.toggle('on', this.alerts.inUse);
    el.querySelector('[data-k=panels]').classList.toggle('on', this.state.panels.length > 0);
    const folded = this.state.panels.length > 0;
    $('#app').classList.toggle('folded', folded);
    el.querySelector('.tk-dot').classList.toggle('hidden', !folded);
    this.renderTickerPrice();
  }
  tickerDirty() { if (!this._tkRaf) this._tkRaf = requestAnimationFrame(() => { this._tkRaf = 0; this.renderTickerPrice(); }); }
  renderTickerPrice() {
    const ch = this.active; if (!ch) return;
    const el = $('#tickerbar');
    const sym = ch.sym, meta = hub.meta(ch.s.root) || sym.meta;
    const last = sym.lastPrice != null ? sym.lastPrice : meta.lastPrice;
    const txt = last != null ? fmtPriceComma(last, meta.decimals) : '—';
    const pe = el.querySelector('.tk-price');
    if (pe.dataset.v !== txt) { // digits roll when they change
      const old = pe.dataset.v || '';
      pe.innerHTML = [...txt].map((c, i) => `<span class="dg${old.length === txt.length && old[i] !== c ? ' roll' : ''}">${c}</span>`).join('');
      pe.dataset.v = txt;
    }
    const pc = el.querySelector('.tk-pct');
    if (last != null && meta.prevClose) {
      const pct = (last - meta.prevClose) / meta.prevClose * 100;
      pc.textContent = (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%';
    } else pc.textContent = '—';
    const statuses = hub.status?.symbols;
    const ds = isDhanSymbol(ch.s.root) ? (hub.watchlist.get(ch.s.root) || (Array.isArray(statuses) ? statuses : Object.values(statuses || {})).find(s => s.symbol === ch.sym.meta.symbol)) : null;
    const vol = ds?.dayVolume ?? ((meta.dayVolume || 0) + (sym.dayVolLive || 0));
    el.querySelector('.tk-vol').style.display = meta.volumeAvailable === false || meta.kind === 'INDEX' ? 'none' : '';
    el.querySelector('.tk-vol .val').textContent = fmtVol(vol) + (ch.s.root === 'NIFTY' ? ' scaled units' : ' ' + (ch.sym.meta.quantityUnit || 'contracts'));
    document.title = (last != null ? fmtPrice(last, meta.decimals) + ' · ' : '') + (ch.s.root === 'NIFTY_SPOT' ? 'Nifty Index' : ch.s.root.replace(/^EQ:/, '')) + ' · Gravity';
  }

  // ---------------------------------------------------------------- tool sidebar (§6)
  buildDrawbar() { if (!this.drawToolbar) this.drawToolbar = new DrawToolbar(this, $('#drawbar')); else this.drawToolbar.render(); }
  openToolGroup(btn) { this.drawToolbar.openGroup(btn); }
  renderDrawbar() { this.drawToolbar?.render(); }
  setTool(t) {
    if (t !== 'cursor' && !toolDef(t)) return;
    this.tool = t;
    const group = TOOL_GROUPS.find(g => g.tools.some(tool => tool.id === t));
    if (group) { this.state.groupTool[group.id] = t; this.save(); }
    this.renderDrawbar(); this.applyCursor();
  }
  applyCursor() {
    const cursor = this.cursorCss();
    for (const ch of this.charts) ch.over.style.cursor = cursor;
  }
  cursorCss() { return this.zoomMode ? 'zoom-in' : this.tool !== 'cursor' ? 'crosshair' : this.crosshairMode === 'default' ? 'default' : this.crosshairMode === 'dot' ? 'none' : 'crosshair'; }
  deleteDrawings() {
    const ch = this.active; if (!ch) return;
    if (ch.drawings.deleteSelected()) return;
    if (!ch.drawings.items.length) { toast('There are no drawings on this chart.', 1800); return; }
    openDialog((d, close) => {
      d.classList.add('card'); d.style.width = 'min(420px, calc(100vw - 32px))';
      d.innerHTML = `<div class="dlg-head">Remove all drawings on ${escapeHTML(ch.s.root)}?<span class="sp"></span></div>
        <div style="padding:0 20px;color:var(--text-muted);font-size:13px">${ch.drawings.items.length} drawing(s) will be removed. You can undo this from the status bar.</div>
        <div class="dlg-foot" style="padding:16px"><button class="btn" data-a="no">Cancel</button><button class="btn danger" data-a="yes">Remove all</button></div>`;
      d.querySelector('[data-a=no]').onclick = close;
      d.querySelector('[data-a=yes]').onclick = () => { ch.drawings.clearAll(); close(); };
    });
  }

  // ---------------------------------------------------------------- status bar (§13)
  buildStatus() {
    $('#statusbar').innerHTML = `
      <div class="sb-left">
        <button class="sb-btn" data-open-agents aria-label="Agents" data-tip="Build history and agents"><img src="/assets/icons/bot-message-square.svg" width="17" height="17" alt="" class="agents-icon"><span>Agents</span></button>
        <button class="sb-btn" data-k="undo" aria-label="Undo" data-tip="Undo" data-kbd="⌘Z" disabled>${icon('undo-2', 16, 1.6)}</button>
        <button class="sb-btn" data-k="redo" aria-label="Redo" data-tip="Redo" data-kbd="⌘⇧Z" disabled>${icon('redo-2', 16, 1.6)}</button>
        <span class="sb-src">Rithmic · CME</span>
      </div>
      <div class="sb-right">
        <button class="sb-btn sb-sound hidden" data-k="sound" data-tip="The browser blocks alert sounds until you click">Click to enable sound</button>
        <span class="sb-item" data-k="feed"><span class="dot idle"></span><span class="t">Connecting</span></span>
        <span class="sb-sep sb-hide-sm"></span>
        <span class="sb-item sb-hide-sm" data-k="event"></span>
        <span class="sb-item sb-hide-sm" data-k="sess"></span>
        <span class="sb-item btn sb-tz" data-k="tz" role="button" tabindex="0" data-tip="Chart time zone"></span>
        <span class="sb-item sb-clock" data-k="clock">--:--:--</span>
        <span class="sb-sep"></span>
        <span class="sb-item" data-k="lat" data-tip="Round trip to the Gravity server"><span class="dot idle"></span><span class="t num">—</span></span>
      </div>`;
    const sb = $('#statusbar');
    sb.querySelector('[data-open-agents]').onclick = () => this.agents.open();
    this.agents.updateBadge();
    sb.querySelector('[data-k=sound]').onclick = () => this.alerts.sound.unlock();
    sb.querySelector('[data-k=undo]').onclick = () => this.undoDrawing();
    sb.querySelector('[data-k=redo]').onclick = () => this.redoDrawing();
    const tz = sb.querySelector('[data-k=tz]');
    tz.onclick = () => this.openTzMenu(tz);
    tz.onkeydown = e => { if (e.key === 'Enter') this.openTzMenu(tz); };
  }
  renderStatus() {
    const sb = $('#statusbar');
    sb.querySelector('.sb-src').textContent = isDhanSymbol(this.active?.s.root) ? 'Dhan · NSE · ' + (this.active?.sym.meta.kind === 'INDEX' ? 'Index' : this.active?.sym.meta.quantityUnit || 'lots') : 'Rithmic · CME';
    let banner = document.querySelector('.dhan-auth-banner');
    if (!banner) { banner = document.createElement('div'); banner.className = 'dhan-auth-banner hidden'; banner.setAttribute('role', 'status'); banner.textContent = 'Dhan access unavailable — check the token and Data APIs plan. Live NSE data is paused.'; document.body.append(banner); }
    banner.classList.toggle('hidden', hub.status?.dhan?.auth !== 'expired');
    const feed = sb.querySelector('[data-k=feed]');
    const resolved = chartFeedStatus(this.active, hub);
    const cls = resolved.cls === 'on' ? '' : resolved.cls === 'stale' ? 'warn' : /^Market /.test(resolved.text) ? 'idle' : 'bad';
    feed.querySelector('.dot').className = 'dot ' + cls;
    feed.querySelector('.t').textContent = resolved.text;
    const status = hub.status;
    const arr = status && Array.isArray(status.symbols) ? status.symbols : status && status.symbols ? Object.values(status.symbols) : [];
    feed.title = resolved.detail + '\n' + arr.map(s => `${s.symbol}: last event ${s.lastEventAgeMs} ms ago · ${s.tradesToday} trades today · ${s.bookLevels} book levels`).join('\n');
    const lat = sb.querySelector('[data-k=lat]');
    const L = hub.latency;
    lat.querySelector('.dot').className = 'dot ' + (L == null ? 'bad' : L < 250 ? '' : L < 800 ? 'warn' : 'bad');
    lat.querySelector('.t').textContent = L == null ? '—' : L + 'ms';
    sb.querySelector('[data-k=tz]').textContent = this.state.tz === 'UTC' ? 'UTC' : tzLabel(this.tz);
  }
  tick1s() {
    const now = Date.now();
    refreshChartFeedLegends(this.charts);
    const sb = $('#statusbar');
    sb.querySelector('[data-k=clock]').textContent = fmtHMS(now, this.tz);
    if (isDhanSymbol(this.active?.s.root)) {
      const market = chartMarketSession(this.active, hub, { now });
      const mins = market.minute;
      this.marketOpen = market.open;
      sb.querySelector('[data-k=sess]').textContent = this.marketOpen ? `NSE closes ${Math.floor((market.closeMinute - mins) / 60)}h ${(market.closeMinute - mins) % 60}m` : market.holiday ? 'Market holiday' : 'NSE closed';
      const ev = sb.querySelector('[data-k=event]');
      const symbols = hub.status?.symbols;
      const ds = (Array.isArray(symbols) ? symbols : Object.values(symbols || {})).find(s => s.symbol === this.active?.sym.meta.symbol) || hub.watchlist.get(this.active?.s.root);
      ev.textContent = `${hhmm(market.openMinute)}–${hhmm(market.closeMinute)} IST${ds?.oi != null ? ' · OI ' + fmtVol(ds.oi) + ' units' : ''}`; ev.classList.remove('hidden');
      this.renderStatus(); for (const c of this.charts) if (c.s.countdown !== false) c.invalidate();
      return;
    }
    // CME Globex: Sun–Fri 18:00 → 17:00 ET, with the RTH lane of the active symbol
    const et = new Date(now + tzOffset('America/New_York', now));
    const mins = et.getUTCHours() * 60 + et.getUTCMinutes() + et.getUTCSeconds() / 60, dow = et.getUTCDay();
    const weekend = dow === 6 || (dow === 0 && mins < 18 * 60) || (dow === 5 && mins >= 17 * 60);
    const maint = mins >= 17 * 60 && mins < 18 * 60;
    const cme = chartMarketSession(this.active, hub, { now });
    this.marketOpen = cme.open;
    const fmtD = m => { m = Math.max(0, Math.round(m)); return m >= 60 ? Math.floor(m / 60) + 'h' + (m % 60 && m < 600 ? ' ' + (m % 60) + 'm' : '') : m + 'm'; };
    let txt;
    if (weekend) txt = 'CME closed';
    else if (cme.holiday) txt = 'CME holiday';
    else if (maint) txt = `CME opens ${fmtD(18 * 60 - mins)}`;
    else txt = `NY closes ${fmtD(mins < 17 * 60 ? 17 * 60 - mins : 17 * 60 + 1440 - mins)}`;
    const root = this.active ? this.active.s.root : 'NQ';
    const [rs, re] = RTH[root] || RTH.NQ;
    const pos = m => ((m - 18 * 60 + 1440) % 1440) / (23 * 60) * 56;
    const nowX = weekend || maint ? -2 : pos(mins);
    sb.querySelector('[data-k=sess]').innerHTML = `<svg class="sess-svg" width="56" height="14" viewBox="0 0 56 14" aria-hidden="true"><rect x="0" y="5.75" width="56" height="2.5" rx="1.25" fill="rgba(255,255,255,.08)"/><rect x="${pos(rs).toFixed(1)}" y="5.75" width="${(pos(re) - pos(rs)).toFixed(1)}" height="2.5" rx="1.25" fill="#d97757"/><rect x="${nowX.toFixed(1)}" y="2" width="1" height="10" fill="#e6e7ec"/></svg><span>${txt}</span>`;
    let ev = '';
    if (!weekend && !maint) {
      if (mins < rs) ev = `<span class="dot idle"></span><b>RTH</b> opens in ${fmtD(rs - mins)}`;
      else if (mins < re) ev = `<span class="dot"></span><b>RTH</b> closes in ${fmtD(re - mins)}`;
    }
    const evEl = sb.querySelector('[data-k=event]');
    evEl.innerHTML = ev; evEl.classList.toggle('hidden', !ev);
    this.renderStatus();
    for (const c of this.charts) { if (c.s.countdown !== false) c.invalidate(); }
  }

  // ---------------------------------------------------------------- menus (§12)
  openTfMenu(anchor, ch) {
    const collapsed = this.state.tfCollapsed || {};
    openPopover(anchor, (el, close) => {
      el.style.width = '190px';
      const groups = [['Seconds', TFS.filter(t => t < 60)], ['Minutes', TFS.filter(t => t >= 60 && t < 3600)], ['Hours', TFS.filter(t => t >= 3600 && t < 86400)], ['Days', TFS.filter(t => t >= 86400)]];
      groups.forEach(([name, list], gi) => {
        if (gi) sep(el);
        const h = sec(el, name);
        const tb = document.createElement('button'); tb.setAttribute('aria-label', 'Collapse ' + name); tb.innerHTML = icon(collapsed[name] ? 'chevron-down' : 'chevron-left', 12, 2);
        h.append(tb);
        const box = document.createElement('div'); if (collapsed[name]) box.classList.add('hidden');
        el.append(box);
        tb.onclick = () => { collapsed[name] = !collapsed[name]; this.state.tfCollapsed = collapsed; this.save(); box.classList.toggle('hidden'); tb.innerHTML = icon(collapsed[name] ? 'chevron-down' : 'chevron-left', 12, 2); };
        for (const tf of list) {
          const fav = (this.state.favTfs || PILL_TFS).includes(tf);
          item(box, { label: tfLong(tf), sel: tf === ch.s.tf, right: `<span class="star${fav ? ' on' : ''}" data-star="${tf}" role="button" aria-label="Favourite">${icon('star', 14, 1.6)}</span>`, onClick: e => {
            if (e.target.closest('[data-star]')) {
              const favs = new Set(this.state.favTfs || PILL_TFS);
              favs.has(tf) ? favs.delete(tf) : favs.add(tf);
              this.state.favTfs = [...favs].sort((a, b) => a - b); this.save();
              e.target.closest('[data-star]').classList.toggle('on', favs.has(tf));
              this.renderTicker();
              return;
            }
            ch.setTf(tf); close();
          } });
        }
      });
    });
  }
  openTypeMenu(anchor) {
    const ch = this.active;
    openPopover(anchor, (el, close) => {
      el.style.width = '220px'; el.classList.add('ctype');
      CHART_TYPES.forEach((t, k) => {
        if (t.sec) { if (k) sep(el); sec(el, t.sec); return; }
        item(el, { label: t.label, ic: `<span class="mi-ic">${TYPE_ICONS[t.id]}</span>`, sel: ch.s.type === t.id, check: ch.s.type === t.id, onClick: () => { ch.setType(t.id); this.renderTicker(); close(); } });
      });
      const n = document.createElement('div'); n.className = 'menu-note';
      n.textContent = 'Footprint needs about 60 px per bar. Zoom in with the wheel; zoomed out it shows candles.';
      el.append(n);
    });
  }
  openLayoutMenu(anchor) {
    openPopover(anchor, (el, close) => {
      el.style.width = '240px';
      sec(el, 'Layout');
      for (const l of LAYOUTS) item(el, { label: l.label, ic: `<span class="mi-glyph">${LAYOUT_IC[l.id]}</span>`, sel: this.ws.layout === l.id, check: this.ws.layout === l.id, onClick: () => { close(); this.setLayout(l.id); } });
      sep(el);
      toggleItem(el, { label: 'Sync crosshair', on: this.state.syncCrosshair !== false, onChange: v => { this.state.syncCrosshair = v; this.save(); } });
    });
  }
  openOptionsMenu(anchor) {
    const ch = this.active;
    const g = n => `<span class="mi-glyph">${icon(n, 15, 1.6)}</span>`;
    openPopover(anchor, (el) => {
      el.style.width = '280px';
      sec(el, 'Order flow');
      toggleItem(el, { label: 'Volume footprint', ic: g('layers'), on: ch.studyVis('footprint'), onChange: v => { ch.setStudy('footprint', v); this.renderTicker(); } });
      toggleItem(el, { label: 'Order book heatmap', ic: g('flame'), on: ch.studyVis('heatmap'), onChange: v => { ch.setStudy('heatmap', v); this.renderTicker(); } });
      toggleItem(el, { label: 'Big trade bubbles', ic: g('circle-dot'), on: ch.studyVis('bubbles'), extra: `<span style="font-size:11px">min</span><input type="number" min="1" step="1" value="${ch.studyIn('bubbles').min}" aria-label="Minimum big trade size">`, onChange: v => { ch.setStudy('bubbles', v); this.renderTicker(); } });
      el.querySelector('input[type=number]').onchange = e => { this.setBigMin(ch.s.root, Math.max(1, +e.target.value || 1),ch); ch.legend.render(); };
      for (const [id, ic] of [['svp', 'chart-bar-big'], ['vvp', 'rows-3'], ['dsp', 'git-commit-horizontal'], ['dprof', 'columns-2'], ['obprof', 'book-open'], ['cvd', 'activity']]) toggleItem(el, { label: studyTitle(STUDY[id], ch.s.root), ic: g(ic), on: ch.studyVis(id), onChange: v => { ch.setStudy(id, v); this.renderTicker(); } });
      const more = document.createElement('div'); more.className = 'menu-note'; more.textContent = 'Settings for each study: Indicators → Order Flow, or the gear in the legend.'; el.append(more);
      sep(el); sec(el, 'Chart');
      toggleItem(el, { label: 'Volume', ic: g('chart-column'), on: ch.s.volume !== false, onChange: v => ch.setOpt('volume', v) });
      toggleItem(el, { label: 'Grid lines', ic: g('grid-2x2'), on: !!ch.s.grid, onChange: v => ch.setOpt('grid', v) });
      toggleItem(el, { label: 'Candle countdown', ic: g('timer'), on: ch.s.countdown !== false, onChange: v => { ch.setOpt('countdown', v); this.decorateChart(ch); } });
      toggleItem(el, { label: 'Log scale', ic: g('spline'), on: !!ch.s.log, onChange: v => { ch.setOpt('log', v); this.decorateChart(ch); } });
    }, { align: 'right' });
  }
  openPanelsMenu(anchor) {
    const ch = this.active;
    openPopover(anchor, (el, close) => {
      el.classList.add('panels');
      const grid = document.createElement('div'); grid.className = 'menu-grid'; el.append(grid);
      const col1 = document.createElement('div'), col2 = document.createElement('div'); grid.append(col1, col2);
      const g = n => `<span class="mi-glyph">${icon(n, 16, 1.6)}</span>`;
      const book = this.dock.get('book');
      sec(col1, 'Order flow');
      item(col1, { label: 'Orderbook', ic: g('book-open'), sel: !!book && book.mode === 'book', onClick: () => { this.openPanel('book', 'book'); close(); } });
      item(col1, { label: 'DOM ladder', ic: g('rows-3'), sel: !!book && book.mode === 'dom', onClick: () => { this.openPanel('book', 'dom'); close(); } });
      item(col1, { label: 'F&O Watchlist', ic: g('list'), sel: this.state.panels.includes('watchlist'), onClick: () => { this.togglePanel('watchlist'); close(); } });
      item(col1, { label: 'Tape', ic: g('scroll-text'), sel: this.state.panels.includes('tape'), onClick: () => { this.togglePanel('tape'); close(); } });
      item(col1, { label: 'Big trades', ic: g('zap'), sel: this.state.panels.includes('big'), onClick: () => { this.togglePanel('big'); close(); } });
      sec(col2, 'Tools');
      item(col2, { label: 'Heatmap', ic: g('flame'), sel: ch.studyVis('heatmap'), kbd: ['⌥', '⇧', 'H'], onClick: () => { ch.setStudy('heatmap', !ch.studyVis('heatmap')); this.renderTicker(); close(); } });
      item(col2, { label: 'Volume Footprint', ic: g('layers'), sel: ch.studyVis('footprint'), kbd: ['⌥', '⇧', 'F'], onClick: () => { ch.setStudy('footprint', !ch.studyVis('footprint')); this.renderTicker(); close(); } });
      sec(col2, 'Yours');
      item(col2, { label: 'Alerts', ic: g('bell'), sel: this.state.panels.includes('alerts'), kbd: ['⌥', 'A'], onClick: () => { this.togglePanel('alerts'); close(); } });
      item(col2, { label: 'Trading holidays', ic: g('clock'), sel: this.state.panels.includes('holidays'), onClick: () => { this.togglePanel('holidays'); close(); } });
      sep(el);
      item(el, { label: 'Hide panels', ic: g('panels-top-left'), disabled: !this.state.panels.length, onClick: () => { this.state.panels = []; this.save(); this.dock.sync([], ch.s.root); this.renderTicker(); this.resizeAll(); close(); } });
    }, { align: 'right' });
  }
  openPanel(id, mode) {
    if (!this.state.panels.includes(id)) this.togglePanel(id, true);
    const p = this.dock.get(id); if (p && mode && p.setMode) p.setMode(mode);
  }
  togglePanel(id, force) {
    const on = force != null ? force : !this.state.panels.includes(id);
    this.state.panels = on ? [...new Set([...this.state.panels, id])] : this.state.panels.filter(x => x !== id);
    this.save();
    this.dock.sync(this.state.panels, this.active.s.root);
    this.renderTicker();
    this.resizeAll();
  }
  resizeAll() { requestAnimationFrame(() => { for (const c of this.charts) c.resize(); }); }
  openTzMenu(anchor) {
    openPopover(anchor, (el, close) => {
      el.style.width = '250px';
      sec(el, 'Time zone');
      for (const [id, name] of TZS) {
        const tz = id === 'local' ? LOCAL_TZ : id;
        item(el, { html: `${name} <span style="color:var(--text-faint)">${id === 'UTC' ? 'UTC' : tzLabel(tz)}</span>`, sel: this.state.tz === id, check: this.state.tz === id, onClick: () => { this.state.tz = id; this.save(); this.tick1s(); for (const c of this.charts) c.invalidate(); close(); } });
      }
    }, { align: 'right' });
  }
  setTheme(theme) {
    this.state.theme = applyTheme(theme);
    this.save();
    for (const panel of this.dock?.panels?.values?.() || []) panel.render?.();
    for (const chart of this.charts) { chart.invalidate(); chart.legend.render(); }
  }
  setColorPreset(value) {
    this.state.colorPreset=applyColorPreset(value);
    this.save();
    for(const chart of this.charts){chart.invalidate();chart.legend.render();}
  }
  openAppMenu(anchor) {
    const g = n => `<span class="mi-glyph">${icon(n, 15, 1.6)}</span>`;
    openPopover(anchor, (el, close) => {
      el.style.width = '240px';
      sec(el, 'Theme');
      for (const name of ['dark', 'light']) item(el, { label: name === 'light' ? 'Light theme' : 'Dark theme', check: this.state.theme === name, onClick: () => {this.setTheme(name); close();} });
      sep(el);
      sec(el, 'Colors · all charts');
      for(const [value,label] of [['gocharting','GoCharting colors'],['previous','Previous colors']])item(el,{label,check:this.state.colorPreset===value,onClick:()=>{this.setColorPreset(value);close();}});
      el.insertAdjacentHTML('beforeend','<div style="padding:6px 10px 10px;font-size:11px;line-height:1.5;color:var(--text-muted)">Full blocks + Bar Statistics across all workspaces. Theme and Profile colors stay separate. Previous restores the original table shading; saved study colors return with GoCharting colors. Explicit volume colors are retained.</div>');
      sep(el);
      sec(el, 'Gravity');
      item(el, { label: 'Server status', ic: g('activity'), onClick: () => { close(); this.openStatusDialog(); } });
      item(el, { label: 'Keyboard shortcuts', ic: g('list'), onClick: () => { close(); this.openAbout(); } });
      item(el, { label: 'Time zone', ic: g('clock'), onClick: () => { close(); this.openTzMenu($('#statusbar [data-k=tz]')); } });
      sep(el);
      item(el, { label: 'Reset layout and settings', ic: g('rotate-ccw'), onClick: () => { close(); try { localStorage.removeItem('gravity.state'); } catch { /* */ } location.reload(); } });
    }, { align: 'right' });
  }

  // ---------------------------------------------------------------- dialogs (§12.1, §12.2)
  openSymbolDialog(initial = '') {
    openDialog((d, close) => {
      d.style.width = 'min(640px, calc(100vw - 32px))';
      const cur = this.active.s.root;
      d.innerHTML = `<div class="seg" role="tablist"><button class="active" role="tab">All</button><button role="tab">Indices & futures</button><button role="tab">Cash stocks</button></div>
        <label class="search-card">${icon('search', 20, 1.8)}<span style="font-size:11px;color:var(--text-warm-sub);border:1px solid rgba(255,255,255,.22);border-radius:999px;padding:2px 9px;font-weight:600;white-space:nowrap">${escapeHTML(cur.replace('EQ:', '').replace('NIFTY_SPOT','Nifty Index'))}</span><input type="text" placeholder="Search symbol or company" value="${escapeHTML(initial)}" aria-label="Search symbols"></label>
        <div class="list-card" role="listbox"><div class="rows"></div><div class="foot-hints"><span><span class="kbdh">↑↓</span> Navigate</span><span><span class="kbdh">↵</span> Open</span><span><span class="kbdh">ESC</span> Close</span></div></div>`;
      const inp = d.querySelector('input'), body = d.querySelector('.rows');
      let kb = 0, rows = [], market = 'All';
      const pick = root => { close(); if (isStockId(root)) return this.openStock(root); this.active.setSymbol(root); this.renderTicker(); this.dock.sync(this.state.panels, root); this.renderTabs(); };
      const render = () => {
        const q = inp.value.trim().toUpperCase();
        const metas = [...hub.symbols.values()];
        if (!metas.length) metas.push({ root: 'NQ', symbol: 'NQ', name: 'E-mini Nasdaq-100', exchange: 'CME', decimals: 2 }, { root: 'GC', symbol: 'GC', name: 'Gold', exchange: 'COMEX', decimals: 1 });
        rows = metas.filter(m => m.kind !== 'FUT' && !m.root.startsWith('FUT:') && (market === 'All' || (market === 'Cash stocks' ? m.kind === 'EQ' : m.kind !== 'EQ')) && (!q || m.root.includes(q) || (m.symbol || '').includes(q) || (m.name || '').toUpperCase().includes(q))).slice(0, 30);
        kb = Math.min(kb, Math.max(0, rows.length - 1));
        body.innerHTML = rows.map((m, i) => {
          const st = hub.states.get(m.root);
          const last = st && st.lastPrice != null ? st.lastPrice : m.lastPrice;
          const pct = last != null && m.prevClose ? (last - m.prevClose) / m.prevClose * 100 : null;
          return `<div class="sym-row${i === kb ? ' kb' : ''}" data-root="${m.root}" role="option" aria-selected="${i === kb}">
            <span class="sym-logo ${m.root.toLowerCase()}">${escapeHTML(m.root === 'NIFTY_SPOT' ? 'N50' : (m.underlying || m.root).slice(0,5))}</span>
            <div style="flex:1;min-width:0"><div class="t">${escapeHTML(m.kind === 'EQ' ? (m.underlying || m.root.slice(3)) : m.root === 'NIFTY_SPOT' ? 'Nifty Index' : m.root === 'NIFTY' ? 'Nifty Futures' : m.root)} <span style="color:var(--text-table);font-weight:500;font-size:13px">${escapeHTML(m.symbol || '')}</span></div><div class="s">${escapeHTML(m.name || '')} · ${m.kind === 'EQ' ? 'Cash stock · Dhan' : m.kind === 'INDEX' ? 'Index · Dhan' : m.provider === 'Dhan' ? 'Futures · Dhan' : 'Futures · Probe'} · ${escapeHTML(m.exchange || '')}</div></div>
            <canvas class="spark" data-root="${m.root}" width="184" height="80" style="width:92px;height:40px"></canvas>
            <div class="px"><div class="v">${last != null ? fmtPriceComma(last, m.decimals) : '—'}</div><div class="c ${pct >= 0 ? 'r-up' : 'r-down'}">${pct != null ? (pct >= 0 ? '▲ +' : '▼ ') + pct.toFixed(2) + '%' : ''}</div></div>
          </div>`;
        }).join('') || '<div class="empty">No matching symbol in the instrument directory.</div>';
        body.querySelectorAll('.sym-row').forEach(r => r.onclick = () => pick(r.dataset.root));
        body.querySelectorAll('canvas.spark').forEach(c => this.drawSpark(c, c.dataset.root));
      };
      d.querySelectorAll('.seg button').forEach(button => button.onclick = () => { market = button.textContent; kb = 0; d.querySelectorAll('.seg button').forEach(b => { b.classList.toggle('active', b === button); b.setAttribute('aria-selected', String(b === button)); }); render(); });
      inp.oninput = () => { kb = 0; render(); };
      inp.onkeydown = e => {
        if (e.key === 'ArrowDown') { kb = Math.min(rows.length - 1, kb + 1); render(); e.preventDefault(); }
        if (e.key === 'ArrowUp') { kb = Math.max(0, kb - 1); render(); e.preventDefault(); }
        if (e.key === 'Enter' && rows[kb]) pick(rows[kb].root);
      };
      render();
      setTimeout(() => { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); });
    }, { clear: true });
  }
  async drawSpark(c, root) {
    this._spark = this._spark || {};
    if (!this._spark[root]) this._spark[root] = API('bars', { symbol: root, tf: 900, limit: 96 }).then(r => r.bars.map(b => b.c)).catch(() => []);
    const v = await this._spark[root];
    if (!v.length || !c.isConnected) return;
    const x = c.getContext('2d'); const W = c.width, H = c.height;
    const lo = Math.min(...v), hi = Math.max(...v);
    x.strokeStyle = v[v.length - 1] >= v[0] ? T.up : T.down; x.lineWidth = 3; x.lineJoin = 'round';
    x.beginPath(); v.forEach((p, i) => { const xx = i / (v.length - 1) * (W - 4) + 2, yy = H - 4 - (p - lo) / (hi - lo || 1) * (H - 8); i ? x.lineTo(xx, yy) : x.moveTo(xx, yy); }); x.stroke();
  }
  async openIndicatorsDialog(opts = {}) {
    if (registrySource() === 'loading') await loadRegistry();
    const ch = this.active;
    let tab = 'All', detail = opts.detail || null;
    openDialog((d, close) => {
      const defs = Object.values(registry());
      const groups = ['Order Flow', ...[...new Set(defs.map(x => x.group || 'Other'))].filter(g => g !== 'Order Flow')];
      d.innerHTML = `<div class="seg" role="tablist"></div>
        <label class="search-card">${icon('search', 20, 1.8)}<input type="text" placeholder="Search indicators" aria-label="Search indicators"><span class="kbdh">⌘ K</span><span class="slots">${icon('layers', 14, 1.6)}<span class="cnt"></span></span></label>
        <div class="list-card"></div>`;
      const seg = d.querySelector('.seg'), inp = d.querySelector('input'), card = d.querySelector('.list-card'), cnt = d.querySelector('.cnt');
      const added = id => ch.inds.list.filter(i => i.id === id);
      const thumb = def => indicatorArtwork(def);
      const renderSeg = () => {
        seg.innerHTML = ['All', ...groups].map(g => `<button role="tab" aria-selected="${g === tab}" class="${g === tab ? 'active' : ''}" data-g="${escapeHTML(g)}">${escapeHTML(g)}</button>`).join('');
        seg.querySelectorAll('[data-g]').forEach(b => b.onclick = () => { tab = b.dataset.g; detail = null; render(); });
      };
      const full = () => ch.inds.counted() >= MAX_INDICATORS;
      const studyRowHTML = st => {
        const on = ch.studyOn(st.id);
        return `<div class="ind-row" data-sid="${st.id}" role="button" tabindex="0">
          <span class="ind-thumb">${thumb(st)}</span>
          <div class="grow"><div class="t">${escapeHTML(studyTitle(st, ch.s.root))}<span class="badge-of">BUILT-IN</span></div><div class="d desc">${escapeHTML(studyDescription(st, ch.s.root))}</div><div class="m">Order Flow · ${st.position === 'pane' ? 'Own pane' : 'On price'} · no slot</div></div>
          <div class="ind-add">${on ? `<button class="pill-btn outline" data-srm="${st.id}">Remove</button>` : `<button class="pill-btn" data-sadd="${st.id}">Add</button>`}<small>free</small></div></div>`;
      };
      const renderList = () => {
        const q = inp.value.trim().toLowerCase();
        const match = (title, id, group, desc) => !q || title.toLowerCase().includes(q) || id.includes(q) || (group || '').toLowerCase().includes(q) || (desc || '').toLowerCase().includes(q);
        const list = defs.filter(x => (tab === 'All' || (x.group || 'Other') === tab) && match(x.title, x.id, x.group, x.description));
        const studies = (tab === 'All' || tab === 'Order Flow') ? STUDIES.filter(st => match(st.title, st.id, 'order flow', st.desc)) : [];
        const byG = new Map(groups.map(g => [g, []]));
        for (const x of list) { const g = x.group || 'Other'; if (!byG.has(g)) byG.set(g, []); byG.get(g).push(x); }
        const total = list.length + studies.length;
        card.innerHTML = `<div class="lc-head"><div><div class="lc-title">${tab === 'All' ? 'Indicators' : escapeHTML(tab)}</div><div class="lc-sub">${total} available · order-flow studies are free; up to ${MAX_INDICATORS} others per chart</div></div></div>` +
          [...byG].filter(([g, xs]) => xs.length || (g === 'Order Flow' && studies.length)).map(([g, xs]) => `${tab === 'All' ? `<div class="menu-sec" style="padding:14px 8px 6px">${escapeHTML(g)}</div>` : ''}` +
            (g === 'Order Flow' ? studies.map(studyRowHTML).join('') : '') + xs.map(x => {
            const on = added(x.id).length, of = isOrderFlow(x);
            return `<div class="ind-row" data-id="${x.id}" role="button" tabindex="0">
              <span class="ind-thumb">${thumb(x)}</span>
              <div class="grow"><div class="t">${escapeHTML(x.title)}</div>${x.description ? `<div class="d desc">${escapeHTML(x.description)}</div>` : ''}<div class="m">${escapeHTML(x.group || '')} · ${x.position === 'pane' ? 'Own pane' : 'On price'}${(x.needs || []).includes('trades') ? ' · uses the tape' : ''}${of ? ' · no slot' : ''}</div></div>
              <div class="ind-add">${on ? `<button class="pill-btn outline" data-rm="${x.id}">Remove</button>` : `<button class="pill-btn" data-add="${x.id}" ${!of && full() ? 'disabled' : ''}>Add</button>`}<small>${of ? 'free' : '1 slot'}</small></div></div>`;
          }).join('')).join('') || '<div class="empty">No indicators match.</div>';
        card.querySelectorAll('[data-add]').forEach(b => b.onclick = e => { e.stopPropagation(); if (!ch.inds.add(b.dataset.add)) return toast(`Up to ${MAX_INDICATORS} indicators per chart (order-flow studies are free).`); this.renderTicker(); render(); });
        card.querySelectorAll('[data-rm]').forEach(b => b.onclick = e => { e.stopPropagation(); const x = added(b.dataset.rm).pop(); if (x) ch.inds.remove(x.uid); this.renderTicker(); render(); });
        card.querySelectorAll('[data-sadd]').forEach(b => b.onclick = e => { e.stopPropagation(); ch.setStudy(b.dataset.sadd, true); this.renderTicker(); render(); });
        card.querySelectorAll('[data-srm]').forEach(b => b.onclick = e => { e.stopPropagation(); ch.setStudy(b.dataset.srm, false); this.renderTicker(); render(); });
        card.querySelectorAll('.ind-row').forEach(r => { r.onclick = e => { if (e.target.closest('button')) return; detail = r.dataset.sid ? { study: r.dataset.sid } : { id: r.dataset.id }; render(); }; r.onkeydown = e => { if (e.key === 'Enter') r.click(); }; });
      };
      const renderStudyDetail = id => {
        const st = STUDY[id], on = ch.studyOn(id);
        const vals = ch.studyIn(id);
        if (id === 'bubbles') vals.min = ch.studyIn('bubbles').min;
        card.innerHTML = `<button class="back-pill">${icon('chevron-left', 16, 2)} Back</button>
          ${indicatorArtwork(st, { detail: true })}
          <div class="detail-title">${escapeHTML(studyTitle(st, ch.s.root))}</div>
          <div class="detail-meta">Order Flow · built in · ${st.position === 'pane' ? 'Own pane' : 'On price'} · ${on ? 'on this chart' : 'not on this chart'}</div>
          <div class="detail-desc">${escapeHTML(studyDescription(st, ch.s.root))}</div>
          <div class="form">${inputsForm({ id, inputs: st.inputs }, vals)}</div>
          <div class="dlg-foot"><button class="btn" data-a="def">Defaults</button><span style="flex:1"></span>${on ? '<button class="btn" data-a="rm">Remove</button><button class="btn primary" data-a="apply">Apply</button>' : '<button class="btn primary" data-a="add">+ Add to chart</button>'}</div>`;
        card.querySelector('.back-pill').onclick = () => { if (opts.detail) return close(); detail = null; render(); };
        card.querySelector('[data-a=def]').onclick = () => { const dv = studyDefaults(id, ch.s.root); if (id === 'bubbles') dv.min = ch.s.root === 'GC' ? 30 : 50; card.querySelector('.form').innerHTML = inputsForm({ id, inputs: st.inputs }, dv); };
        const read = () => readForm(card, { inputs: st.inputs });
        const a1 = card.querySelector('[data-a=apply]'), a2 = card.querySelector('[data-a=add]'), a3 = card.querySelector('[data-a=rm]');
        if (a1) a1.onclick = () => { ch.setStudy(id, null, read()); close(); };
        if (a2) a2.onclick = () => { ch.setStudy(id, null, read()); ch.setStudy(id, true); this.renderTicker(); close(); };
        if (a3) a3.onclick = () => { ch.setStudy(id, false); this.renderTicker(); close(); };
      };
      const renderDetail = det => {
        const def = registry()[det.id];
        const ind = det.uid ? ch.inds.list.find(x => x.uid === det.uid) : null;
        const vals = { ...defaultInputsFor(det.id), ...(ind ? ind.inputs : {}) };
        card.innerHTML = `<button class="back-pill">${icon('chevron-left', 16, 2)} Back</button>
          ${indicatorArtwork(def, { detail: true })}
          <div class="detail-title">${escapeHTML(def.title)}</div>
          <div class="detail-meta">${escapeHTML(def.group || '')} · ${def.position === 'pane' ? 'Own pane' : 'On price'}</div>
          ${def.description ? `<div class="detail-desc">${escapeHTML(def.description)}</div>` : ''}
          <div class="form">${inputsForm(def, vals)}</div>
          <div class="dlg-foot"><button class="btn" data-a="def">Defaults</button><span style="flex:1"></span>${ind ? '<button class="btn primary" data-a="apply">Apply</button>' : `<button class="btn primary" data-a="add" ${!isOrderFlow(def) && ch.inds.counted() >= MAX_INDICATORS ? 'disabled' : ''}>+ Add to chart</button>`}</div>`;
        card.querySelector('.back-pill').onclick = () => { if (opts.detail) return close(); detail = null; render(); };
        card.querySelector('[data-a=def]').onclick = () => { card.querySelector('.form').innerHTML = inputsForm(def, defaultInputsFor(det.id)); };
        const btnA = card.querySelector('[data-a=apply]'), btnAdd = card.querySelector('[data-a=add]');
        if (btnA) btnA.onclick = () => { ch.inds.setInputs(ind.uid, readForm(card, def)); close(); };
        if (btnAdd) btnAdd.onclick = () => { ch.inds.add(det.id, readForm(card, def)); this.renderTicker(); close(); };
      };
      const render = () => {
        renderSeg();
        cnt.innerHTML = `<b>${ch.inds.counted()}</b> / ${MAX_INDICATORS}`;
        if (detail && detail.study) renderStudyDetail(detail.study); else if (detail) renderDetail(detail); else renderList();
      };
      inp.oninput = () => { detail = null; render(); };
      render();
      if (registrySource() === 'missing') toast('The indicator library failed to load. See the console.', 4000);
    });
  }
  openStudySettings(ch, id) {
    this.setActive(ch);
    this.openIndicatorsDialog({ detail: { study: id } });
  }
  openIndicatorSettings(ch, ind) {
    if (!ind) return;
    this.setActive(ch);
    this.openIndicatorsDialog({ detail: { id: ind.id, uid: ind.uid } });
  }
  async openStatusDialog() {
    let data = hub.status;
    try { const r = await fetch('/api/status', { cache: 'no-store' }); data = await r.json(); } catch { /* keep last */ }
    openDialog((d, close) => {
      d.classList.add('card');
      d.innerHTML = `<div class="dlg-head">Server status<span class="sp"></span><button aria-label="Close">${icon('x', 16, 1.8)}</button></div><pre class="status"></pre>`;
      d.querySelector('pre').textContent = JSON.stringify(data, null, 2);
      d.querySelector('.dlg-head button').onclick = close;
    });
  }
  openAbout() {
    openDialog((d, close) => {
      d.classList.add('card'); d.style.width = 'min(560px, calc(100vw - 32px))';
      const rows = [['Symbol search', '/ or type a letter'], ['Indicators', '⌘ K'], ['Zoom', 'Wheel, ↑ ↓, or drag the time axis'], ['Pan', 'Drag, ← →, Shift+wheel'], ['Price scale', 'Drag the price axis · double-click resets'], ['Trend line · Ray · Horizontal line', '⌥T · ⌥R · ⌥H'], ['Rectangle · Text', '⌥⇧R · ⌥X'], ['Measure', 'Hold Shift and drag'], ['Undo · Redo drawings', '⌘Z · ⌘⇧Z'], ['Delete drawing', 'Select, then Delete'], ['Price alert', 'Right-click a price, or ⌥A'], ['Heatmap · Footprint', '⌥⇧H · ⌥⇧F'], ['Cancel', 'Esc']];
      d.innerHTML = `<div class="dlg-head">Keyboard shortcuts<span class="sp"></span><button aria-label="Close">${icon('x', 16, 1.8)}</button></div>
        <div class="form" style="grid-template-columns:1fr auto;padding:4px 20px 12px">${rows.map(([a, b]) => `<label>${a}</label><span class="kbdh">${b}</span>`).join('')}</div>
        <div style="padding:0 20px 18px;color:var(--text-faint);font-size:11.5px">Gravity Chart · live CME order flow from the Rithmic MBO recorder. Icons: Lucide (ISC). Fonts: Inter, Barlow Semi Condensed (OFL).</div>`;
      d.querySelector('.dlg-head button').onclick = close;
    });
  }

  // ---------------------------------------------------------------- misc
  // Only symbols on an open chart: a price alert can keep another symbol's feed open.
  onBigTrade(root, row) {
    if (this.charts.some(c => c.s.root === root) && row[2] >= this.chartBigMin(root)) this.alerts.bigTrade(root, row);
  }
  alertsChanged() {
    // state.bigAlerts is only a copy for older builds; gravity.alerts holds the setting
    const big = this.alerts.book.data.big;
    if (this.state.bigAlerts !== big) { this.state.bigAlerts = big; this.save(); }
    $('#tickerbar [data-k=alerts]')?.classList.toggle('on', this.alerts.inUse);
    this.renderSoundState();
  }
  renderSoundState() { $('#statusbar [data-k=sound]')?.classList.toggle('hidden', !(this.alerts.inUse && this.alerts.sound.state === 'blocked')); }
  screenshot() {
    const host = $('#charts');
    const r = host.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const out = document.createElement('canvas'); out.width = r.width * dpr; out.height = r.height * dpr;
    const x = out.getContext('2d');
    x.fillStyle = '#121214'; x.fillRect(0, 0, out.width, out.height);
    for (const c of this.charts) {
      if (!c.el.offsetParent) continue;
      const cr = c.el.getBoundingClientRect();
      x.drawImage(c.main, (cr.left - r.left) * dpr, (cr.top - r.top) * dpr);
      x.save(); x.scale(dpr, dpr);
      x.font = '600 13px Inter, sans-serif'; x.fillStyle = '#e8e6e3';
      const b = c.bars[c.bars.length - 1];
      x.fillText(`${c.s.root}1! · ${tfLabel(c.s.tf)} · ${b ? fmtPrice(b.c, c.decimals) : ''} · Gravity`, cr.left - r.left + 20, cr.top - r.top + 30);
      x.restore();
    }
    out.toBlob(blob => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = `gravity-${this.active.s.root}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.png`;
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });
    toast('Screenshot saved', 1500);
  }
  bindKeys() {
    document.addEventListener('keydown', e => {
      if (e.target.closest('input, select, textarea')) return;
      if (document.querySelector('.backdrop')) return;
      const ch = this.active; if (!ch) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape') { closePopover(); ch.drawings.cancel(); ch.drawings.select(null); this.setTool('cursor'); return; }
      if (e.key === 'Enter' && ch.drawings.creating) { e.preventDefault(); ch.drawings.finishCreate(); return; }
      if (mod && e.code === 'KeyK') { e.preventDefault(); this.openIndicatorsDialog(); return; }
      if (mod && e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? this.redoDrawing() : this.undoDrawing(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && ch.drawings.sel) { ch.drawings.deleteSelected(); e.preventDefault(); return; }
      if (e.altKey && !mod) {
        if (e.shiftKey && e.code === 'KeyH') { ch.setStudy('heatmap', !ch.studyVis('heatmap')); this.renderTicker(); e.preventDefault(); return; }
        if (e.shiftKey && e.code === 'KeyF') { ch.setStudy('footprint', !ch.studyVis('footprint')); this.renderTicker(); e.preventDefault(); return; }
        if (e.shiftKey && e.code === 'KeyR') { this.setTool('rect'); e.preventDefault(); return; }
        if (!e.shiftKey && e.code === 'KeyA') { this.alerts.openForm(ch); e.preventDefault(); return; }
        const map = { KeyT: 'trend', KeyH: 'hline', KeyR: 'ray', KeyX: 'text' };
        if (map[e.code]) { this.setTool(map[e.code]); e.preventDefault(); return; }
      }
      if (mod || e.altKey) return;
      if (document.querySelector('.backdrop')) return;
      if (e.key === 'ArrowLeft') { ch.pan(ch.spacing); e.preventDefault(); }
      else if (e.key === 'ArrowRight') { ch.pan(-ch.spacing); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { ch.zoomAt(ch.lastInView() ? ch.plotW : ch.plotW / 2, 1.1); e.preventDefault(); }
      else if (e.key === 'ArrowDown') { ch.zoomAt(ch.lastInView() ? ch.plotW : ch.plotW / 2, 1 / 1.1); e.preventDefault(); }
      else if (e.key === '/' || /^[a-zA-Z0-9]$/.test(e.key)) { e.preventDefault(); this.openSymbolDialog(e.key === '/' ? '' : e.key.toUpperCase()); }
    });
    // hold Shift and drag = measure
    document.addEventListener('keydown', e => { if (e.key === 'Shift' && this.tool === 'cursor' && !document.querySelector('.backdrop') && !e.target.closest('input,select,textarea')) { this._shiftMeasure = true; this.setTool('measure'); } });
    document.addEventListener('keyup', e => { if (e.key === 'Shift' && this._shiftMeasure) { this._shiftMeasure = false; if (this.tool === 'measure') this.setTool('cursor'); } });
    window.addEventListener('resize', () => closePopover());
  }
}

// ---------------------------------------------------------------- indicator inputs form
function inputsForm(def, val) {
  let lastGroup = null;
  return (def.inputs || []).map(i => {
    let head = '';
    if (i.group && i.group !== lastGroup) { head = `<div class="fgroup">${escapeHTML(String(i.group).replace(/^\d+\.\s*/, ''))}</div>`; lastGroup = i.group; }
    const v = val[i.name], id = 'in-' + def.id + '-' + i.name, lab = escapeHTML(i.label || i.name);
    if (i.type === 'boolean') return head + `<label for="${id}">${lab}</label><span><input id="${id}" type="checkbox" data-n="${i.name}" ${v ? 'checked' : ''}></span>`;
    if (i.type === 'select' || i.type === 'source') return head + `<label for="${id}">${lab}</label><select id="${id}" data-n="${i.name}">${(i.options || []).map(o => `<option ${o === v ? 'selected' : ''}>${escapeHTML(o)}</option>`).join('')}</select>`;
    if (i.type === 'color') return head + `<label for="${id}">${lab}</label><span><input id="${id}" type="color" data-n="${i.name}" value="${toHex(v)}"></span>`;
    if (i.type === 'color[]') return head + `<label>${lab}</label><span class="colors">${(v || []).map((c, k) => `<input type="color" data-n="${i.name}" data-k="${k}" value="${toHex(c)}" aria-label="${lab} ${k + 1}">`).join('')}</span>`;
    return head + `<label for="${id}">${lab}</label><input id="${id}" type="number" data-n="${i.name}" value="${v}" ${i.min != null ? `min="${i.min}"` : ''} ${i.max != null ? `max="${i.max}"` : ''} step="${i.step || 'any'}">`;
  }).join('') || '<span style="color:var(--text-muted)">This indicator has no settings.</span>';
}
function readForm(root, def) {
  const out = {};
  for (const i of def.inputs || []) {
    if (i.type === 'color[]') { out[i.name] = [...root.querySelectorAll(`[data-n="${i.name}"]`)].map(x => x.value); continue; }
    const e = root.querySelector(`[data-n="${i.name}"]`); if (!e) continue;
    out[i.name] = i.type === 'boolean' ? e.checked : i.type === 'number' ? +e.value : e.value;
  }
  return out;
}
function toHex(c) {
  if (!c) return '#d97757';
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (/^#[0-9a-f]{8}$/i.test(c)) return c.slice(0, 7);
  if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + c.slice(1).split('').map(x => x + x).join('');
  const m = String(c).match(/\d+(\.\d+)?/g);
  if (m && m.length >= 3) return '#' + m.slice(0, 3).map(x => (+x).toString(16).padStart(2, '0')).join('');
  return '#d97757';
}

const app = new App();
app.start().catch(e => { console.error(e); document.body.insertAdjacentHTML('beforeend', `<div style="position:fixed;left:50%;top:40%;transform:translateX(-50%);color:#e6e7ec;font:13px Inter,sans-serif">Gravity failed to start: ${escapeHTML(e.message)}</div>`); });
