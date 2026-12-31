// The Panels menu, built from the registry, and the panels pinned to the top bar.
import { icon } from '../../icons.js';
import { openPopover, sec, sep, item } from '../popover.js';
import { registerPanel, panelEntry, groupedEntries } from './panel-registry.js';
import './panel-dock.js'; // registers the panels of ui/panels.js

const place = (id, more) => { const e = panelEntry(id); if (e) registerPanel({ ...e, ...more }); };
place('book', { group: 'Order flow', keywords: 'book depth level' });
registerPanel({ id: 'dom', title: 'DOM ladder', icon: 'rows-3', group: 'Order flow', keywords: 'depth', on: app => app.state.panels.includes('book') && app.dock.get('book')?.mode === 'dom', run: app => app.openPanel('book', 'dom') });
for (const [id, title, keywords] of [
  ['mbo', 'Order flow marks', 'icebergs sweeps absorption joined orders'],
  ['mboTools', 'Order book marks', 'strong levels filtered depth stop runs large orders'],
]) registerPanel({ id, title, icon: 'layers', group: 'Order flow', keywords,
  blocked: app => app.replay?.active ? 'Close replay to change live marks' : null,
  run: app => app.active?.[id]?.openSettings() });
place('tape', { group: 'Order flow', keywords: 'time and sales trades prints' });
place('big', { group: 'Order flow', keywords: 'large' });
place('watchlist', { group: 'Market', keywords: 'stocks symbols nse' });
place('holidays', { group: 'Market', keywords: 'calendar closed' });
const study = (id, title, ic, key) => registerPanel({ id: 'study-' + id, title, icon: ic, group: 'Tools', kbd: ['⌥', '⇧', key], on: app => app.active?.studyVis(id), run: app => { app.active.setStudy(id, !app.active.studyVis(id)); app.renderTicker(); } });
study('heatmap', 'Heatmap', 'flame', 'H'); study('footprint', 'Volume Footprint', 'layers', 'F');
place('objects', { group: 'Tools', keywords: 'drawings layers' });
place('alerts', { group: 'Yours', kbd: ['⌥', 'A'] });

const isOn = (app, e) => { try { return e.run ? !!e.on?.(app) : app.state.panels.includes(e.id); } catch { return false; } };
const blocked = (app, e) => { try { return e.blocked?.(app) || null; } catch { return null; } };
const pins = state => Array.isArray(state.pinnedPanels) ? state.pinnedPanels.filter(id => typeof id === 'string') : [];
function run(app, e) {
  if (blocked(app, e)) return;
  if (e.run) e.run(app); else if (e.id === 'book' && app.dock.get('book')?.mode === 'dom') app.openPanel('book', 'book'); else app.togglePanel(e.id);
  renderPins(app);
}
export function togglePin(state, id) { const now = pins(state); state.pinnedPanels = now.includes(id) ? now.filter(x => x !== id) : [...now, id]; }

export function openPanelsMenu(app, anchor) {
  openPopover(anchor, (el, close) => {
    el.classList.add('panels', 'panels-menu');
    const find = document.createElement('input'); find.type = 'search'; find.className = 'menu-find'; find.placeholder = 'Search panels'; find.setAttribute('aria-label', 'Search panels');
    const grid = document.createElement('div'); grid.className = 'menu-grid'; el.append(find, grid);
    const draw = () => {
      grid.replaceChildren(); const cols = [0, 1].map(() => { const d = document.createElement('div'); grid.append(d); return { d, n: 0 }; });
      for (const g of groupedEntries(find.value)) {
        const col = cols[0].n <= cols[1].n ? cols[0] : cols[1]; col.n += g.items.length + 1;
        sec(col.d, g.name);
        for (const e of g.items) {
          const why = blocked(app, e), pinned = pins(app.state).includes(e.id);
          const row = document.createElement('div'); row.className = 'panel-row'; col.d.append(row);
          const b = item(row, { label: '', ic: `<span class="mi-glyph">${icon(e.icon, 16, 1.6)}</span>`, sel: isOn(app, e), kbd: e.kbd, disabled: !!why, onClick: () => { close(); run(app, e); } });
          b.querySelector('.grow').textContent = e.title; if (why) b.title = why;
          const p = document.createElement('button'); p.className = 'panel-pin' + (pinned ? ' on' : ''); p.innerHTML = icon('pin', 13, 1.7);
          p.setAttribute('aria-pressed', String(pinned)); p.setAttribute('aria-label', `${pinned ? 'Unpin' : 'Pin'} ${e.title} ${pinned ? 'from' : 'to'} the top bar`); p.title = pinned ? 'Unpin from the top bar' : 'Pin to the top bar';
          p.onclick = () => { togglePin(app.state, e.id); app.save(); renderPins(app); draw(); };
          row.append(p);
        }
      }
      if (!grid.querySelector('.panel-row')) grid.innerHTML = '<div class="menu-note">No panel matches.</div>';
    };
    find.oninput = draw; draw();
    sep(el);
    item(el, { label: 'Hide panels', ic: `<span class="mi-glyph">${icon('panels-top-left', 16, 1.6)}</span>`, disabled: !app.dock.known(app.state.panels).length, onClick: () => { close(); app.hidePanels(); } });
  }, { align: 'right' });
}

export function renderPins(app) {
  const host = document.querySelector('#tickerbar .tk-pins'); if (!host) return;
  const list = pins(app.state).map(panelEntry).filter(Boolean), key = list.map(e => e.id).join();
  if (host.dataset.key !== key) { // rebuilt only when the pins change, so a click is never lost
    host.dataset.key = key; host.replaceChildren();
    for (const e of list) {
      const b = document.createElement('button'); b.className = 'tk-pin'; b.dataset.tip = e.title; b.setAttribute('aria-label', e.title); b.innerHTML = icon(e.icon, 13, 1.7);
      b.onclick = () => run(app, e); host.append(b);
    }
  }
  list.forEach((e, i) => { host.children[i].classList.toggle('on', isOn(app, e)); });
}
