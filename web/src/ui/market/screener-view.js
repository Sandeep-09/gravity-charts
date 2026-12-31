// Market Screener view: search, filters, column sets, sorting, and List / Small-Chart / Tile views.
import { escapeHTML, fmtPrice, fmtVol } from '../../util.js';
import { icon } from '../../icons.js';
import {
  activeColumnsForSet,
  collectFacets,
  COLUMN_DEFS,
  COLUMN_SETS,
  defaultScreenerState,
  filterScreenerRows,
  formatChangePct,
  formatCompactCurrency,
  formatSignedPrice,
  hasSectorMap,
  kindLabel,
  shortKindLabel,
} from './model.js';
import { PERIOD_MAP } from './periods.js';
import { changeTileColors } from './treemap.js';
import { drawSparkline } from './sparkline.js';

const KIND_FILTERS = [
  { id: 'ALL', label: 'All' },
  { id: 'EQ', label: 'Cash EQ' },
  { id: 'FUT', label: 'Futures' },
  { id: 'INDEX', label: 'Index' },
];
const MOVER_FILTERS = [
  { id: 'ALL', label: 'All moves' },
  { id: 'GAINERS', label: 'Gainers' },
  { id: 'LOSERS', label: 'Losers' },
  { id: 'FLAT', label: 'Unchanged' },
  { id: 'PINNED', label: 'Pinned' },
];
const VIEW_MODES = [
  { id: 'list', label: 'List', ic: 'list' },
  { id: 'charts', label: 'Small charts', ic: 'chart-line' },
  { id: 'tiles', label: 'Tiles', ic: 'layout-grid' },
];

const pctClass = v => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');

function cellHTML(row, colId, periodStatusMap) {
  const it = row.item;
  switch (colId) {
    case 'pin':
      return `<td class="c-center"><button type="button" class="mkt-star${it.pinned ? ' on' : ''}" data-pin-sym="${escapeHTML(it.id)}" aria-label="${it.pinned ? 'Unpin' : 'Pin'} ${escapeHTML(it.displaySymbol)}" aria-pressed="${it.pinned}">${it.pinned ? '★' : '☆'}</button></td>`;
    case 'symbol':
      return `<td class="c-left mkt-cell-sym"><strong>${escapeHTML(it.displaySymbol)} <i class="mkt-badge">${shortKindLabel(it.kind)}</i></strong><small>${escapeHTML(it.name)}</small></td>`;
    case 'contract':
      return `<td class="c-left num">${escapeHTML(it.symbol)}</td>`;
    case 'exchange':
      return `<td class="c-left">${escapeHTML(it.exchange)}</td>`;
    case 'kind':
      return `<td class="c-left">${escapeHTML(kindLabel(it.kind))}</td>`;
    case 'sector':
      return `<td class="c-left">${escapeHTML(it.sector || 'Unassigned')}</td>`;
    case 'last':
      return `<td class="c-right num mkt-strong">${fmtPrice(it.last, it.decimals)}</td>`;
    case 'chg':
      return `<td class="c-right num ${pctClass(it.chg)}">${escapeHTML(formatSignedPrice(it.chg, it.decimals))}</td>`;
    case 'chgPct':
      return `<td class="c-right num ${pctClass(row.chgPct)}"${row.chgEstimate ? ' title="Estimate using prior broker session close"' : ''}>${escapeHTML(formatChangePct(row.chgPct, row.chgEstimate))}</td>`;
    case 'volume':
      if (it.isIndex) return '<td class="c-right mkt-muted" title="Index symbol — price only">Price only</td>';
      return `<td class="c-right num" title="${escapeHTML(it.quantityUnit || '')}">${fmtVol(it.dayVolume)}</td>`;
    case 'estValue':
      if (it.isIndex) return '<td class="c-right mkt-muted">Price only</td>';
      if (it.estValue == null) return '<td class="c-right mkt-muted">—</td>';
      return `<td class="c-right num" title="${it.estValueIsEstimate ? 'Estimated traded value (last × volume)' : 'Reported turnover'}">${escapeHTML(formatCompactCurrency(it.estValue, it.exchange))}${it.estValueIsEstimate ? ' <em class="mkt-est-tag">est.</em>' : ''}</td>`;
    case 'ret1H':
    case 'ret1W':
    case 'ret1M':
    case 'retYTD': {
      const pKey = COLUMN_DEFS[colId].period;
      const pInfo = periodStatusMap?.get(pKey);
      const val = row[colId];
      if (val == null) {
        const reason = pInfo && !pInfo.supported ? pInfo.reason : 'Not enough history for this symbol';
        return `<td class="c-right mkt-muted" title="${escapeHTML(reason)}">—</td>`;
      }
      return `<td class="c-right num ${pctClass(val)}">${escapeHTML(formatChangePct(val))}</td>`;
    }
    case 'dayDelta':
      if (it.isIndex) return '<td class="c-right mkt-muted">Price only</td>';
      if (it.dayDelta == null) return '<td class="c-right mkt-muted">—</td>';
      return `<td class="c-right num ${pctClass(it.dayDelta)}"${it.flowEstimate ? ' title="Captured delta (trade side estimated on NSE)"' : ''}>${it.dayDelta > 0 ? '+' : ''}${fmtVol(it.dayDelta)}${it.flowEstimate ? ' <em class="mkt-est-tag">est.</em>' : ''}</td>`;
    case 'depthLevels':
      if (it.isIndex) return '<td class="c-right mkt-muted">0 (index)</td>';
      return `<td class="c-right num">${it.depthLevels}</td>`;
    case 'flowMode':
      return `<td class="c-left"><span class="mkt-tag${it.flowEstimate ? ' warn' : it.isIndex ? ' muted' : ''}">${escapeHTML(it.flowLabel)}</span></td>`;
    case 'oi':
      if (it.isIndex || it.oi == null) return '<td class="c-right mkt-muted">—</td>';
      return `<td class="c-right num">${fmtVol(it.oi)}</td>`;
    case 'tick':
      return `<td class="c-right num">${it.tick}</td>`;
    case 'unitSpec': {
      const parts = [];
      if (it.lotSize != null) parts.push(`Lot ${it.lotSize}`);
      if (it.pointValue != null) parts.push(`${it.exchange === 'NSE' ? '₹' : '$'}${it.pointValue}/pt`);
      if (it.quantityUnit) parts.push(it.quantityUnit);
      return `<td class="c-right num">${escapeHTML(parts.join(' · ') || '—')}</td>`;
    }
    case 'decimals':
      return `<td class="c-right num">${it.decimals}</td>`;
    case 'dataMode':
      return `<td class="c-left">${escapeHTML(it.providerLabel)}</td>`;
    default:
      return '<td>—</td>';
  }
}

