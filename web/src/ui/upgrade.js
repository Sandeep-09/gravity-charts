import { openAppThemeEditor } from './themes/index.js';
import { createMboSource } from '../data/mbo-tools.js';
import { hub } from '../data/hub.js';
import { isStockId } from '../data/watchlist.js';
import { MBO_CLASSES, MBO_DEFS } from './mbo-panels/index.js';
import { registerPanel } from './layouts/panel-registry.js';
import { layoutId, layoutLabel, GRID_MAX } from './layouts/grid.js';
import { MarketPanel } from './market/index.js';
import { mountSessionsStrip } from './sessions/index.js';
import { TOOL_GROUPS } from '../chart/drawings.js';
import { loadRegistry, registry, registrySource } from '../chart/indicators.js';
import { STUDIES, studyTitle } from '../chart/studies.js';
import { closePopover } from './popover.js';
import {
  ShortcutManager, DEFAULT_SHORTCUTS, CommandSearch, RecentCommands,
  openCommandPalette, openShortcutsDialog,
} from './command/index.js';
import {
  openIndicatorBrowser as showBrowser, IndicatorFavourites, IndicatorTemplates,
  checkIndicatorAvailability,
} from './indicator-browser/index.js';

const LAYOUTS = Array.from({length: GRID_MAX ** 2}, (_, i) => {
  const id = layoutId(Math.floor(i / GRID_MAX) + 1, i % GRID_MAX + 1);
  return { id, label: layoutLabel(id) };
});

export function setupUpgrade(app) {
    registerPanel({ id: 'themeEditor', title: 'Theme studio', group: 'Tools', icon: 'settings', run: () => openAppThemeEditor(app) });
    app.mboSource = createMboSource();
    for (const [id, def] of Object.entries(MBO_DEFS)) {
      registerPanel({ id, title: def.title, icon: def.ic, group: 'Order flow', create: dock => new MBO_CLASSES[id](dock) });
    }
    registerPanel({ id: 'market', title: 'Market', icon: 'layout-grid', group: 'Market', create: dock => new MarketPanel(dock, { hub }) });
    const summary = document.querySelector('#statusbar [data-k=sess]');
    if (summary) {
      const strip = document.createElement('span');
      strip.className = 'sb-item sb-hide-sm';
      summary.after(strip);
      app.sessionsStrip = mountSessionsStrip(strip, {
        app, getSymbolMeta: () => app.active?.sym?.meta || null,
        getMarketStatus: () => hub.status, getDisplayTz: () => app.tz,
      });
      summary.hidden = true;
      summary.style.display = 'none';
    }
    app.indFavs = new IndicatorFavourites();
    app.indTemplates = new IndicatorTemplates();
    app.shortcuts = new ShortcutManager({
      isBlocked: () => !app.active || app.readOnly || !!document.querySelector('.backdrop'),
    });
    app.commandSearch = new CommandSearch({
      recents: new RecentCommands(),
      shortcuts: app.shortcuts,
      providers: {
        symbols: () => [...hub.symbols.values()].map(m => ({
          id: m.root,
          title: `${m.root} · ${m.name || m.symbol || m.root}`,
          subtitle: `${m.exchange || ''}${m.kind ? ' · ' + m.kind : ''}`,
          keywords: [m.symbol, m.exchange, m.name].filter(Boolean),
          run: () => (isStockId(m.root) ? app.openStock(m.root) : (app.active.setSymbol(m.root), app.renderTicker(), app.dock.sync(app.state.panels, m.root), app.renderTabs())),
        })),
        indicators: () => {
          const meta = hub.meta(app.active?.s.root) || app.active?.sym?.meta;
          return [
            ...STUDIES.map(st => {
              const avail = checkIndicatorAvailability({ ...st, isStudy: true }, meta);
              return { id: 'study:' + st.id, title: studyTitle(st, app.active?.s.root), subtitle: 'Order Flow · Built in', badge: avail.badge, disabled: !avail.available, disabledReason: avail.reason, run: () => { app.active.setStudy(st.id, !app.active.studyOn(st.id)); app.renderTicker(); } };
            }),
            ...Object.values(registry()).map(def => {
              const avail = checkIndicatorAvailability(def, meta);
              return { id: def.id, title: def.title, subtitle: `${def.group || ''} · ${def.position === 'pane' ? 'Own pane' : 'On price'}`, keywords: [def.group, ...(def.needs || [])].filter(Boolean), badge: avail.badge, disabled: !avail.available, disabledReason: avail.reason, run: () => { app.active.inds.add(def.id); app.renderTicker(); } };
            }),
          ];
        },
        tools: () => TOOL_GROUPS.flatMap(g => g.tools.map(t => ({
          id: t.id, title: t.name, subtitle: `Drawing tool · ${g.name}`, keywords: [g.name, t.id],
          shortcutId: ['trend', 'hline', 'ray', 'rect', 'text'].includes(t.id) ? `tool.${t.id}` : null,
          run: () => app.setTool(t.id),
        }))),
        layouts: () => LAYOUTS.map(l => ({
          id: l.id, title: l.label, subtitle: 'Chart layout', badge: app.ws.layout === l.id ? 'Current' : '',
          run: () => app.setLayout(l.id),
        })),
        settings: () => [
          { id: 'theme.toggle', title: app.state.theme === 'dark' ? 'Switch to Light theme' : 'Switch to Dark theme', subtitle: 'Appearance', keywords: ['dark', 'light', 'theme'], run: () => app.setTheme(app.state.theme === 'dark' ? 'light' : 'dark') },
          { id: 'opt.grid', title: app.active?.s.grid ? 'Hide grid lines' : 'Show grid lines', subtitle: 'Chart', run: () => app.active?.setOpt('grid', !app.active.s.grid) },
          { id: 'opt.log', title: app.active?.s.log ? 'Disable log scale' : 'Enable log scale', subtitle: 'Price axis', run: () => { app.active?.setOpt('log', !app.active.s.log); app.decorateChart(app.active); } },
          { id: 'indicators.open', title: 'Open Indicator Browser', subtitle: 'Guides, previews, favourites & templates', shortcutId: 'indicators.open', run: () => openIndicatorBrowser(app) },
          { id: 'shortcuts.open', title: 'Edit Keyboard Shortcuts', subtitle: 'Rebind keys, conflicts & reset', shortcutId: 'shortcuts.open', run: () => openShortcutsDialog(app.shortcuts) },
        ],
      },
    });
    const scHandlers = {
      'command.open': () => openCommandPalette({ search: app.commandSearch, shortcuts: app.shortcuts, toggle: true }),
      'symbol.search': () => app.openSymbolDialog(),
      'indicators.open': () => openIndicatorBrowser(app),
      'shortcuts.open': () => openShortcutsDialog(app.shortcuts),
      'drawing.undo': () => app.undoDrawing(),
      'drawing.redo': () => app.redoDrawing(),
      'drawing.delete': () => app.active?.drawings.deleteSelected(),
      'tool.cursor': () => { closePopover(); app.active?.drawings.cancel(); app.active?.drawings.select(null); app.setTool('cursor'); },
      'tool.trend': () => app.setTool('trend'),
      'tool.hline': () => app.setTool('hline'),
      'tool.ray': () => app.setTool('ray'),
      'tool.rect': () => app.setTool('rect'),
      'tool.text': () => app.setTool('text'),
      'study.heatmap': () => { app.active?.setStudy('heatmap', !app.active.studyVis('heatmap')); app.renderTicker(); },
      'study.footprint': () => { app.active?.setStudy('footprint', !app.active.studyVis('footprint')); app.renderTicker(); },
      'panel.alerts': () => app.alerts.openForm(app.active),
      'chart.zoomIn': () => app.active?.zoomAt(app.active.lastInView() ? app.active.plotW : app.active.plotW / 2, 1.1),
      'chart.zoomOut': () => app.active?.zoomAt(app.active.lastInView() ? app.active.plotW : app.active.plotW / 2, 1 / 1.1),
      'chart.panLeft': () => app.active?.pan(app.active.spacing),
      'chart.panRight': () => app.active?.pan(-app.active.spacing),
    };
    app.shortcuts.registerMany(DEFAULT_SHORTCUTS.map(d => ({ ...d, run: scHandlers[d.id] })));
    app.shortcuts.attach(document);

    for (const [id, title] of [['command.open', 'Command search'], ['indicators.open', 'Indicator browser'], ['shortcuts.open', 'Keyboard shortcuts']]) {
      registerPanel({ id, title, group: 'Tools', icon: 'list', run: scHandlers[id] });
    }
}

