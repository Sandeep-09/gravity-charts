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
