// Right-click menu of a chart.
import { icon } from '../../icons.js';
import { openPopover, sec, sep, item, toast } from '../popover.js';
import { hub } from '../../data/hub.js';
import { isStockId, cashStockId, cashStockPins } from '../../data/watchlist.js';
import { symbolName } from '../alerts.js';
import { STUDY } from '../../chart/studies.js';
import { escapeHTML, fmtPrice } from '../../util.js';
import { copyToOtherCharts } from './indicator-menu.js';

export const GRID_MODES = [['none', 'No grid'], ['h', 'Horizontal lines'], ['v', 'Vertical lines'], ['both', 'Both']];
export const gridMode = s => s.grid ? s.gridMode || 'h' : 'none';
export function setGridMode(ch, mode) { if (mode !== 'none') ch.s.gridMode = mode; ch.setOpt('grid', mode !== 'none'); }
export const countLabel = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast(`Copied ${escapeHTML(text)}`, 1500); }
  catch { toast('This browser did not allow copying.', 3000); }
}
export function removeIndicators(app, ch) {
  const before = ch.s, saved = structuredClone(before.indicators || []);
  for (const x of [...ch.inds.list]) ch.inds.remove(x.uid);
  app.renderTicker();
  undoToast(`Removed ${countLabel(saved.length, 'indicator')}.`, () => { before.indicators = [...saved, ...(before.indicators || [])]; app.save(); if (app.charts.some(c => c.s === before)) app.mountCharts(); });
}
export function removeStudies(app, ch) {
  const before = ch.s, ids = Object.keys(STUDY).filter(id => ch.studyOn(id)), inputs = structuredClone(before.studyInputs || {}), hidden = structuredClone(before.studyHidden || {});
  for (const id of ids) ch.setStudy(id, false);
  app.renderTicker();
  undoToast(`Removed ${countLabel(ids.length, 'order-flow study', 'order-flow studies')}.`, () => {
    const now = app.charts.find(c => c.s === before); if (!now) return;
    for (const id of ids) now.setStudy(id, true);
    for (const id of ids) { if (inputs[id]) before.studyInputs[id] = inputs[id]; if (hidden[id]) before.studyHidden = { ...before.studyHidden, [id]: true }; }
    now.setOpt('studyHidden', before.studyHidden); app.renderTicker();
  });
}
function undoToast(text, undo) {
  toast(`${escapeHTML(text)} <button class="btn" style="margin-left:8px" data-undo>Undo</button>`, 8000);
  const b = document.querySelector('.toast-wrap .toast:last-child [data-undo]');
  if (b) b.onclick = () => { b.closest('.toast').remove(); undo(); };
}

export function openChartMenu(app, ch, e) {
  const y = e.clientY - ch.over.getBoundingClientRect().top, level = app.alerts.priceAt(ch, y);
  const anchor = document.createElement('span'); anchor.className = 'menu-point';
  anchor.style.left = e.clientX + 'px'; anchor.style.top = e.clientY + 'px';
  document.getElementById('layer').append(anchor);
  const g = n => `<span class="mi-glyph">${icon(n, 15, 1.6)}</span>`, root = ch.s.root, decimals = ch.decimals;
  const el = openPopover(anchor, (menu, close) => {
    menu.style.width = '264px';
    const add = (label, ic, fn, more = {}) => item(menu, { label, ic: g(ic), onClick: () => { close(); fn(); }, ...more });
    sec(menu, symbolName(root) + (level != null ? ' · ' + fmtPrice(level, decimals) : ''));
    if (level != null) add(`Copy price ${fmtPrice(level, decimals)}`, 'list', () => copyText(fmtPrice(level, decimals)));
    if (!app.readOnly) {
      if (level != null) {
        add('Alert me when price crosses', 'bell', () => { if (app.alerts.create({ root, level, decimals })) toast(`Alert set: <b>${escapeHTML(symbolName(root))}</b> crosses ${fmtPrice(level, decimals)}`, 2500); });
        add('Alert with options…', 'sliders-horizontal', () => app.alerts.openForm(ch, level));
      }
      const id = cashStockId(root), stock = isStockId(id), starred = stock && cashStockPins(hub.pins).includes(id);
      const watch = add(starred ? 'Remove from watchlist' : 'Add to watchlist', starred ? 'star-off' : 'list-plus', () => {
        const now = new Set(cashStockPins(hub.pins)); starred ? now.delete(id) : now.add(id); hub.pin([...now]);
        toast(`${escapeHTML(symbolName(root))} ${starred ? 'removed from' : 'added to'} your pinned stocks`, 2000);
      }, { disabled: !stock });
      if (!stock) watch.title = 'The watchlist holds NSE cash stocks';
    }
    sep(menu); sec(menu, 'Grid');
    const row = document.createElement('div'); row.className = 'menu-seg'; row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Grid lines'); menu.append(row);
    for (const [mode, label] of GRID_MODES) {
      const b = document.createElement('button'), on = gridMode(ch.s) === mode; b.textContent = { none: 'None', h: 'Horizontal', v: 'Vertical', both: 'Both' }[mode]; b.title = label;
      b.className = on ? 'on' : ''; b.setAttribute('aria-pressed', String(on)); b.onclick = () => { close(); setGridMode(ch, mode); }; row.append(b);
    }
    if (!app.readOnly) {
      const drawings = ch.drawings.items.length, inds = ch.inds.list.length, studies = Object.keys(STUDY).filter(id => ch.studyOn(id)).length;
      if (drawings || inds || studies) sep(menu);
      if (drawings) add(`Remove ${countLabel(drawings, 'drawing')}`, 'trash-2', () => { ch.drawings.clearAll(); const step = app.undo.at(-1); undoToast(`Removed ${countLabel(drawings, 'drawing')}.`, () => { if (app.undo.at(-1) === step) app.undoDrawing(); else toast('Use Undo in the status bar to step back to it.', 3000); }); });
      if (inds && app.charts.length > 1) add(`Copy ${countLabel(inds, 'indicator')} to the other charts`, 'list-plus', () => copyToOtherCharts(app, ch, ch.inds.list));
      if (inds) add(`Remove ${countLabel(inds, 'indicator')}`, 'trash-2', () => removeIndicators(app, ch));
      if (studies) add(`Remove ${countLabel(studies, 'order-flow study', 'order-flow studies')}`, 'trash-2', () => removeStudies(app, ch));
    }
    sep(menu);
    add('Reset view', 'rotate-ccw', () => ch.resetView());
    if (!app.readOnly) add('Chart settings…', 'settings', () => app.openChartSettings());
  }, { onClose: () => anchor.remove() });
  el?.querySelector('.mi')?.focus({ preventScroll: true });
}
