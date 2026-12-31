// Market views entry point: Heatmap, Overview, Screener and Symbol Page.
// Plain browser ES module; uses theme tokens (T / CSS variables) and store() in web/src/util.js.
import { escapeHTML, store } from '../../util.js';
import { icon } from '../../icons.js';
import { buildMarketUniverse, defaultScreenerState } from './model.js';
import { evaluatePeriodSupport } from './periods.js';
import { HeatmapView } from './heatmap-view.js';
import { OverviewView } from './overview-view.js';
import { ScreenerView } from './screener-view.js';
import { SymbolView } from './symbol-view.js';

const PREF_KEY = 'marketView';
const TABS = [
  { id: 'heatmap', label: 'Heatmap', ic: 'layout-grid' },
  { id: 'overview', label: 'Overview', ic: 'trending-up' },
  { id: 'screener', label: 'Screener', ic: 'sliders-horizontal' },
];

export function normalizePreferences(saved = {}) {
  const s = {
    tab: 'heatmap',
    periodId: 'session',
    scope: 'ALL',
    measure: 'volume',
    grouped: false,
    scaleCap: 3,
    activityBy: 'volume',
    screener: defaultScreenerState(saved?.screener),
    ...(saved && typeof saved === 'object' ? saved : {}),
  };
  if (!['heatmap', 'overview', 'screener', 'symbol'].includes(s.tab)) s.tab = 'heatmap';
  if (!['ALL', 'EQ', 'FUT', 'INDEX'].includes(s.scope)) s.scope = 'ALL';
  if (!['volume', 'estValue', 'absChange', 'absDelta', 'equal'].includes(s.measure)) s.measure = 'volume';
  s.grouped = Boolean(s.grouped);
  s.scaleCap = [2, 3, 5].includes(+s.scaleCap) ? +s.scaleCap : 3;
  s.activityBy = s.activityBy === 'estValue' ? 'estValue' : 'volume';
  s.screener = defaultScreenerState(s.screener);
  return s;
}

/**
 * Pure HTML builder for the top navigation bar + period selector (unit-testable).
 */
export function renderMarketHeaderHTML({
  tab = 'heatmap',
  selectedItem = null,
  periodId = 'session',
  periodStatuses = [],
  totalCount = 0,
}) {
  const navTabs = TABS.map(t => `<button type="button" class="mkt-tab${tab === t.id ? ' active' : ''}" role="tab" aria-selected="${tab === t.id}" data-mkt-tab="${t.id}">${icon(t.ic, 14, 1.7)}<span>${escapeHTML(t.label)}</span></button>`).join('');
  const symTab = selectedItem
    ? `<button type="button" class="mkt-tab mkt-tab-sym${tab === 'symbol' ? ' active' : ''}" role="tab" aria-selected="${tab === 'symbol'}" data-mkt-tab="symbol">${icon('activity', 13, 1.7)}<span>${escapeHTML(selectedItem.displaySymbol)}</span></button>`
    : '';

  const periodBtns = periodStatuses.map(p => {
    const on = p.id === periodId && p.supported;
    const disabled = !p.supported;
    const tip = disabled ? (p.reason || `${p.longLabel} unavailable`) : `${p.longLabel} (${p.covered}/${p.total} symbols)`;
    return `<button type="button" class="mkt-pbtn${on ? ' on' : ''}" data-mkt-period="${escapeHTML(p.id)}" aria-pressed="${on}"${disabled ? ' disabled aria-disabled="true"' : ''} title="${escapeHTML(tip)}">${escapeHTML(p.label)}</button>`;
  }).join('');

  const disabledPeriods = periodStatuses.filter(p => !p.supported);
  const disabledSummary = disabledPeriods.length
    ? `<div class="mkt-period-note" role="note">Disabled periods (${disabledPeriods.map(p => escapeHTML(p.label)).join(', ')}): ${escapeHTML(disabledPeriods[0].reason)}</div>`
    : '';

  return `<header class="mkt-header">
    <div class="mkt-nav-row">
      <div class="mkt-tabs" role="tablist" aria-label="Market pages">${navTabs}${symTab}</div>
      <span class="mkt-spacer"></span>
      <div class="mkt-periods" role="group" aria-label="Return period">
        <span class="mkt-lbl">Period</span>
        ${periodBtns}
      </div>
      <span class="mkt-universe-badge num" title="Symbols currently loaded from feed">${totalCount} symbols</span>
    </div>
    ${disabledSummary}
  </header>`;
}

