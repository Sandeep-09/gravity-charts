// Gravity Chart — Watchlist dock panel (multi-list, sections, flags, notes, columns, grouping, summary, quick bar, details, import/export).
import { hub, API } from '../data/hub.js';
import {
  COLUMN_BY_ID,
  FILTER_MODES,
  FLAG_COLORS,
  FLAG_LABELS,
  GROUP_LABELS,
  GROUP_MODES,
  addSymbolToList,
  applyWatchlistImport,
  assignSymbolSection,
  buildCatalog,
  buildWatchlistView,
  cashStockPins,
  cashWatchlistControls,
  clampColumnWidth,
  createList,
  createSection,
  deleteList,
  deleteSection,
  duplicateList,
  exportWatchlistCSV,
  exportWatchlistJSON,
  getListById,
  getSectionBucket,
  gridTemplateForColumns,
  isBuiltinList,
  isStockId,
  mergeServerPins,
  moveSection,
  moveSymbolInList,
  normalizeWatchlistState,
  quickAccessRows,
  removeSymbolFromList,
  renameList,
  renameSection,
  reorderColumns,
  resetFilters,
  resizeColumn,
  safeDownloadName,
  setFilterMode,
  setFlag,
  setNote,
  setSortColumn,
  toggleGroupCollapsed,
  togglePin,
  visibleColumns,
  visibleVirtualRange,
  watchlistEmptyMessage,
} from '../data/watchlist.js';
import { ASSET_TYPE_LABELS } from '../data/watchlist/query.js';
import { resolveFeedStatus } from '../data/feed-status.js';
import { icon } from '../icons.js';
import { escapeHTML, fmtVol, store } from '../util.js';
import { openPopover, toast } from './popover.js';
import { openColumnsPopover } from './watchlist/columns-popover.js';
import { SymbolDetailsPane } from './watchlist/details-pane.js';
import {
  formatSummaryVolume,
  renderGroupHeaderHTML,
  renderRowCellHTML,
  renderSummaryCellsHTML,
} from './watchlist/render-helpers.js';
import {
  downloadTextFile,
  openAddSymbolsDialog,
  openFlagPopover,
  openImportDialog,
  openListMenu,
  openNewListDialog,
  openPromptDialog,
  openSymbolListsPopover,
} from './watchlist/dialogs.js';

export { formatSummaryVolume, renderGroupHeaderHTML, renderRowCellHTML, renderSummaryCellsHTML };

const ROW_HEIGHT = 40;
const GROUP_HEIGHT = 28;

const quoteAge = (row, hubRef, monoNow, wallNow = Date.now()) => {
  const receipt = hubRef.watchReceivedAt?.get(row.id);
  if (Number.isFinite(row.lastQuoteAgeMs) && Number.isFinite(receipt)) {
    return row.lastQuoteAgeMs + Math.max(0, monoNow - receipt);
  }
  if (row.kind !== 'EQ' && Number.isFinite(row.lastTs)) {
    return Math.max(0, wallNow - row.lastTs);
  }
  return Infinity;
};

export class WatchlistPanel {
  constructor(dock, deps = {}) {
    this.dock = dock;
    this.app = dock.app;
    this.hub = deps.hub || hub;
    this.api = deps.api || API;
    this.store = deps.store || store;
    this.id = 'watchlist';
    this.loading = true;
    this.loadError = false;
    this.raf = 0;
    this.destroyed = false;
    this._headerSig = '';
    this._lastServerPins = cashStockPins(this.hub.pins);

    const legacyControls = this.store.get('watchlistControls', null);
    const savedState = this.store.get('watchlistState', null);
    this.state = normalizeWatchlistState(savedState, {
      legacyControls,
      legacyPins: this.hub.pins,
    });
    this.persist();

    this.el = document.createElement('section');
    this.el.className = 'panel panel-watchlist';
    this.el.setAttribute('aria-label', 'Watchlist');
    this.el.innerHTML = `
      <div class="panel-head wl-head">
        <button type="button" class="wl-list-btn" data-list-menu aria-haspopup="menu" aria-label="Switch or manage watchlists">
          <span class="wl-list-name">All markets</span>
          <span class="wl-count">0</span>
          ${icon('chevron-down', 12, 2)}
        </button>
        <span class="sp"></span>
        <button type="button" class="wl-head-btn" data-add-sym aria-label="Add symbols or create list" title="Add symbols / New list">${icon('plus', 14, 1.8)}</button>
        <button type="button" class="wl-head-btn" data-columns aria-label="Columns, order and widths" title="Columns">${icon('sliders-horizontal', 13, 1.8)}</button>
        <button type="button" class="wl-head-btn" data-import-export aria-label="Import or export watchlist" title="Import / Export">${icon('ellipsis', 14, 1.8)}</button>
        <button type="button" class="wl-head-btn" data-close aria-label="Close watchlist" title="Close watchlist">${icon('x', 14, 1.8)}</button>
      </div>
      <div class="wl-quickbar" aria-label="Quick access"></div>
      <div class="wl-tools">
        <div class="wl-search-row">
          <div class="wl-search-wrap">
            <input class="wl-search" type="search" aria-label="Search symbols, companies, sectors or notes" placeholder="Search symbol, company, sector, note…">
            <button type="button" class="wl-search-clear hidden" data-clear-search aria-label="Clear search">×</button>
          </div>
          <label class="wl-group-wrap" title="Group rows by">
            <span class="wl-sr-only">Group rows by</span>
            <select class="wl-select wl-group-sel" aria-label="Group rows by">
              ${GROUP_MODES.map(m => `<option value="${m}">${escapeHTML(GROUP_LABELS[m])}</option>`).join('')}
            </select>
          </label>
          <button type="button" class="wl-facet-btn" data-facets aria-label="More filters" title="Filter by asset type, venue, sector or flag">
            ${icon('sliders-horizontal', 11, 1.9)}
            <span>Filter</span>
            <span class="wl-facet-badge hidden"></span>
          </button>
        </div>
        <div class="wl-filters" role="toolbar" aria-label="Quick filters">
          ${FILTER_MODES.map(f => `<button type="button" data-filter="${escapeHTML(f)}">${escapeHTML(f)}</button>`).join('')}
          <button type="button" class="wl-filter-add-sec hidden" data-add-section title="Add a section to this list">+ Section</button>
          <button type="button" class="wl-filter-reset hidden" data-reset-filters title="Clear all filters">Reset</button>
        </div>
      </div>
      <div class="wl-table" role="table" aria-label="Watchlist symbols">
        <div class="wl-table-inner">
          <div class="wl-cols wl-grid" role="row"></div>
          <div class="wl-scroll" role="rowgroup"><div class="wl-space"><div class="wl-window"></div></div></div>
          <div class="wl-summary wl-grid" role="row" aria-label="Watchlist summary"></div>
        </div>
      </div>
      <div class="wl-details hidden" aria-label="Symbol details"></div>
      <div class="wl-note">
        <div class="wl-source"><span class="wl-provider">Markets</span><span class="wl-status"></span></div>
        <span class="wl-hint">Click row for chart &amp; details · Shift + click for new tab · Drag column edges to resize</span>
      </div>`;

    this.listNameEl = this.el.querySelector('.wl-list-name');
    this.countEl = this.el.querySelector('.wl-count');
    this.quickbarEl = this.el.querySelector('.wl-quickbar');
    this.searchEl = this.el.querySelector('.wl-search');
    this.clearSearchEl = this.el.querySelector('.wl-search-clear');
    this.groupSelEl = this.el.querySelector('.wl-group-sel');
    this.facetBtnEl = this.el.querySelector('[data-facets]');
    this.facetBadgeEl = this.el.querySelector('.wl-facet-badge');
    this.addSectionBtnEl = this.el.querySelector('[data-add-section]');
    this.resetFiltersBtnEl = this.el.querySelector('[data-reset-filters]');
    this.tableEl = this.el.querySelector('.wl-table');
    this.colsEl = this.el.querySelector('.wl-cols');
    this.scroll = this.el.querySelector('.wl-scroll');
    this.space = this.el.querySelector('.wl-space');
    this.window = this.el.querySelector('.wl-window');
    this.summaryEl = this.el.querySelector('.wl-summary');
    this.detailsHost = this.el.querySelector('.wl-details');
    this.providerEl = this.el.querySelector('.wl-provider');
    this.statusEl = this.el.querySelector('.wl-status');

    this.detailsPane = new SymbolDetailsPane(this.detailsHost, {
      onToggleOpen: open => this.updateState({ ...this.state, detailsOpen: open }),
      onOpenChart: (id, newTab) => this.openSymbol(id, newTab),
      onTogglePin: id => this.handleTogglePin(id),
      onSetFlag: (id, color) => this.updateState(setFlag(this.state, id, color)),
      onAssignSection: (id, secId) => this.updateState(assignSymbolSection(this.state, this.state.activeListId, id, secId)),
      onCreateSectionForSymbol: id => this.promptCreateSection(id),
      onSetNote: (id, text) => this.updateState(setNote(this.state, id, text)),
      onOpenLists: (anchor, row) => this.openSymbolLists(anchor, row),
      onRemoveFromList: id => this.updateState(removeSymbolFromList(this.state, this.state.activeListId, id)),
    });

    this.searchEl.value = this.state.controls.search;
    this.bindEvents();

    this.offWatch = this.hub.on('watch', () => {
      this.syncPinsFromServer();
      this.schedule();
    });
    this.offSymbols = this.hub.on('symbols', () => this.schedule());
    this.offStatus = this.hub.on('status', () => this.schedule());
    this.offFeed = this.hub.feed?.on('state', () => this.schedule());
    this.observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.renderVisibleRows()) : null;
    this.observer?.observe(this.scroll);

