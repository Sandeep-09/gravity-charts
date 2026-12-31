import { hub } from '../data/hub.js';
import { scannerRows } from '../data/flow-scanner.js';
import { buildCatalog, rowsForList, normalizeWatchlistState, getListById, isStockId } from '../data/watchlist.js';
import { escapeHTML, store } from '../util.js';
import { SidePanel, setHTML, emptyState } from './panel-kit.js';
import { registerPanel } from './layouts/panel-registry.js';

const columns = [
  ['name','Symbol','Open chart'], ['delta','Δ 5m','Buy minus sell volume in five minutes'],
  ['slope','CVD/min','Linear slope of cumulative delta over five minutes'],
  ['stacks','Stacks','Runs of three or more diagonal 3× imbalances in the last five closed minutes'],
  ['big','Big','Large individual prints in five minutes. Hover the count for the size threshold.'],
  ['ratio','Vol ×','Last five closed minutes compared with the same time yesterday'],
  ['pace','Prints/s','Prints per second over the last ten seconds'],
];
const numeric = new Intl.NumberFormat('en-US', {maximumFractionDigits:2});
const show = v => Number.isFinite(v) ? numeric.format(v) : '—';

export class FlowScannerPanel extends SidePanel {
  constructor(dock) {
    super(dock, 'flow-scanner', 'Order flow scanner');
    this.sort = 'pace'; this.direction = -1;
    this.body.innerHTML = `
      <div class="panel-sub" style="gap:6px;flex-wrap:wrap;height:auto;padding:8px">
        <input type="search" placeholder="Find symbol" aria-label="Find symbol" style="min-width:70px;flex:1">
        <select aria-label="Flow filter"><option value="">All prints</option><option value="active">Last minute</option>
          <option value="buy">Positive delta</option><option value="sell">Negative delta</option>
          <option value="stack">Stacks</option><option value="big">Big prints</option></select>
      </div>
      <div role="status" style="padding:6px 10px;color:var(--text-muted);font-size:11px"></div>
      <div style="overflow:auto;min-height:0;flex:1">
        <table class="tabnum" style="border-spacing:0;min-width:100%;white-space:nowrap;text-align:right">
          <thead><tr>${columns.map(([key,title,hint]) => `<th style="position:sticky;top:0;background:var(--bg-page)"><button data-sort="${key}" title="${hint}" style="padding:8px">${title}</button></th>`).join('')}</tr></thead>
          <tbody></tbody>
        </table><div class="fs-empty"></div>
      </div>
      <details style="padding:8px 10px;line-height:1.5;color:var(--text-muted);font-size:11px"><summary>Reading the scanner</summary>
        Only symbols with local prints in the last five minutes appear. ~ indicates estimated trade sides.
        Dim rows have no prints in the last minute. A dash indicates insufficient data.
        Stacks and volume ratios use the last five completed minutes. Big counts single fills, not grouped orders.
      </details>`;
    const find = s => this.body.querySelector(s);
    this.search = find('input'); this.filter = find('select'); this.note = find('[role=status]');
    this.table = find('tbody'); this.empty = find('.fs-empty');
    this.search.oninput = this.filter.onchange = () => this.render();
    this.body.onclick = e => {
      const key = e.target.closest('[data-sort]')?.dataset.sort;
      if (key) {
        this.direction = key === this.sort ? -this.direction : key === 'name' ? 1 : -1;
        this.sort = key; this.render(); return;
      }
      const root = e.target.closest('[data-root]')?.dataset.root;
      if (!root || this.app.replay?.active || !hub.symbols.has(root)) return;
      if (isStockId(root)) this.app.openStock(root);
      else this.app.active?.setSymbol(root);
    };
    this.timers.push(setInterval(() => this.poll(), 1000));
    this.poll();
  }
  async poll() {
    if (this.pending || this.destroyed || document.hidden) return;
    if (this.app.replay?.active) { this.data = null; this.render(); return; }
    const controller = this.pending = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch('/api/flow-scanner', {cache:'no-store', signal:controller.signal});
      if (!response.ok) throw new Error('Unavailable');
      this.data = await response.json(); this.failed = false;
    } catch { this.failed = true; this.data = null; }
    finally { clearTimeout(timeout); this.pending = null; this.schedule(); }
  }
  render() {
    const state = this.dock.get('watchlist')?.state || normalizeWatchlistState(store.get('watchlistState', null));
    const catalog = buildCatalog(hub.symbols.values(), hub.watchlist, hub.states);
    const list = getListById(state, state.activeListId);
    const symbols = new Map(rowsForList(catalog, state).map(r => [r.id, hub.symbols.get(r.id)]));
    const paused = this.app.replay?.active;
    const rows = scannerRows(paused ? null : this.data, symbols, {
      query:this.search.value, filter:this.filter.value, sort:this.sort, direction:this.direction
    });
    const warming = this.data && this.data.at - this.data.started < 300000;
    this.note.textContent = [list?.name, rows.length + ' symbols', warming ? 'Collecting five minutes' : null].filter(Boolean).join(' · ');
    for (const b of this.body.querySelectorAll('[data-sort]')) {
      b.parentElement.setAttribute('aria-sort', b.dataset.sort !== this.sort ? 'none' : this.direction === 1 ? 'ascending' : 'descending');
      b.textContent = columns.find(c => c[0] === b.dataset.sort)[1] + (b.dataset.sort === this.sort ? this.direction === 1 ? ' ↑' : ' ↓' : '');
    }
    const selected = document.activeElement?.dataset.root;
    setHTML(this.table, rows.map(r => `<tr style="opacity:${r.stale ? .58 : 1}">
      <td style="text-align:left;position:sticky;left:0;background:var(--bg-page)"><button style="padding:8px" data-root="${escapeHTML(r.root)}">${escapeHTML(r.name)}${r.estimated ? ' ~' : ''}</button></td>
      ${columns.slice(1).map(([k]) => {
        const color = ['delta','slope'].includes(k) && r[k] ? (r[k] > 0 ? 'var(--up)' : 'var(--down)') : 'inherit';
        return `<td style="padding:8px;color:${color}" ${k === 'big' ? 'title="Size ≥ ' + show(r.bigMin) + '"' : ''}>${show(r[k])}</td>`;
      }).join('')}</tr>`).join(''));
    if (selected) [...this.table.querySelectorAll('button')].find(b => b.dataset.root === selected)?.focus({preventScroll:true});
    setHTML(this.empty, rows.length ? '' : paused ? emptyState('Paused during replay') : this.failed ? emptyState('Scanner unavailable', 'Retrying the local server…') :
      !this.data ? emptyState('Loading prints…') : emptyState('No matching prints', 'Check the active watchlist, filters and local trade feed.'));
  }
  destroy() { this.pending?.abort(); super.destroy(); }
}

registerPanel({id:'flow-scanner', title:'Order flow scanner', group:'Order flow', icon:'layers',
  keywords:'watchlist delta CVD prints pace stacks', create:dock => new FlowScannerPanel(dock)});