export async function openIndicatorBrowser(app) {
    // Even a cached registry yields until Command Search closes and restores focus.
    await loadRegistry();
    const ch = app.active;
    showBrowser({
      indicators: registry(),
      libraryMissing: registrySource() === 'missing',
      studyOptions: id => app.studyOptions(ch, id),
      onApplyStudy: (id, values) => {
        app.applyStudy(ch, id, values);
        app.renderTicker();
      },
      studies: STUDIES,
      symbolMeta: hub.meta(ch.s.root) || ch.sym.meta,
      favourites: app.indFavs,
      templates: app.indTemplates,
      getActiveState: () => ({
        indicators: ch.inds.list.map(i => ({ id: i.id, uid: i.uid, inputs: i.inputs, tfs: i.tfs })),
        studies: STUDIES.filter(st => ch.studyOn(st.id)).map(st => st.id),
        counted: ch.inds.counted(),
      }),
      getChartContext: () => ({ bars: ch.bars, tick: ch.tick, symbol: ch.sym.meta.symbol || ch.s.root, trades: ch.sym.tape, chartTf: ch.s.tf }),
      onAdd: (entry, settings) => {
        if (entry.isStudy) ch.setStudy(entry.id, true, settings?.inputs, settings?.tfs);
        else ch.inds.add(entry.id, settings?.inputs, true, false, { tfs: settings?.tfs });
        app.renderTicker();
      },
      onRemove: entry => {
        if (entry.isStudy) ch.setStudy(entry.id, false);
        else { const hit = ch.inds.list.findLast(i => i.id === entry.id); if (hit) ch.inds.remove(hit.uid); }
        app.renderTicker();
      },
      onApplyTemplate: (_tpl, { availableIndicators, availableStudies }) => {
        for (const s of availableStudies) ch.setStudy(s.id, true, s.inputs, s.tfs);
        for (const i of availableIndicators) ch.inds.add(i.id, i.inputs, true, false, { tfs: i.tfs });
        app.renderTicker();
      },
    });
  }