export class MarketView {
  constructor(container, options = {}) {
    this.container = container;
    this.options = options;
    this.storageKey = options.storageKey || PREF_KEY;
    this.prefs = normalizePreferences({
      ...store.get(this.storageKey, {}),
      ...(options.initialPreferences || {}),
    });

    this.rawSymbols = options.symbols || [];
    this.rawWatchlist = options.watchlist || [];
    this.pins = Array.isArray(options.pins) ? [...options.pins] : [];
    this.barsById = options.barsById instanceof Map ? new Map(options.barsById) : new Map(Object.entries(options.barsById || {}));
    this.sectorMap = options.sectorMap || null;
    this.status = options.status || null;
    this.holidays = options.holidays || null;
    this.nowFn = options.now || Date.now;
    this.loadBars = typeof options.loadBars === 'function' ? options.loadBars : null;

    this.selectedSymbolId = options.selectedSymbolId || null;
    this.returnTab = this.prefs.tab === 'symbol' ? 'heatmap' : this.prefs.tab;
    if (this.prefs.tab === 'symbol' && !this.selectedSymbolId) this.prefs.tab = 'heatmap';

    this.items = [];
    this.periodStatuses = [];
    this._raf = 0;
    this._dirty = true;
    this._headerHtml = '';
    this._unsubs = [];

    this.el = document.createElement('section');
    this.el.className = 'mkt-root';
    this.el.setAttribute('aria-label', 'Market heatmap, overview, screener and symbol details');
    this.el.innerHTML = `<div class="mkt-head-slot"></div><div class="mkt-stage-slot"></div>`;
    this.container.append(this.el);

    this.headSlot = this.el.querySelector('.mkt-head-slot');
    this.stageSlot = this.el.querySelector('.mkt-stage-slot');

    this.views = {
      heatmap: new HeatmapView(this.stageSlot, {
        onChange: patch => this.updatePrefs(patch),
        onSelectSymbol: id => this.openSymbol(id),
        onOpenChart: (id, newWs) => this.options.onOpenChart?.(id, newWs),
      }),
      overview: new OverviewView(this.stageSlot, {
        onChange: patch => this.updatePrefs(patch),
        onSelectSymbol: id => this.openSymbol(id),
        onOpenChart: (id, newWs) => this.options.onOpenChart?.(id, newWs),
      }),
      screener: new ScreenerView(this.stageSlot, {
        onScreenerChange: patch => this.updateScreener(patch),
        onSelectSymbol: id => this.openSymbol(id),
        onOpenChart: (id, newWs) => this.options.onOpenChart?.(id, newWs),
        onTogglePin: id => this.togglePin(id),
        onRequestBars: id => this.requestBars(id),
      }),
      symbol: new SymbolView(this.stageSlot, {
        onBack: () => this.setTab(this.returnTab || 'heatmap'),
        onTogglePin: id => this.togglePin(id),
        onOpenChart: (id, newWs) => this.options.onOpenChart?.(id, newWs),
        onRequestBars: id => this.requestBars(id),
      }),
    };

    this.headSlot.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn || btn.disabled) return;
      if (btn.dataset.mktTab) this.setTab(btn.dataset.mktTab);
      else if (btn.dataset.mktPeriod) this.updatePrefs({ periodId: btn.dataset.mktPeriod });
    });

    this.rebuildUniverse();
    this.renderNow();
  }

  savePrefs() {
    store.set(this.storageKey, this.prefs);
  }

  updatePrefs(patch) {
    Object.assign(this.prefs, patch);
    this.prefs = normalizePreferences(this.prefs);
    this.savePrefs();
    this.scheduleRender();
  }

  updateScreener(patch) {
    this.prefs.screener = defaultScreenerState({ ...this.prefs.screener, ...patch });
    this.savePrefs();
    this.scheduleRender();
  }

  setTab(tab) {
    if (!['heatmap', 'overview', 'screener', 'symbol'].includes(tab)) return;
    if (tab !== 'symbol') this.returnTab = tab;
    this.prefs.tab = tab;
    this.savePrefs();
    this.renderNow();
  }

  openSymbol(id) {
    if (!id) return;
    if (this.prefs.tab !== 'symbol') this.returnTab = this.prefs.tab;
    this.selectedSymbolId = id;
    this.prefs.tab = 'symbol';
    this.savePrefs();
    this.options.onSelectSymbol?.(id);
    this.renderNow();
    if (this.loadBars && !this.barsById.has(id)) void this.requestBars(id);
  }

  togglePin(id) {
    const set = new Set(this.pins);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    this.pins = [...set];
    this.options.onPinsChange?.(this.pins);
    this.rebuildUniverse();
    this.scheduleRender();
  }

  async requestBars(id) {
    if (!this.loadBars || !id) return;
    try {
      const bars = await this.loadBars(id);
      if (Array.isArray(bars) && bars.length) {
        this.barsById.set(id, bars);
        this.periodStatuses = evaluatePeriodSupport(this.items, this.barsById);
        this.scheduleRender();
      }
    } catch { /* unavailable bars remain honestly unloaded */ }
  }

  setData({ symbols, watchlist, pins, barsById, sectorMap, status, holidays } = {}) {
    if (symbols !== undefined) this.rawSymbols = symbols;
    if (watchlist !== undefined) this.rawWatchlist = watchlist;
    if (pins !== undefined) this.pins = Array.isArray(pins) ? [...pins] : [];
    if (barsById !== undefined) {
      this.barsById = barsById instanceof Map ? new Map(barsById) : new Map(Object.entries(barsById || {}));
    }
    if (sectorMap !== undefined) this.sectorMap = sectorMap;
    if (status !== undefined) this.status = status;
    if (holidays !== undefined) this.holidays = holidays;
    this.rebuildUniverse();
    this.scheduleRender();
  }

  updateWatchlist(rows) {
    if (!Array.isArray(rows) || !rows.length) return;
    const map = this.rawWatchlist instanceof Map
      ? this.rawWatchlist
      : new Map((Array.isArray(this.rawWatchlist) ? this.rawWatchlist : []).map(r => [r.id || r.root, r]));
    for (const r of rows) {
      const id = r?.id || r?.root;
      if (id) map.set(id, { ...map.get(id), ...r });
    }
    this.rawWatchlist = map;
    this.rebuildUniverse();
    this.scheduleRender();
  }

  updateBars(id, bars) {
    if (!id) return;
    if (Array.isArray(bars)) this.barsById.set(id, bars);
    else this.barsById.delete(id);
    this.periodStatuses = evaluatePeriodSupport(this.items, this.barsById);
    this.scheduleRender();
  }

  setTheme() {
    this._headerHtml = '';
    this.views.heatmap._headHtml = '';
    this.scheduleRender();
  }

  rebuildUniverse() {
    this.items = buildMarketUniverse({
      symbols: this.rawSymbols,
      watchlist: this.rawWatchlist,
      sectorMap: this.sectorMap,
      pins: this.pins,
    });
    this.periodStatuses = evaluatePeriodSupport(this.items, this.barsById);
    // Ensure active period is supported; fall back to first supported period (typically 'session').
    const cur = this.periodStatuses.find(p => p.id === this.prefs.periodId);
    if (!cur || !cur.supported) {
      const fallback = this.periodStatuses.find(p => p.supported);
      if (fallback) this.prefs.periodId = fallback.id;
    }
  }

  scheduleRender() {
    this._dirty = true;
    if (this._raf) return;
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn => setTimeout(fn, 0));
    this._raf = raf(() => {
      this._raf = 0;
      if (this._dirty) this.renderNow();
    });
  }

  renderNow() {
    this._dirty = false;
    const selectedItem = this.selectedSymbolId ? this.items.find(it => it.id === this.selectedSymbolId) || null : null;
    const tab = this.prefs.tab === 'symbol' && !selectedItem ? 'heatmap' : this.prefs.tab;

    const headHtml = renderMarketHeaderHTML({
      tab,
      selectedItem,
      periodId: this.prefs.periodId,
      periodStatuses: this.periodStatuses,
      totalCount: this.items.length,
    });
    if (headHtml !== this._headerHtml) {
      this._headerHtml = headHtml;
      this.headSlot.innerHTML = headHtml;
    }

    for (const [id, view] of Object.entries(this.views)) {
      view.el.classList.toggle('hidden', id !== tab);
    }

    const now = this.nowFn();
    if (tab === 'heatmap') {
      this.views.heatmap.resize();
      this.views.heatmap.render({
        items: this.items,
        periodId: this.prefs.periodId,
        barsById: this.barsById,
        sectorMap: this.sectorMap,
        scope: this.prefs.scope,
        measure: this.prefs.measure,
        grouped: this.prefs.grouped,
        scaleCap: this.prefs.scaleCap,
      });
    } else if (tab === 'overview') {
      this.views.overview.render({
        items: this.items,
        scope: this.prefs.scope,
        periodId: this.prefs.periodId,
        activityBy: this.prefs.activityBy,
        barsById: this.barsById,
        now,
        status: this.status,
        holidays: this.holidays,
      });
    } else if (tab === 'screener') {
      this.views.screener.render({
        items: this.items,
        screener: this.prefs.screener,
        periodId: this.prefs.periodId,
        periodStatuses: this.periodStatuses,
        barsById: this.barsById,
        sectorMap: this.sectorMap,
        scaleCap: this.prefs.scaleCap,
        hasBarLoader: Boolean(this.loadBars),
      });
    } else if (tab === 'symbol') {
      const backLabel = this.returnTab === 'overview' ? 'Back to overview'
        : this.returnTab === 'screener' ? 'Back to screener' : 'Back to heatmap';
      this.views.symbol.render({
        item: selectedItem,
        bars: selectedItem ? this.barsById.get(selectedItem.id) || null : null,
        now,
        status: this.status,
        holidays: this.holidays,
        hasBarLoader: Boolean(this.loadBars),
        backLabel,
      });
    }
  }

  /**
   * Convenience binding to the Gravity data hub (web/src/data/hub.js).
   * Keeps the market view synchronized with /api/symbols, WS watch frames, and status updates.
   */
  bindHub(hub) {
    if (!hub) return () => {};
    const sync = () => this.setData({
      symbols: hub.symbols,
      watchlist: hub.watchlist,
      pins: hub.pins,
      status: hub.status,
    });
    const offs = [
      hub.on('symbols', sync),
      hub.on('watch', sync),
      hub.on('status', sync),
    ];
    this._unsubs.push(...offs);
    sync();
    return () => { for (const off of offs) off?.(); };
  }

  destroy() {
    if (this._raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._raf);
    for (const off of this._unsubs) off?.();
    this._unsubs = [];
    for (const view of Object.values(this.views)) view.destroy();
    this.el.remove();
  }
}

