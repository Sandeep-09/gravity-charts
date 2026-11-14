import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateUnifiedMarkets, migrateNseMarkets } from './unified-markets.js';
test('unified migration keeps Nifty futures and settings, converts stock futures to cash, adds index once',()=>{
  const state={ws:1,workspaces:[{id:1,name:'Nifty',charts:[{root:'NIFTY',tf:60}]},{id:2,name:'My stocks',charts:[{root:'FUT:SBIN',tf:900,indicators:[{id:'ema'}]}]}]};
  migrateUnifiedMarkets(state,{root:'NQ',volume:true,bubbles:true});
  assert.equal(state.workspaces[0].name,'Nifty Futures');assert.equal(state.workspaces[0].charts[0].root,'NIFTY');
  assert.equal(state.workspaces[1].charts[0].root,'EQ:SBIN');assert.equal(state.workspaces[1].charts[0].tf,900);assert.equal(state.ws,1);
  assert.equal(state.workspaces[2].charts[0].root,'NIFTY_SPOT');assert.equal(state.workspaces[2].charts[0].volume,false);
  migrateUnifiedMarkets(state,{});assert.equal(state.workspaces.length,3);
});

test('NSE installation archives CME layouts and preserves the selected stock chart and drawings', () => {
  const stock = { root: 'EQ:SBIN', tf: 900, indicators: [{ id: 'ema', inputs: { length: 34 } }], drawingSlot: '2:0' };
  const state = { ws: 1, workspaces: [
    { id: 1, name: 'Nasdaq', charts: [{ root: 'NQ', tf: 60 }] },
    { id: 2, name: 'Stocks', charts: [stock] },
  ], panels: ['objects'] };
  migrateNseMarkets(state, { root: 'NIFTY' }, 'nse');
  assert.equal(state.workspaces[state.ws].id, 2);
  assert.deepEqual(state.workspaces[0].charts[0], stock);
  assert.equal(state.archivedMarketWorkspaces[0].charts[0].root, 'NQ');
  assert.deepEqual(state.workspaces.flatMap(w => w.charts.map(c => c.root)), ['EQ:SBIN', 'NIFTY', 'NIFTY_SPOT']);
  assert.deepEqual(state.panels, ['objects', 'watchlist']);
  const after = structuredClone(state);
  migrateNseMarkets(state, {}, 'nse');
  assert.deepEqual(state, after);
});

test('NSE installation keeps supported positions in mixed chart layouts and leaves the archive intact', () => {
  const mixed = { id: 7, name: 'Mixed', layout: 'l2', active: 1, charts: [{ root: 'GC', tf: 60 }, { root: 'NIFTY', tf: 900 }] };
  const original = structuredClone(mixed);
  const state = { ws: 0, workspaces: [mixed] };
  migrateNseMarkets(state, {}, 'nse');
  assert.deepEqual(state.archivedMarketWorkspaces, [original]);
  assert.equal(state.workspaces[0].active, 1);
  assert.deepEqual(state.workspaces[0].charts[1], original.charts[1]);
  assert.equal(state.workspaces[0].charts[0].root, 'NIFTY');
});

test('mixed-market deployments retain their existing CME workspaces', () => {
  const state = { ws: 0, workspaces: [{ id: 1, charts: [{ root: 'NQ' }] }] };
  const original = structuredClone(state);
  migrateNseMarkets(state, {}, 'all');
  assert.deepEqual(state, original);
});