    this.load();
  }

  persist() {
    this.store.set('watchlistState', this.state);
    // Keep legacy watchlistControls synchronized for older code paths / fallback reads.
    const c = this.state.controls;
    this.store.set('watchlistControls', cashWatchlistControls({
      search: c.search,
      filter: ['All', 'Pinned', 'Gainers', 'Losers', 'Most active'].includes(c.filter) ? c.filter : 'All',
      sort: c.sort === 'symbol' ? 'underlying' : c.sort,
      direction: c.direction,
    }));
  }

  syncPinsFromServer() {
    const incoming = cashStockPins(this.hub.pins);
    if (JSON.stringify(incoming) !== JSON.stringify(this._lastServerPins)) {
      const next = mergeServerPins(this.state, incoming, this._lastServerPins);
      this._lastServerPins = incoming;
      if (JSON.stringify(next.pins) !== JSON.stringify(this.state.pins)) {
        this.state = next;
        this.persist();
      }
    }
  }

  pushCashPinsToServer() {
    const cashPins = cashStockPins(this.state.pins);
    if (JSON.stringify(cashPins) !== JSON.stringify(cashStockPins(this.hub.pins))) {
      this._lastServerPins = cashPins;
      this.hub.pin?.(cashPins);
    }
  }

  updateState(nextState, { resetScroll = false } = {}) {
    this.state = nextState;
    this.persist();
    if (resetScroll && this.scroll) this.scroll.scrollTop = 0;
    this.render();
  }

  handleTogglePin(symbolId) {
    const next = togglePin(this.state, symbolId);
    this.state = next;
    this.persist();
    if (isStockId(symbolId)) this.pushCashPinsToServer();
    this.render();
  }

  schedule() {
    if (this.destroyed || this.raf) return;
    if (typeof requestAnimationFrame === 'function') {
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        if (!this.destroyed) this.render();
      });
    } else {
      this.render();
    }
  }

  async load(force = false) {
    this.loading = true;
    this.loadError = false;
    this.render();
    try {
      if (!force && this.hub.ready) {
        await Promise.race([this.hub.ready, new Promise(r => setTimeout(r, 1500))]);
        if (this.destroyed) return;
      }
      const syms = [...(this.hub.symbols?.values?.() || [])];
      const isNseScope = typeof document !== 'undefined' && document.documentElement?.dataset?.marketScope === 'nse';
      const hasDhan = syms.some(m => m?.kind === 'EQ' || m?.provider === 'Dhan') || Boolean(this.hub.status?.dhan);
      if (!force && syms.length > 0 && !hasDhan && !isNseScope) {
        return;
      }
      const rows = await this.api('watchlist');
      if (this.destroyed) return;
      if (!Array.isArray(rows)) throw new Error('Invalid stock list');
      const receivedAt = performance.now();
      for (const row of rows) {
        if (row.kind === 'EQ' && /^EQ:[^\s:]+$/.test(row.id || '') && !this.hub.watchlist.has(row.id)) {
          this.hub.watchlist.set(row.id, row);
          this.hub.watchReceivedAt?.set(row.id, receivedAt);
        }
      }
    } catch {
      this.loadError = true;
    } finally {
      this.loading = false;
      if (!this.destroyed) this.render();
    }
  }

  openSymbol(id, shiftKey = false) {
    const row = this.catalogById?.get(id);
    if (row?.unavailable) {
      toast(`${row.underlying} is not available in the current instrument directory.`, 3000);
      return;
    }
    if (isStockId(id)) {
      this.app.openStock?.(id, shiftKey);
      return;
    }
    if (typeof this.app.openSymbol === 'function') {
      this.app.openSymbol(id, shiftKey);
      return;
    }
    if (shiftKey && Array.isArray(this.app.state?.workspaces)) {
      const existing = this.app.state.workspaces.findIndex(w => w.charts?.some(c => c.root === id));
      if (existing >= 0) {
        this.app.state.ws = existing;
        this.app.mountCharts?.();
        return;
      }
    }
    this.app.active?.setSymbol?.(id);
    this.app.renderTicker?.();
    this.app.dock?.sync?.(this.app.state?.panels || [], id);
    this.app.renderTabs?.();
  }

  selectSymbol(id, { openDetails = false } = {}) {
    const next = {
      ...this.state,
      selectedId: id,
      detailsOpen: openDetails ? true : this.state.detailsOpen,
    };
    this.state = next;
    this.persist();
    this.renderQuickBar();
    this.renderVisibleRows();
    this.renderDetails();
  }

  bindEvents() {
    this.searchEl.oninput = () => {
      this.updateState({ ...this.state, controls: { ...this.state.controls, search: this.searchEl.value } }, { resetScroll: true });
    };
    this.clearSearchEl.onclick = () => {
      this.searchEl.value = '';
      this.updateState({ ...this.state, controls: { ...this.state.controls, search: '' } }, { resetScroll: true });
      this.searchEl.focus();
    };
    this.groupSelEl.onchange = () => {
      const groupBy = this.groupSelEl.value;
      this.updateState({ ...this.state, controls: { ...this.state.controls, groupBy } }, { resetScroll: true });
    };
    this.scroll.onscroll = () => this.renderVisibleRows();

    // Drag-and-drop rows onto sections (or reorder inside custom lists).
    let draggedRowId = null;
    this.window.addEventListener('dragstart', e => {
      const rowEl = e.target.closest('.wl-row[data-id]');
      if (!rowEl) return;
      draggedRowId = rowEl.dataset.id;
      rowEl.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', draggedRowId);
      }
    });
    this.window.addEventListener('dragend', () => {
      draggedRowId = null;
      for (const el of this.window.querySelectorAll('.dragging, .drag-over')) el.classList.remove('dragging', 'drag-over');
    });
    this.window.addEventListener('dragover', e => {
      if (!draggedRowId) return;
      const grp = e.target.closest('.wl-group[data-group-key]');
      const rowEl = e.target.closest('.wl-row[data-id]');
      const canDropSec = grp && this.state.controls.groupBy === 'section';
      const canDropRow = rowEl && !isBuiltinList(this.state.activeListId) && rowEl.dataset.id !== draggedRowId;
      if (!canDropSec && !canDropRow) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      for (const el of this.window.querySelectorAll('.drag-over')) el.classList.remove('drag-over');
      (canDropSec ? grp : rowEl).classList.add('drag-over');
    });
    this.window.addEventListener('drop', e => {
      if (!draggedRowId) return;
      const grp = e.target.closest('.wl-group[data-group-key]');
      const rowEl = e.target.closest('.wl-row[data-id]');
      for (const el of this.window.querySelectorAll('.drag-over')) el.classList.remove('drag-over');
      if (grp && this.state.controls.groupBy === 'section') {
        e.preventDefault();
        const key = grp.dataset.groupKey;
        const secId = key === '__unsectioned__' ? null : key;
        this.updateState(assignSymbolSection(this.state, this.state.activeListId, draggedRowId, secId));
        return;
      }
      if (rowEl && !isBuiltinList(this.state.activeListId) && rowEl.dataset.id !== draggedRowId) {
        e.preventDefault();
        const list = getListById(this.state, this.state.activeListId);
        const targetIdx = list.symbols.indexOf(rowEl.dataset.id);
        if (targetIdx >= 0) {
          let next = moveSymbolInList(this.state, this.state.activeListId, draggedRowId, targetIdx);
          next = { ...next, controls: { ...next.controls, sort: 'manual', direction: 1 } };
          this.updateState(next);
        }
      }
    });

    // Main delegated click handler.
    this.el.onclick = e => {
      const btn = e.target.closest('button');
      if (btn?.hasAttribute('data-close')) return this.app.togglePanel?.('watchlist', false);
      if (btn?.hasAttribute('data-retry')) return this.load(true);
      if (btn?.hasAttribute('data-list-menu')) return this.openHeaderListMenu(btn, 'left');
      if (btn?.hasAttribute('data-import-export')) return this.openHeaderListMenu(btn, 'right');
      if (btn?.hasAttribute('data-columns')) {
        return openColumnsPopover(btn, {
          getState: () => this.state,
          onChange: next => this.updateState(next),
        });
      }
      if (btn?.hasAttribute('data-add-sym')) {
        if (isBuiltinList(this.state.activeListId)) return this.promptNewList();
        return this.openAddSymbols();
      }
      if (btn?.hasAttribute('data-facets')) return this.openFacetsPopover(btn);
      if (btn?.hasAttribute('data-add-section')) return this.promptCreateSection();
      if (btn?.hasAttribute('data-reset-filters')) {
        this.searchEl.value = '';
        return this.updateState(resetFilters(this.state), { resetScroll: true });
      }
      if (btn?.dataset.filter) {
        return this.updateState(setFilterMode(this.state, btn.dataset.filter), { resetScroll: true });
      }
      if (btn?.dataset.quickMode) {
        return this.updateState({ ...this.state, quickBarMode: btn.dataset.quickMode });
      }
      if (btn?.hasAttribute('data-quick-pin-active')) {
        const activeId = this.app.active?.s?.root || this.root;
        if (activeId) this.handleTogglePin(activeId);
        return;
      }
      if (btn?.dataset.quickFlag) {
        const color = btn.dataset.quickFlag;
        const same = this.state.controls.flagFilter === color;
        return this.updateState({
          ...this.state,
          controls: {
            ...this.state.controls,
            filter: same ? 'All' : 'Flagged',
            flagFilter: same ? null : color,
          },
        }, { resetScroll: true });
      }
      if (btn?.dataset.quickSym) {
        const id = btn.dataset.quickSym;
        this.selectSymbol(id);
        this.openSymbol(id, e.shiftKey);
        return;
      }
      if (btn?.dataset.sort) {
        return this.updateState(setSortColumn(this.state, btn.dataset.sort), { resetScroll: true });
      }
      if (btn?.dataset.secAction) {
        e.stopPropagation();
        const act = btn.dataset.secAction;
        const secId = btn.dataset.secId;
        if (act === 'up') return this.updateState(moveSection(this.state, this.state.activeListId, secId, -1));
        if (act === 'down') return this.updateState(moveSection(this.state, this.state.activeListId, secId, 1));
        if (act === 'rename') {
          const secObj = getSectionBucket(this.state, this.state.activeListId).sections.find(s => s.id === secId);
          return openPromptDialog({
            title: 'Rename section',
            label: 'Section name',
            value: secObj?.name || '',
            submitLabel: 'Rename',
            onSubmit: name => this.updateState(renameSection(this.state, this.state.activeListId, secId, name)),
          });
        }
        if (act === 'delete') return this.updateState(deleteSection(this.state, this.state.activeListId, secId));
      }
      const groupEl = e.target.closest('.wl-group[data-group-key]');
      if (groupEl) {
        return this.updateState(toggleGroupCollapsed(this.state, this.state.activeListId, this.state.controls.groupBy, groupEl.dataset.groupKey));
      }
      const rowEl = e.target.closest('.wl-row[data-id]');
      if (!rowEl) return;
      const symId = rowEl.dataset.id;
      if (btn?.hasAttribute('data-star')) {
        e.stopPropagation();
        return this.handleTogglePin(symId);
      }
      if (btn?.hasAttribute('data-flag-btn')) {
        e.stopPropagation();
        const row = this.catalogById?.get(symId);
        return openFlagPopover(btn, {
          currentFlag: this.state.flags[symId] || null,
          symbolLabel: row?.underlying || symId,
          onSelect: color => this.updateState(setFlag(this.state, symId, color)),
        });
      }
      this.selectSymbol(symId, { openDetails: true });
      this.openSymbol(symId, e.shiftKey);
    };

    // Row keyboard navigation and quick shortcuts.
    this.el.onkeydown = e => {
      if (e.target.classList.contains('wl-col-resize')) {
        const colId = e.target.dataset.resizeCol;
        const cur = this.state.columns.find(c => c.id === colId)?.width || COLUMN_BY_ID[colId]?.width || 72;
        if (e.key === 'ArrowLeft') { e.preventDefault(); this.updateState(resizeColumn(this.state, colId, cur - 8)); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); this.updateState(resizeColumn(this.state, colId, cur + 8)); }
        else if (e.key === '0' || e.key === 'Enter') { e.preventDefault(); this.updateState(resizeColumn(this.state, colId, COLUMN_BY_ID[colId]?.width || 72)); }
        return;
      }

      if (e.target.classList.contains('wl-group') && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        this.updateState(toggleGroupCollapsed(this.state, this.state.activeListId, this.state.controls.groupBy, e.target.dataset.groupKey));
        return;
      }

      if (!e.target.classList.contains('wl-row')) return;
      const symId = e.target.dataset.id;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.selectSymbol(symId, { openDetails: true });
        this.openSymbol(symId, e.shiftKey);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        this.moveRowFocus(symId, e.key === 'ArrowDown' ? 1 : -1);
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        this.handleTogglePin(symId);
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        this.updateState({ ...this.state, selectedId: symId, detailsOpen: !this.state.detailsOpen });
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        this.selectSymbol(symId, { openDetails: true });
        this.detailsPane.focusNote();
      } else if (e.key >= '1' && e.key <= '6') {
        e.preventDefault();
        const color = FLAG_COLORS[Number(e.key) - 1];
        this.updateState(setFlag(this.state, symId, this.state.flags[symId] === color ? null : color));
      } else if (e.key === '0') {
        e.preventDefault();
        this.updateState(setFlag(this.state, symId, null));
      }
    };
  }

  moveRowFocus(currentId, delta) {
    if (!this.view) return;
    const rowItems = [];
    for (let i = 0; i < this.view.layout.items.length; i++) {
      const it = this.view.layout.items[i];
      if (it.type === 'row') rowItems.push({ layoutIdx: i, id: it.row.id });
    }
    const pos = rowItems.findIndex(x => x.id === currentId);
    if (pos < 0) return;
    const nextPos = Math.max(0, Math.min(rowItems.length - 1, pos + delta));
    const target = rowItems[nextPos];
    if (!target) return;
    const y = this.view.layout.offsets[target.layoutIdx];
    const h = this.view.layout.heights[target.layoutIdx];
    if (y < this.scroll.scrollTop) this.scroll.scrollTop = y;
    else if (y + h > this.scroll.scrollTop + this.scroll.clientHeight) {
      this.scroll.scrollTop = Math.max(0, y + h - this.scroll.clientHeight);
    }
    this.selectSymbol(target.id);
    this.window.querySelector(`.wl-row[data-id="${CSS.escape(target.id)}"]`)?.focus({ preventScroll: true });
  }

  openHeaderListMenu(anchor, align = 'left') {
    const catalog = this.catalogRows || [];
    const cashCount = catalog.filter(r => r.kind === 'EQ').length;
    openListMenu(anchor, {
      align,
      state: this.state,
      catalogCount: catalog.length,
      cashCount,
      onSelectList: listId => this.updateState({ ...this.state, activeListId: listId }, { resetScroll: true }),
      onNewList: () => this.promptNewList(),
      onDuplicateList: () => {
        const resolved = (this.view?.listRows || []).map(r => r.id);
        this.updateState(duplicateList(this.state, this.state.activeListId, { resolvedSymbols: resolved }), { resetScroll: true });
      },
      onRenameList: () => {
        const cur = getListById(this.state, this.state.activeListId);
        if (cur.builtin) return;
        openPromptDialog({
          title: 'Rename watchlist',
          label: 'List name',
          value: cur.name,
          submitLabel: 'Rename',
          onSubmit: name => this.updateState(renameList(this.state, cur.id, name)),
        });
      },
      onDeleteList: () => {
        const cur = getListById(this.state, this.state.activeListId);
        if (cur.builtin) return;
        this.updateState(deleteList(this.state, cur.id), { resetScroll: true });
        toast(`Deleted watchlist "${escapeHTML(cur.name)}".`, 2500);
      },
      onAddSection: () => this.promptCreateSection(),
      onAddSymbols: () => this.openAddSymbols(),
      onImport: () => openImportDialog({
        catalogRows: this.catalogRows || [],
        onImport: (parsed, opts) => {
          const next = applyWatchlistImport(this.state, parsed, opts);
          this.state = next;
          this.persist();
          this.pushCashPinsToServer();
          this.scroll.scrollTop = 0;
          this.render();
        },
      }),
      onExportJSON: () => {
        const list = getListById(this.state, this.state.activeListId);
        const content = exportWatchlistJSON(this.state, { scope: 'active', activeRows: this.view?.filteredRows || [] });
        downloadTextFile(safeDownloadName(list.name, 'json'), content, 'application/json;charset=utf-8');
        toast(`Exported "${escapeHTML(list.name)}" as JSON.`, 2500);
      },
      onExportAllJSON: () => {
        const content = exportWatchlistJSON(this.state, { scope: 'all' });
        downloadTextFile('gravity-watchlists.json', content, 'application/json;charset=utf-8');
        toast('Exported all watchlists, sections, flags and notes as JSON.', 2500);
      },
      onExportCSV: () => {
        const list = getListById(this.state, this.state.activeListId);
        const content = exportWatchlistCSV(this.view?.filteredRows || [], { state: this.state, listId: list.id });
        downloadTextFile(safeDownloadName(list.name, 'csv'), content, 'text/csv;charset=utf-8');
        toast(`Exported "${escapeHTML(list.name)}" as CSV.`, 2500);
      },
    });
  }

  promptNewList() {
    openNewListDialog({
      filteredCount: this.view?.filteredRows?.length || 0,
      pinnedCount: this.state.pins.length,
      onCreate: (name, seed) => {
        const symbols = seed === 'filtered'
          ? (this.view?.filteredRows || []).map(r => r.id)
          : seed === 'pinned'
            ? [...this.state.pins]
            : [];
        this.updateState(createList(this.state, name, { symbols }), { resetScroll: true });
      },
    });
  }

  promptCreateSection(assignSymbolId = null) {
    openPromptDialog({
      title: 'Add section',
      label: 'Section name',
      placeholder: 'e.g. Breakout watch',
      submitLabel: 'Add section',
      onSubmit: name => {
        let next = createSection(this.state, this.state.activeListId, name);
        const bucket = getSectionBucket(next, next.activeListId);
        const created = bucket.sections[bucket.sections.length - 1];
        if (assignSymbolId && created) {
          next = assignSymbolSection(next, next.activeListId, assignSymbolId, created.id);
        }
        if (next.controls.groupBy === 'none') {
          next = { ...next, controls: { ...next.controls, groupBy: 'section' } };
        }
        this.updateState(next);
      },
    });
  }

  openAddSymbols() {
    const list = getListById(this.state, this.state.activeListId);
    if (list.builtin) return;
    openAddSymbolsDialog({
      list,
      catalogRows: this.catalogRows || [],
      onToggleSymbol: (id, add, sectionId) => {
        const next = add
          ? addSymbolToList(this.state, list.id, id, sectionId)
          : removeSymbolFromList(this.state, list.id, id);
        this.updateState(next);
      },
    });
  }

  openSymbolLists(anchor, row) {
    openSymbolListsPopover(anchor, {
      state: () => this.state,
      symbolId: row.id,
      symbolLabel: row.underlying,
      onToggleMembership: (listId, symId, add) => {
        const next = add
          ? addSymbolToList(this.state, listId, symId)
          : removeSymbolFromList(this.state, listId, symId);
        this.updateState(next);
      },
      onCreateListWithSymbol: (symId, symLabel) => {
        openPromptDialog({
          title: `New list with ${symLabel}`,
          label: 'List name',
          placeholder: 'e.g. Focus ideas',
          submitLabel: 'Create list',
          onSubmit: name => this.updateState(createList(this.state, name, { symbols: [symId] })),
        });
      },
    });
  }

  openFacetsPopover(anchor) {
    const facets = this.view?.facets || { assetTypes: [], venues: [], sectors: [], hasSectorData: false };
    openPopover(anchor, (el, close) => {
      el.classList.add('wl-pop', 'wl-facet-pop');
      const c = this.state.controls;
      const assetOpts = ['All', ...facets.assetTypes].map(k => `<option value="${escapeHTML(k)}"${c.assetFilter === k ? ' selected' : ''}>${escapeHTML(k === 'All' ? 'All asset types' : ASSET_TYPE_LABELS[k] || k)}</option>`).join('');
      const venueOpts = ['All', ...facets.venues].map(v => `<option value="${escapeHTML(v)}"${c.venueFilter === v ? ' selected' : ''}>${escapeHTML(v === 'All' ? 'All venues' : v)}</option>`).join('');
      const sectorOpts = facets.hasSectorData
        ? `<option value="All"${c.sectorFilter === 'All' ? ' selected' : ''}>All sectors</option>${facets.sectors.map(s => `<option value="${escapeHTML(s)}"${c.sectorFilter === s ? ' selected' : ''}>${escapeHTML(s)}</option>`).join('')}${facets.hasUnspecifiedSector ? `<option value="__none__"${c.sectorFilter === '__none__' ? ' selected' : ''}>Unspecified sector</option>` : ''}`
        : '<option value="All">No sector metadata from feed</option>';

      el.innerHTML = `<div class="wl-pop-head">
          <span>Filter watchlist</span>
          <button type="button" class="wl-link-btn" data-f-reset>Reset</button>
        </div>
        <div class="wl-facet-form">
          <label><span>Asset type</span><select class="wl-select" data-f-asset>${assetOpts}</select></label>
          <label><span>Venue</span><select class="wl-select" data-f-venue>${venueOpts}</select></label>
          <label><span>Sector</span><select class="wl-select" data-f-sector ${facets.hasSectorData ? '' : 'disabled title="No sector metadata provided by the current feed"'}>${sectorOpts}</select></label>
          <div class="wl-facet-flags">
            <span>Flag colour</span>
            <div class="wl-det-flags">
              <button type="button" class="wl-mini-btn${!c.flagFilter ? ' on' : ''}" data-f-flag="">Any</button>
              ${FLAG_COLORS.map(col => `<button type="button" class="wl-flag-swatch wl-flag-${col}${c.flagFilter === col ? ' on' : ''}" data-f-flag="${col}" aria-label="${FLAG_LABELS[col]} flag" title="${FLAG_LABELS[col]}"></button>`).join('')}
            </div>
          </div>
          ${!isBuiltinList(this.state.activeListId) ? `<div class="wl-facet-order"><button type="button" class="wl-act-btn${c.sort === 'manual' ? ' on' : ''}" data-f-manual>Use manual symbol order</button></div>` : ''}
        </div>`;

      el.querySelector('[data-f-asset]').onchange = e => this.updateState({ ...this.state, controls: { ...this.state.controls, assetFilter: e.target.value } }, { resetScroll: true });
      el.querySelector('[data-f-venue]').onchange = e => this.updateState({ ...this.state, controls: { ...this.state.controls, venueFilter: e.target.value } }, { resetScroll: true });
      el.querySelector('[data-f-sector]').onchange = e => this.updateState({ ...this.state, controls: { ...this.state.controls, sectorFilter: e.target.value } }, { resetScroll: true });
      for (const b of el.querySelectorAll('[data-f-flag]')) {
        b.onclick = () => {
          const flagFilter = b.dataset.fFlag || null;
          this.updateState({
            ...this.state,
            controls: { ...this.state.controls, flagFilter, filter: flagFilter ? 'Flagged' : (this.state.controls.filter === 'Flagged' ? 'All' : this.state.controls.filter) },
          }, { resetScroll: true });
          close();
        };
      }
      const manBtn = el.querySelector('[data-f-manual]');
      if (manBtn) {
        manBtn.onclick = () => {
          this.updateState(setSortColumn(this.state, 'manual'), { resetScroll: true });
          close();
        };
      }
      el.querySelector('[data-f-reset]').onclick = () => {
        this.searchEl.value = '';
        this.updateState(resetFilters(this.state), { resetScroll: true });
        close();
      };
    }, { align: 'right' });
  }

  render() {
    if (this.destroyed) return;
    // Keep legacy FUT:* server pins normalized to EQ:* without dropping while feed connects.
    const cashPins = cashStockPins(this.hub.pins);
    if (JSON.stringify(cashPins) !== JSON.stringify(this.hub.pins)) {
      this.hub.pins = cashPins;
      if (this.hub.feed?.state === 'open') this.hub.pin?.(cashPins);
    }

    this.catalogRows = buildCatalog(this.hub.symbols?.values?.() || [], this.hub.watchlist, this.hub.states);
    this.catalogById = new Map(this.catalogRows.map(r => [r.id, r]));

    this.view = buildWatchlistView(this.catalogRows, this.state, {
      rowHeight: ROW_HEIGHT,
      groupHeight: GROUP_HEIGHT,
    });
    this.visCols = visibleColumns(this.state.columns);
    this.applyGridColumns();

    const list = this.view.list;
    this.listNameEl.textContent = list.name;
    this.countEl.textContent = this.view.filteredRows.length === this.view.totalInList
      ? String(this.view.totalInList)
      : `${this.view.filteredRows.length} / ${this.view.totalInList}`;
    this.tableEl.setAttribute('aria-rowcount', String(this.view.layout.items.length + 2));

    // Search & grouping controls sync
    if (document.activeElement !== this.searchEl && this.searchEl.value !== this.state.controls.search) {
      this.searchEl.value = this.state.controls.search;
    }
    this.clearSearchEl.classList.toggle('hidden', !this.state.controls.search);
    this.groupSelEl.value = this.state.controls.groupBy;
    const secOpt = this.groupSelEl.querySelector('option[value="sector"]');
    if (secOpt) {
      const noSectors = !this.view.facets.hasSectorData;
      secOpt.disabled = noSectors;
      secOpt.textContent = noSectors ? 'Sector (no feed metadata)' : 'Sector';
      secOpt.title = noSectors ? 'No sector metadata provided by the current feed' : 'Group by sector';
    }

    // Filter chips & active facet count
    const c = this.state.controls;
    for (const b of this.el.querySelectorAll('[data-filter]')) {
      const on = b.dataset.filter === c.filter;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    const facetCount = (c.assetFilter !== 'All' ? 1 : 0) + (c.venueFilter !== 'All' ? 1 : 0) + (c.sectorFilter !== 'All' ? 1 : 0) + (c.flagFilter ? 1 : 0);
    this.facetBtnEl.classList.toggle('on', facetCount > 0);
    this.facetBadgeEl.textContent = String(facetCount);
    this.facetBadgeEl.classList.toggle('hidden', facetCount === 0);
    this.addSectionBtnEl.classList.toggle('hidden', c.groupBy !== 'section');
    this.resetFiltersBtnEl.classList.toggle('hidden', !this.view.hasActiveFilter);

    // Header add-symbol button hint
    const addBtn = this.el.querySelector('[data-add-sym]');
    if (addBtn) {
      addBtn.title = isBuiltinList(list.id) ? 'Create a new custom watchlist' : `Add symbols to ${list.name}`;
    }

    this.renderQuickBar();
    this.renderHeader();
    this.renderVisibleRows();
    this.renderSummary();
    this.renderDetails();
    this.renderStatus();
  }

  applyGridColumns() {
    const { template, minWidth } = gridTemplateForColumns(this.state.columns);
    this.tableEl.style.setProperty('--wl-grid-cols', template);
    this.tableEl.style.setProperty('--wl-grid-min-w', `${minWidth}px`);
  }

  renderQuickBar() {
    const mode = this.state.quickBarMode;
    const chips = quickAccessRows(this.catalogRows || [], this.state);
    const activeRoot = this.app.active?.s?.root || this.root;
    const activeInCatalog = activeRoot && this.catalogById?.has(activeRoot);
    const activePinned = activeRoot && this.state.pins.includes(activeRoot);

    // Count flags per colour across catalog for quick 1-click flag filtering.
    const flagCounts = {};
    for (const color of Object.values(this.state.flags || {})) {
      flagCounts[color] = (flagCounts[color] || 0) + 1;
    }
    const flagChipsHTML = FLAG_COLORS
      .filter(c => flagCounts[c] > 0)
      .map(c => {
        const on = this.state.controls.flagFilter === c;
        return `<button type="button" class="wl-qflag${on ? ' on' : ''}" data-quick-flag="${c}" aria-pressed="${on}" title="Filter ${FLAG_LABELS[c]} flagged (${flagCounts[c]})"><span class="wl-flag-dot wl-flag-${c}"></span><span>${flagCounts[c]}</span></button>`;
      }).join('');

    const chipsHTML = chips.length
      ? chips.map(({ row, flag }) => {
          const sel = row.id === activeRoot || row.id === this.state.selectedId;
          const pct = row.chgPct != null ? `${row.chgPct > 0 ? '+' : ''}${row.chgPct.toFixed(1)}%` : '';
          const cls = row.chgPct > 0 ? 'up' : row.chgPct < 0 ? 'down' : '';
          return `<button type="button" class="wl-qchip${sel ? ' active' : ''}" data-quick-sym="${escapeHTML(row.id)}" title="${escapeHTML(row.name || row.underlying)} · Click to open, Shift+click for new tab">
            ${flag ? `<span class="wl-flag-dot wl-flag-${flag}"></span>` : ''}
            <strong>${escapeHTML(row.underlying)}</strong>
            ${pct ? `<span class="num ${cls}">${pct}</span>` : ''}
          </button>`;
        }).join('')
      : `<span class="wl-qempty">${mode === 'pins' ? 'Star symbols for 1-click access' : 'Flag symbols by colour for quick jump'}</span>${activeInCatalog && !activePinned && mode === 'pins' ? `<button type="button" class="wl-qpin-btn" data-quick-pin-active>+ Pin ${escapeHTML(this.catalogById.get(activeRoot).underlying)}</button>` : ''}`;

    this.quickbarEl.innerHTML = `<div class="wl-qmode" role="group" aria-label="Quick access mode">
        <button type="button" class="${mode === 'pins' ? 'on' : ''}" data-quick-mode="pins" aria-pressed="${mode === 'pins'}" title="Show pinned symbols">★</button>
        <button type="button" class="${mode === 'flagged' ? 'on' : ''}" data-quick-mode="flagged" aria-pressed="${mode === 'flagged'}" title="Show flagged symbols">⚑</button>
      </div>
      <div class="wl-qstrip">${chipsHTML}</div>
      ${flagChipsHTML ? `<div class="wl-qflags" aria-label="Filter by flag">${flagChipsHTML}</div>` : ''}`;
  }

  renderHeader() {
    const c = this.state.controls;
    const sig = JSON.stringify([this.visCols.map(x => [x.id, x.width]), c.sort, c.direction, c.filter === 'Most active']);
    if (sig === this._headerSig) return;
    this._headerSig = sig;

    const activeSort = c.filter === 'Most active' ? 'dayVolume' : c.sort;
    const activeDir = c.filter === 'Most active' ? -1 : c.direction;

    this.colsEl.innerHTML = this.visCols.map(col => {
      const sorted = activeSort === col.id;
      const ariaSort = sorted ? (activeDir === 1 ? 'ascending' : 'descending') : 'none';
      const alignCls = col.align === 'left' ? ' align-left' : col.align === 'center' ? ' align-center' : ' align-right';
      return `<div class="wl-col${alignCls}" data-col-header="${escapeHTML(col.id)}" draggable="true">
        <button type="button" class="wl-col-btn${sorted ? ' on' : ''}" data-sort="${escapeHTML(col.id)}" role="columnheader" aria-sort="${ariaSort}" aria-label="Sort by ${escapeHTML(col.title)}" title="${escapeHTML(col.title)} — click to sort, drag to reorder">${escapeHTML(col.label)}</button>
        <span class="wl-col-resize" role="separator" aria-orientation="vertical" aria-label="Resize ${escapeHTML(col.title)} column" tabindex="0" data-resize-col="${escapeHTML(col.id)}" title="Drag to resize · Double-click to reset"></span>
      </div>`;
    }).join('');

    this.bindHeaderInteractions();
  }

  bindHeaderInteractions() {
    let dragColId = null;
    for (const cell of this.colsEl.querySelectorAll('.wl-col')) {
      const colId = cell.dataset.colHeader;
      cell.ondragstart = e => {
        if (e.target.classList.contains('wl-col-resize')) { e.preventDefault(); return; }
        dragColId = colId;
        cell.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', colId);
        }
      };
      cell.ondragend = () => {
        dragColId = null;
        for (const x of this.colsEl.querySelectorAll('.dragging, .drag-over')) x.classList.remove('dragging', 'drag-over');
      };
      cell.ondragover = e => {
        if (!dragColId || dragColId === colId) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        cell.classList.add('drag-over');
      };
      cell.ondragleave = () => cell.classList.remove('drag-over');
      cell.ondrop = e => {
        e.preventDefault();
        cell.classList.remove('drag-over');
        const from = dragColId || e.dataTransfer?.getData('text/plain');
        if (from && from !== colId) this.updateState(reorderColumns(this.state, from, colId));
      };
    }

    for (const handle of this.colsEl.querySelectorAll('.wl-col-resize')) {
      const colId = handle.dataset.resizeCol;
      handle.ondblclick = e => {
        e.stopPropagation();
        const def = COLUMN_BY_ID[colId];
        if (def) this.updateState(resizeColumn(this.state, colId, def.width));
      };
      handle.onpointerdown = e => {
        e.stopPropagation();
        e.preventDefault();
        handle.setPointerCapture?.(e.pointerId);
        const startX = e.clientX;
        const startW = this.state.columns.find(c => c.id === colId)?.width || COLUMN_BY_ID[colId]?.width || 72;
        let currentW = startW;
        handle.classList.add('active');
        const onMove = ev => {
          currentW = clampColumnWidth(colId, startW + (ev.clientX - startX));
          this.state = resizeColumn(this.state, colId, currentW);
          this.applyGridColumns();
        };
        const onUp = () => {
          handle.classList.remove('active');
          handle.removeEventListener('pointermove', onMove);
          handle.removeEventListener('pointerup', onUp);
          handle.removeEventListener('pointercancel', onUp);
          this.persist();
          this._headerSig = '';
          this.renderHeader();
        };
        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
        handle.addEventListener('pointercancel', onUp);
      };
    }
  }

  renderVisibleRows() {
    if (!this.view) return;
    const { layout } = this.view;
    const totalItems = layout.items.length;

    if (!totalItems) {
      this.space.style.height = '100%';
      this.window.style.transform = 'translateY(0px)';
      const c = this.state.controls;
      const msg = watchlistEmptyMessage({
        loading: this.loading,
        error: this.loadError,
        totalInList: this.view.totalInList,
        isCustomList: !isBuiltinList(this.state.activeListId),
        listName: this.view.list.name,
        search: c.search,
        filter: c.filter,
        flagFilter: c.flagFilter,
        hasFacetFilter: c.assetFilter !== 'All' || c.venueFilter !== 'All' || c.sectorFilter !== 'All',
        auth: this.hub.status?.dhan?.auth,
      });
      this.window.innerHTML = `<div class="wl-empty" role="status">
        <strong>${escapeHTML(msg.title)}</strong>
        <span>${escapeHTML(msg.detail)}</span>
        <div class="wl-empty-actions">
          ${msg.canReset ? '<button type="button" data-reset-filters>Clear filters</button>' : ''}
          ${msg.canAdd ? '<button type="button" data-add-sym>Add symbols</button>' : ''}
          ${msg.canRetry ? '<button type="button" data-retry>Retry</button>' : ''}
        </div>
      </div>`;
      return;
    }

    const range = visibleVirtualRange(layout, this.scroll.scrollTop, this.scroll.clientHeight || 300, 6);
    this.space.style.height = `${layout.totalHeight}px`;
    this.window.style.transform = `translateY(${range.topOffset}px)`;

    const pinSet = new Set(this.state.pins);
    const flags = this.state.flags;
    const notes = this.state.notes;
    const activeRoot = this.app.active?.s?.root || this.root;
    const selectedId = this.state.selectedId;
    const canDragRow = this.state.controls.groupBy === 'section' || !isBuiltinList(this.state.activeListId);
    const now = performance.now();

    const html = [];
    for (let i = range.start; i < range.end; i++) {
      const item = layout.items[i];
      if (item.type === 'group') {
        html.push(renderGroupHeaderHTML(item.group));
      } else {
        const r = item.row;
        const stale = r.kind === 'EQ' && quoteAge(r, this.hub, now) > 60000;
        const pinned = pinSet.has(r.id);
        const flag = flags[r.id] || null;
        const note = notes[r.id] || '';
        const isChartActive = r.id === activeRoot;
        const isInspected = r.id === selectedId;
        const tipParts = [r.name || r.underlying, r.assetType];
        if (r.exchange) tipParts.push(r.exchange);
        if (r.sector) tipParts.push(r.sector);
        if (r.dayDelta != null) tipParts.push(`Delta: ${r.dayDelta > 0 ? '+' : ''}${fmtVol(r.dayDelta)}${r.flowCoverage === 'estimated' ? ' (est.)' : ''}`);
        if (stale) tipParts.push('Awaiting a fresh quote');
        if (note) tipParts.push(`Note: ${note.slice(0, 80)}`);

        const cells = this.visCols.map(col => renderRowCellHTML(col, r, { pinned, flag, note, stale })).join('');
        html.push(`<div class="wl-row wl-grid${isChartActive ? ' selected' : ''}${isInspected ? ' inspected' : ''}${stale ? ' stale' : ''}${r.unavailable ? ' unavailable' : ''}" role="row" aria-rowindex="${i + 2}" aria-selected="${isChartActive || isInspected}" tabindex="0" ${canDragRow ? 'draggable="true"' : ''} data-id="${escapeHTML(r.id)}" title="${escapeHTML(tipParts.join(' · '))}">${cells}</div>`);
      }
    }
    this.window.innerHTML = html.join('');
  }

  renderSummary() {
    const s = this.view.summary;
    const vol = formatSummaryVolume(s.totalVolume, s.volumeUnit, s.volumeByUnit);

    const summaryTip = [
      `Rows: ${s.count}`,
      `Advancers: ${s.advancers} · Decliners: ${s.decliners} · Flat: ${s.unchanged}${s.missingChange ? ` · N/A: ${s.missingChange}` : ''}`,
      s.avgChgPct != null ? `Mean chg: ${s.avgChgPct > 0 ? '+' : ''}${s.avgChgPct.toFixed(2)}%` : 'Mean chg: —',
      s.medianChgPct != null ? `Median chg: ${s.medianChgPct > 0 ? '+' : ''}${s.medianChgPct.toFixed(2)}%` : '',
      s.topGainer ? `Top: ${s.topGainer.underlying} (${s.topGainer.chgPct > 0 ? '+' : ''}${s.topGainer.chgPct.toFixed(2)}%)` : '',
      s.topLoser ? `Bottom: ${s.topLoser.underlying} (${s.topLoser.chgPct > 0 ? '+' : ''}${s.topLoser.chgPct.toFixed(2)}%)` : '',
      vol.title ? `Volume: ${vol.title}` : '',
    ].filter(Boolean).join('\n');

    this.summaryEl.title = summaryTip;
    this.summaryEl.innerHTML = renderSummaryCellsHTML(this.visCols, s);
  }

  renderDetails() {
    const id = this.state.selectedId || this.app.active?.s?.root || this.root || this.view?.filteredRows?.[0]?.id || null;
    const row = id ? (this.catalogById?.get(id) || this.view?.listRows?.find(r => r.id === id) || null) : null;
    const now = performance.now();
    this.detailsPane.render({
      row,
      state: this.state,
      quoteAgeMs: row ? quoteAge(row, this.hub, now) : Infinity,
      now: Date.now(),
    });
  }

  renderStatus() {
    const eqRows = (this.catalogRows || []).filter(r => r.kind === 'EQ');
    const venues = [...new Set((this.view?.listRows || []).map(r => r.exchange).filter(Boolean))];
    this.providerEl.textContent = venues.length ? venues.join(' · ') : 'Instrument directory';

    const now = performance.now();
    if (eqRows.length) {
      const freshest = eqRows.reduce((best, row) => (!best || quoteAge(row, this.hub, now) < quoteAge(best, this.hub, now) ? row : best), null);
      const source = resolveFeedStatus({
        provider: 'Dhan',
        transport: this.hub.feed?.state,
        status: this.hub.status,
        statusReceivedAt: this.hub.statusReceivedAt,
        watch: freshest,
        watchReceivedAt: freshest && this.hub.watchReceivedAt?.get(freshest.id),
        monoNow: now,
      });
      this.statusEl.textContent = source.text;
      this.statusEl.className = 'wl-status ' + source.cls;
      this.statusEl.title = source.detail;
    } else if (this.catalogRows?.length) {
      const connected = this.hub.feed?.state === 'open';
      this.statusEl.textContent = connected ? 'Feed connected' : (this.hub.feed?.state || 'Offline');
      this.statusEl.className = 'wl-status ' + (connected ? 'on' : 'off');
      this.statusEl.title = connected ? 'Directory quotes synced with active server connection.' : 'Waiting for feed connection.';
    } else {
      this.statusEl.textContent = this.loading ? 'Loading…' : 'Unavailable';
      this.statusEl.className = 'wl-status off';
      this.statusEl.title = '';
    }
  }

  setRoot(root) {
    this.root = root;
    if (!this.state.selectedId && root) this.state = { ...this.state, selectedId: root };
    this.renderQuickBar();
    this.renderVisibleRows();
    this.renderDetails();
  }

  destroy() {
    this.destroyed = true;
    if (this.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.raf);
    this.offWatch?.();
    this.offSymbols?.();
    this.offStatus?.();
    this.offFeed?.();
    this.observer?.disconnect();
    this.el.remove();
  }
}