export function renderScreenerTableHTML(rows, state, { hasSectors = false, periodStatuses = [] } = {}) {
  const s = defaultScreenerState(state);
  const cols = activeColumnsForSet(s.columnSet, hasSectors);
  const pMap = new Map(periodStatuses.map(p => [p.id, p]));

  const ths = cols.map(cid => {
    const def = COLUMN_DEFS[cid];
    const active = s.sort === cid;
    const ariaSort = active ? (s.direction === 1 ? 'ascending' : 'descending') : 'none';
    const pInfo = def.period ? pMap.get(def.period) : null;
    const title = pInfo && !pInfo.supported ? `${def.title} — ${pInfo.reason}` : def.title;
    const arrow = active ? (s.direction === 1 ? ' ↑' : ' ↓') : '';
    const inner = def.sortable
      ? `<button type="button" class="${active ? 'on' : ''}${pInfo && !pInfo.supported ? ' dim' : ''}" data-sc-sort="${cid}" title="${escapeHTML(title)}">${escapeHTML(def.label)}${arrow}</button>`
      : `<span title="${escapeHTML(title)}">${escapeHTML(def.label)}</span>`;
    return `<th scope="col" class="c-${def.align}" aria-sort="${ariaSort}">${inner}</th>`;
  }).join('') + '<th scope="col" class="c-center mkt-act-col"><span class="sr-only">Chart</span></th>';

  if (!rows.length) {
    return `<div class="mkt-empty" role="status"><strong>No matching symbols</strong><span>Adjust your search or filters to see more instruments.</span></div>`;
  }

  const trs = rows.map(row => {
    const it = row.item;
    return `<tr class="mkt-sc-row" tabindex="0" data-open-sym="${escapeHTML(it.id)}">
      ${cols.map(cid => cellHTML(row, cid, pMap)).join('')}
      <td class="c-center"><button type="button" class="mkt-icon-btn" data-chart-sym="${escapeHTML(it.id)}" aria-label="Open ${escapeHTML(it.displaySymbol)} on chart" title="Open on chart">${icon('chart-candlestick', 13, 1.6)}</button></td>
    </tr>`;
  }).join('');

  return `<div class="mkt-table-wrap"><table class="mkt-table" aria-label="Market screener results"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
}

export function renderScreenerChartsHTML(rows, { barsById = null, periodId = 'session', hasLoader = false } = {}) {
  if (!rows.length) {
    return `<div class="mkt-empty" role="status"><strong>No matching symbols</strong><span>Adjust your search or filters to see small charts.</span></div>`;
  }
  const barsFor = id => (barsById instanceof Map ? barsById.get(id) : barsById?.[id]);
  const periodLabel = PERIOD_MAP[periodId]?.label || '1D';
  return `<div class="mkt-small-charts" role="list" aria-label="Small charts view">
    ${rows.map(row => {
      const it = row.item;
      const bars = barsFor(it.id);
      const hasBars = Array.isArray(bars) && bars.length >= 2;
      return `<article class="mkt-chart-card" role="listitem" tabindex="0" data-open-sym="${escapeHTML(it.id)}">
        <header class="mkt-cc-head">
          <div>
            <strong>${escapeHTML(it.displaySymbol)} <i class="mkt-badge">${shortKindLabel(it.kind)}</i></strong>
            <small>${escapeHTML(it.name)}</small>
          </div>
          <div class="mkt-cc-px num">
            <b>${fmtPrice(it.last, it.decimals)}</b>
            <span class="${pctClass(row.chgPct)}">${escapeHTML(formatChangePct(row.chgPct, row.chgEstimate))}</span>
          </div>
        </header>
        <div class="mkt-cc-plot">
          ${hasBars
            ? `<canvas class="mkt-cc-canvas" data-sc-spark="${escapeHTML(it.id)}" aria-label="${escapeHTML(it.displaySymbol)} price sparkline"></canvas>`
            : `<div class="mkt-cc-unavail" role="status"><span>No bar history loaded</span>${hasLoader ? `<button type="button" class="mkt-link-btn" data-load-bars="${escapeHTML(it.id)}">Load bars</button>` : ''}</div>`}
        </div>
        <footer class="mkt-cc-foot">
          <span>${escapeHTML(it.exchange)}${it.sector ? ' · ' + escapeHTML(it.sector) : ''}</span>
          <span class="num">${it.isIndex ? 'Price only' : `${fmtVol(it.dayVolume)} ${escapeHTML(it.quantityUnit || '')}`} · ${escapeHTML(periodLabel)}</span>
        </footer>
      </article>`;
    }).join('')}
  </div>`;
}

export function renderScreenerTilesHTML(rows, { scaleCap = 3, periodId = 'session' } = {}) {
  if (!rows.length) {
    return `<div class="mkt-empty" role="status"><strong>No matching symbols</strong><span>Adjust your search or filters to see symbol tiles.</span></div>`;
  }
  const periodLabel = PERIOD_MAP[periodId]?.label || '1D';
  return `<div class="mkt-tiles-grid" role="list" aria-label="Symbol tile view">
    ${rows.map(row => {
      const it = row.item;
      const c = changeTileColors(row.chgPct, { scaleCap });
      return `<article class="mkt-tile-card" role="listitem" tabindex="0" data-open-sym="${escapeHTML(it.id)}" style="background:${c.fill};color:${c.text};border-color:${c.border}">
        <div class="mkt-tc-top">
          <strong>${escapeHTML(it.displaySymbol)}</strong>
          <span class="mkt-tc-kind" style="color:${c.subtext}">${escapeHTML(it.exchange)} · ${shortKindLabel(it.kind)}</span>
        </div>
        <div class="mkt-tc-name" style="color:${c.subtext}">${escapeHTML(it.name)}</div>
        <div class="mkt-tc-pct num">${escapeHTML(formatChangePct(row.chgPct, row.chgEstimate))}</div>
        <div class="mkt-tc-foot num" style="color:${c.subtext}">
          <span>${fmtPrice(it.last, it.decimals)}</span>
          <span>${it.isIndex ? 'Price only' : fmtVol(it.dayVolume)} · ${escapeHTML(periodLabel)}</span>
        </div>
      </article>`;
    }).join('')}
  </div>`;
}

export class ScreenerView {
  constructor(host, callbacks = {}) {
    this.host = host;
    this.callbacks = callbacks;
    this.el = document.createElement('div');
    this.el.className = 'mkt-screener';
    this.el.innerHTML = `<div class="mkt-sc-controls"></div><div class="mkt-sc-body"></div>`;
    host.append(this.el);

    this.ctrlEl = this.el.querySelector('.mkt-sc-controls');
    this.bodyEl = this.el.querySelector('.mkt-sc-body');
    this._ctrlBuilt = false;
    this._facetSig = '';

    this.bindEvents();
    this._paintSparks = () => {
      if (!this.state || defaultScreenerState(this.state.screener).viewMode !== 'charts') return;
      const { barsById = null } = this.state;
      if (!barsById || !this._lastRows) return;
      const byId = new Map(this._lastRows.map(r => [r.item.id, r]));
      for (const canvas of this.bodyEl.querySelectorAll('canvas[data-sc-spark]')) {
        const id = canvas.dataset.scSpark;
        const row = byId.get(id);
        const bars = barsById instanceof Map ? barsById.get(id) : barsById[id];
        if (row && Array.isArray(bars) && bars.length >= 2) {
          drawSparkline(canvas, bars, {
            prevClose: row.item.prevClose,
            changePct: row.chgPct,
            decimals: row.item.decimals,
            tz: row.item.tz,
          });
        }
      }
    };
    this.ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this._paintSparks()) : null;
    this.ro?.observe(this.bodyEl);
  }

  bindEvents() {
    this.el.addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (btn) {
        if (btn.dataset.scKind) return this.patch({ kind: btn.dataset.scKind });
        if (btn.dataset.scColset) return this.patch({ columnSet: btn.dataset.scColset });
        if (btn.dataset.scView) return this.patch({ viewMode: btn.dataset.scView });
        if (btn.dataset.scReset) {
          return this.callbacks.onScreenerChange?.({
            search: '', kind: 'ALL', exchange: 'ALL', mover: 'ALL', sector: 'ALL',
            minChg: '', maxChg: '', minVol: '', minPrice: '', maxPrice: '',
          });
        }
        if (btn.dataset.scSort) {
          const cur = this.state?.screener || defaultScreenerState();
          const col = btn.dataset.scSort;
          const dir = cur.sort === col ? -cur.direction : (col === 'symbol' || col === 'exchange' || col === 'sector' ? 1 : -1);
          return this.patch({ sort: col, direction: dir });
        }
        if (btn.dataset.pinSym) {
          e.stopPropagation();
          return this.callbacks.onTogglePin?.(btn.dataset.pinSym);
        }
        if (btn.dataset.chartSym) {
          e.stopPropagation();
          return this.callbacks.onOpenChart?.(btn.dataset.chartSym, e.shiftKey);
        }
        if (btn.dataset.loadBars) {
          e.stopPropagation();
          return this.callbacks.onRequestBars?.(btn.dataset.loadBars);
        }
      }
      const row = e.target.closest('[data-open-sym]');
      if (row) this.callbacks.onSelectSymbol?.(row.dataset.openSym);
    });

    this.ctrlEl.addEventListener('input', e => {
      const t = e.target;
      if (t.dataset.scField) this.patch({ [t.dataset.scField]: t.value });
    });
    this.ctrlEl.addEventListener('change', e => {
      const t = e.target;
      if (t.dataset.scField) this.patch({ [t.dataset.scField]: t.value });
    });

    this.bodyEl.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('button')) return;
      const row = e.target.closest('[data-open-sym]');
      if (row) {
        e.preventDefault();
        this.callbacks.onSelectSymbol?.(row.dataset.openSym);
      }
    });
  }

  patch(partial) {
    this.callbacks.onScreenerChange?.(partial);
  }

  syncControls(s, facets, hasSectors, matchCount, totalCount) {
    const facetSig = `${facets.exchanges.join(',')}|${facets.sectors.join(',')}|${hasSectors}`;
    if (!this._ctrlBuilt || facetSig !== this._facetSig) {
      this._ctrlBuilt = true;
      this._facetSig = facetSig;
      const sectorDisabled = !hasSectors;
      this.ctrlEl.innerHTML = `<div class="mkt-sc-bar">
        <label class="mkt-search-wrap">
          ${icon('search', 14, 1.8)}
          <input type="search" data-sc-field="search" aria-label="Search symbols, names, exchanges or sectors" placeholder="Search symbol, company, exchange…">
        </label>
        <div class="mkt-grp" role="group" aria-label="Instrument type">
          ${KIND_FILTERS.map(k => `<button type="button" class="mkt-chip" data-sc-kind="${k.id}">${escapeHTML(k.label)}</button>`).join('')}
        </div>
        <label class="mkt-field"><span>Exchange</span>
          <select data-sc-field="exchange" aria-label="Filter by exchange">
            <option value="ALL">All</option>
            ${facets.exchanges.map(ex => `<option value="${escapeHTML(ex)}">${escapeHTML(ex)}</option>`).join('')}
          </select>
        </label>
        <label class="mkt-field"><span>Move</span>
          <select data-sc-field="mover" aria-label="Filter by move direction">
            ${MOVER_FILTERS.map(m => `<option value="${m.id}">${escapeHTML(m.label)}</option>`).join('')}
          </select>
        </label>
        <label class="mkt-field" title="${sectorDisabled ? 'No sector map supplied' : 'Filter by supplied sector'}"><span>Sector</span>
          <select data-sc-field="sector" aria-label="Filter by sector"${sectorDisabled ? ' disabled aria-disabled="true"' : ''}>
            <option value="ALL">${sectorDisabled ? 'No sector map' : 'All sectors'}</option>
            ${facets.sectors.map(sec => `<option value="${escapeHTML(sec)}">${escapeHTML(sec)}</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="mkt-sc-bar mkt-sc-bar2">
        <div class="mkt-ranges" role="group" aria-label="Numeric filters">
          <label class="mkt-num-field"><span>Chg %</span><input type="number" step="0.1" data-sc-field="minChg" placeholder="Min" aria-label="Minimum change percent"><input type="number" step="0.1" data-sc-field="maxChg" placeholder="Max" aria-label="Maximum change percent"></label>
          <label class="mkt-num-field"><span>Min Vol</span><input type="number" min="0" step="100" data-sc-field="minVol" placeholder="0" aria-label="Minimum volume"></label>
          <label class="mkt-num-field"><span>Price</span><input type="number" min="0" step="any" data-sc-field="minPrice" placeholder="Min" aria-label="Minimum price"><input type="number" min="0" step="any" data-sc-field="maxPrice" placeholder="Max" aria-label="Maximum price"></label>
          <button type="button" class="mkt-link-btn" data-sc-reset="1">Reset</button>
        </div>
        <span class="mkt-spacer"></span>
        <div class="mkt-grp" role="group" aria-label="Column set">
          ${Object.values(COLUMN_SETS).map(cs => `<button type="button" class="mkt-chip" data-sc-colset="${cs.id}">${escapeHTML(cs.label)}</button>`).join('')}
        </div>
        <div class="mkt-grp" role="group" aria-label="View mode">
          ${VIEW_MODES.map(vm => `<button type="button" class="mkt-chip" data-sc-view="${vm.id}" title="${escapeHTML(vm.label)}" aria-label="${escapeHTML(vm.label)} view">${icon(vm.ic, 13, 1.7)}<span>${escapeHTML(vm.label)}</span></button>`).join('')}
        </div>
        <span class="mkt-sc-count num"></span>
      </div>`;
    }

    // Update control values without clobbering active typing focus.
    for (const key of ['search', 'exchange', 'mover', 'sector', 'minChg', 'maxChg', 'minVol', 'minPrice', 'maxPrice']) {
      const inp = this.ctrlEl.querySelector(`[data-sc-field="${key}"]`);
      if (inp && document.activeElement !== inp && inp.value !== String(s[key] ?? '')) {
        inp.value = String(s[key] ?? '');
      }
    }
    for (const b of this.ctrlEl.querySelectorAll('[data-sc-kind]')) {
      const on = b.dataset.scKind === s.kind;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
    }
    for (const b of this.ctrlEl.querySelectorAll('[data-sc-colset]')) {
      const on = b.dataset.scColset === s.columnSet;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
      b.disabled = s.viewMode !== 'list';
    }
    for (const b of this.ctrlEl.querySelectorAll('[data-sc-view]')) {
      const on = b.dataset.scView === s.viewMode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
    }
    const cnt = this.ctrlEl.querySelector('.mkt-sc-count');
    if (cnt) cnt.textContent = `${matchCount} / ${totalCount}`;
  }

  render(state) {
    this.state = state;
    const { items = [], screener, periodId = 'session', periodStatuses = [], barsById = null, sectorMap = null, scaleCap = 3, hasBarLoader = false } = state;
    const s = defaultScreenerState(screener);
    const hasSectors = hasSectorMap(sectorMap) && items.some(it => Boolean(it.sector));
    const facets = collectFacets(items, hasSectors);
    const rows = filterScreenerRows(items, s, { periodId, barsById, hasSectors });

    this.syncControls(s, facets, hasSectors, rows.length, items.length);

    this._lastRows = rows;
    if (s.viewMode === 'charts') {
      this.bodyEl.innerHTML = renderScreenerChartsHTML(rows, { barsById, periodId, hasLoader: hasBarLoader });
      this._paintSparks();
    } else if (s.viewMode === 'tiles') {
      this.bodyEl.innerHTML = renderScreenerTilesHTML(rows, { scaleCap, periodId });
    } else {
      this.bodyEl.innerHTML = renderScreenerTableHTML(rows, s, { hasSectors, periodStatuses });
    }
  }

  destroy() {
    this.ro?.disconnect();
    this.el.remove();
  }
}
