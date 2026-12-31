import { registerPanel } from './layouts/panel-registry.js';
import { ReplayEngine, ReplayPanel } from './replay.js';
import { userScripts } from './editor/scripts.js';
import { hub } from '../data/hub.js';

function bindPaper(app, overlay) {
  // The chart can be remounted on a layout change. Only a drag on the original surface can modify an order.
  let owner = null;
  function point(ch, e) {
    const r = ch.over.getBoundingClientRect();
    return { x: ch.localX(e.clientX - r.left, !!owner), y: e.clientY - r.top };
  }
  function end(cancel) {
    if (!owner) return;
    const { ch, root } = owner;
    owner = null;
    overlay.onUp(ch, cancel || ch.s.root !== root || app.replay.active || !ch.over.isConnected);
  }
  document.addEventListener('pointerdown', e => {
    if (owner || e.button !== 0 || app.replay.active || app.readOnly) return;
    const ch = app.charts.find(c => c.over === e.target);
    if (!ch || ch.inds.hidesPrice()) return;
    const p = point(ch, e);
    if (ch.zone(p.x, p.y) !== 'plot' || !overlay.onDown(ch, p)) return;
    e.stopPropagation(); e.preventDefault();
    app.setActive(ch);
    if (overlay.drag) {
      owner = { ch, root: ch.s.root, id: e.pointerId };
      ch.over.setPointerCapture(e.pointerId);
    }
  }, true);
  document.addEventListener('pointermove', e => {
    if (owner?.id !== e.pointerId) return;
    e.stopPropagation();
    overlay.onMove(owner.ch, point(owner.ch, e));
  }, true);
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    document.addEventListener(name, e => {
      if (owner?.id !== e.pointerId) return;
      e.stopPropagation(); end(name !== 'pointerup');
    }, true);
  }
  document.addEventListener('keydown', e => { if (owner && e.key === 'Escape') { e.stopPropagation(); end(true); } }, true);
  window.addEventListener('blur', () => end(true));
}

async function paperPanel(dock) {
  const { app } = dock;
  const { mountPaper, PaperPanel } = await import('./paper/index.js');
  if (!app.paper) {
    app.paper = mountPaper({ hub, redraw: () => { for (const chart of app.charts) chart.invalidate(); },
      sound: e => app.alerts?.sound.request(`paper:${e.fill.id}`, e.fill.side === 'sell' ? -1 : 1) });
    bindPaper(app, app.paper.overlay);
  }
  return new PaperPanel(dock);
}

// Call after the indicator registry is ready and before constructing saved charts.
export function installStudyPanels(app) {
  app.replay = new ReplayEngine(app);
  userScripts.start(app);
  const add = (id, title, icon, group, keywords, create) => registerPanel({ id, title, icon, group, keywords, create });
  add('replay', 'Replay', 'rotate-ccw', 'Tools', 'historical practice', d => new ReplayPanel(d));
  add('footprint', 'Bar footprint', 'rows-3', 'Order flow', 'selected bar volume', async d => new (await import('./footprint-panel.js')).FootprintPanel(d));
  add('stats', 'Market stats', 'gauge', 'Market', 'depth volume speed', async d => new (await import('./stats.js')).StatsPanel(d));
  add('journal', 'Journal', 'book-text', 'Yours', 'notes', async d => new (await import('./journal.js')).JournalPanel(d));
  add('editor', 'Scripts', 'code-xml', 'Yours', 'indicator editor strategy tester', async d => new (await import('./editor.js')).EditorPanel(d));
  add('options', 'Options', 'chart-area', 'Market', 'chain exposure volatility', async d => new (await import('./options/panel.js')).OptionsPanel(d));
  if (!app.readOnly) add('paper', 'Paper trading', 'wallet', 'Tools', 'simulation orders', paperPanel);
  add("world-calendar", "World calendar", "globe", "Market", "economy country dividends IPO", async d => new (await import("./world-calendar.js")).CalendarPanel(d, false));
  add("earnings", "Earnings", "chart-column", "Market", "reports actual estimate", async d => new (await import("./world-calendar.js")).CalendarPanel(d, true));
  add('events', 'Events', 'clock', 'Market', 'economic calendar auctions expiry', async d => new (await import('./panel-feeds.js')).FeedPanel(d, 'events'));
  add('news', 'News', 'newspaper', 'Market', 'headlines topics', async d => new (await import('./panel-feeds.js')).FeedPanel(d, 'news'));
}