/**
 * Small clear entry point for wiring into the app shell (main.js / panels.js).
 */
export function mountMarketView(container, options = {}) {
  return new MarketView(container, options);
}

/**
 * Dock-compatible adapter for mounting inside the existing Gravity right dock (`ui/panels.js`).
 */
export class MarketPanel {
  constructor(dock, options = {}) {
    this.dock = dock;
    this.app = dock.app;
    this.id = 'market';
    this.el = document.createElement('section');
    this.el.className = 'panel panel-market';
    this.el.setAttribute('aria-label', 'Market');
    this.el.innerHTML = `<div class="panel-head"><span class="panel-title">Market</span><span class="sp"></span><button data-act="close" aria-label="Close market panel">${icon('x', 14, 1.8)}</button></div><div class="panel-body mkt-panel-host"></div>`;
    this.el.querySelector('[data-act=close]').onclick = () => this.app.togglePanel('market', false);
    this.view = new MarketView(this.el.querySelector('.mkt-panel-host'), {
      ...options,
      onOpenChart: (id, newWs) => {
        if (/^(EQ|FUT):/.test(id) && this.app.openStock) this.app.openStock(id, newWs);
        else this.app.active?.setSymbol(id);
      },
      onPinsChange: pins => options.hub?.pin?.(pins),
    });
    if (options.hub) this.view.bindHub(options.hub);
  }
  setRoot(root) { this.root = root; }
  render() { this.view.scheduleRender(); }
  schedule() { this.view.scheduleRender(); }
  destroy() { this.view.destroy(); this.el.remove(); }
}

export * from './model.js';
export * from './periods.js';
export * from './treemap.js';
export * from './sessions.js';
