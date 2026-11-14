import { cashStockId } from './watchlist.js';
import { createChartSettings } from './chart-settings.js';

export function migrateUnifiedMarkets(state, defaults) {
  for (const workspace of state.workspaces || []) {
    for (const chart of workspace.charts || []) {
      chart.root = cashStockId(chart.root);
      if (chart.symbolPresets) {
        const next = {};
        for (const [key,value] of Object.entries(chart.symbolPresets)) next[cashStockId(key)] = value;
        chart.symbolPresets = next;
      }
    }
    if (workspace.name === 'Nifty' && workspace.charts?.some(c => c.root === 'NIFTY')) workspace.name = 'Nifty Futures';
  }
  if (!state.unifiedMarketsVersion) {
    if (!state.workspaces.some(w => w.charts.some(c => c.root === 'NIFTY_SPOT'))) {
      state.workspaces.push({ id:Math.max(0,...state.workspaces.map(w=>w.id))+1, name:'Nifty Index', layout:'l1', active:0,
        charts:[createChartSettings(defaults,{root:'NIFTY_SPOT',tf:300,volume:false,bubbles:false,svp:false})] });
    }
    state.unifiedMarketsVersion = 1;
  }
  return state;
}

// Unsupported layouts remain recoverable; supported slots keep their drawing identities.
export function migrateNseMarkets(state, defaults, scope = 'all') {
  if (scope !== 'nse') return state;
  const supported = root => root === 'NIFTY' || root === 'NIFTY_SPOT' || /^EQ:[^\s:]+$/.test(root || '');
  const activeId = state.workspaces[state.ws || 0]?.id;
  const kept = [];
  for (const workspace of state.workspaces) {
    const charts = workspace.charts || [];
    if (charts.some(chart => !supported(chart.root))) {
      state.archivedMarketWorkspaces ||= [];
      const snapshot = structuredClone(workspace);
      if (!state.archivedMarketWorkspaces.some(old => JSON.stringify(old) === JSON.stringify(snapshot))) state.archivedMarketWorkspaces.push(snapshot);
    }
    if (!charts.some(chart => supported(chart.root))) continue;
    workspace.charts = charts.map(chart => supported(chart.root) ? chart : createChartSettings(defaults, { root: 'NIFTY' }));
    kept.push(workspace);
  }
  state.workspaces = kept;
  for (const [root, name] of [['NIFTY', 'Nifty Futures'], ['NIFTY_SPOT', 'Nifty Index']]) {
    if (kept.some(workspace => workspace.charts.some(chart => chart.root === root))) continue;
    const allIds = [...kept, ...(state.archivedMarketWorkspaces || [])].map(workspace => workspace.id);
    kept.push({ id: Math.max(0, ...allIds) + 1, name, layout: 'l1', active: 0,
      charts: [createChartSettings(defaults, { root, tf: 300, ...(root === 'NIFTY_SPOT' ? { volume: false, bubbles: false, svp: false } : {}) })] });
  }
  state.ws = Math.max(0, kept.findIndex(workspace => workspace.id === activeId));
  state.panels = [...new Set([...(state.panels || []), 'watchlist'])];
  return state;
}
