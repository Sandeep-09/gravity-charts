// Opens the new panels in the real app without changing it. What this file patches is what main.js and panels.js
// need as permanent wiring.
import { hub } from '../../src/data/hub.js';
import { applyTheme } from '../../src/chart/theme.js';
import { ReplayEngine, ReplayPanel } from '../../src/ui/replay.js';
import { FootprintPanel } from '../../src/ui/footprint-panel.js';
import { StatsPanel } from '../../src/ui/stats.js';
import { JournalPanel } from '../../src/ui/journal.js';
import { EditorPanel } from '../../src/ui/editor.js';
await import('../../src/main.js');

const PANELS = { replay: ReplayPanel, footprint: FootprintPanel, stats: StatsPanel, journal: JournalPanel, editor: EditorPanel };
const q = new URLSearchParams(location.search), ids = (q.get('panel') || 'replay').split(',');
while (!window.gravity?.active?.series?.ready) await new Promise(r => setTimeout(r, 50));
const app = window.gravity; if (q.get('theme')) { app.state.theme = applyTheme(q.get('theme')); app.active.legend.render(); app.active.invalidate(); }
app.replay = new ReplayEngine(app);

const own = [], open = id => {
  if (!PANELS[id]) { app.togglePanel(id, true); return; }
  const p = new PANELS[id](app.dock); app.dock.panels.set('demo-' + id, p); app.dock.el.append(p.el); p.setRoot(app.active.s.root); own.push(p);
};
const sync = app.dock.sync.bind(app.dock); // keep the demo panels when the app syncs its own
app.dock.sync = (list, root) => { for (const p of own) app.dock.panels.delete('demo-' + p.id); sync(list, root); for (const p of own) { app.dock.panels.set('demo-' + p.id, p); app.dock.el.append(p.el); if (p.root !== root) p.setRoot(root); } app.dock.el.classList.remove('hidden'); };
for (const id of [...app.state.panels]) app.togglePanel(id, false);
app.togglePanel('tape', true); // reach the shared Panel class once to patch where it finds its symbol
const Panel = Object.getPrototypeOf(Object.getPrototypeOf(app.dock.get('tape')));
Panel.setRoot = function (root) { for (const f of this.offs) f(); this.offs = []; this.root = root; this.sym = app.replay.symFor(root) || hub.sym(root); this.bind(); this.schedule(); };
if (!ids.includes('tape')) app.togglePanel('tape', false);
for (const id of ids) open(id);
app.dock.el.classList.remove('hidden'); app.resizeAll(); window.demo = Object.fromEntries(own.map(p => [p.id, p])); window.demoReady = true;
