import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateUnifiedMarkets } from './unified-markets.js';
test('unified migration keeps Nifty futures and settings, converts stock futures to cash, adds index once',()=>{
  const state={ws:1,workspaces:[{id:1,name:'Nifty',charts:[{root:'NIFTY',tf:60}]},{id:2,name:'My stocks',charts:[{root:'FUT:SBIN',tf:900,indicators:[{id:'ema'}]}]}]};
  migrateUnifiedMarkets(state,{root:'NQ',volume:true,bubbles:true});
  assert.equal(state.workspaces[0].name,'Nifty Futures');assert.equal(state.workspaces[0].charts[0].root,'NIFTY');
  assert.equal(state.workspaces[1].charts[0].root,'EQ:SBIN');assert.equal(state.workspaces[1].charts[0].tf,900);assert.equal(state.ws,1);
  assert.equal(state.workspaces[2].charts[0].root,'NIFTY_SPOT');assert.equal(state.workspaces[2].charts[0].volume,false);
  migrateUnifiedMarkets(state,{});assert.equal(state.workspaces.length,3);
});
