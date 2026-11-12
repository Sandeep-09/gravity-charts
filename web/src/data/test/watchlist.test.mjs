import test from 'node:test';
import assert from 'node:assert/strict';
import {watchlistRows,autoRowTicks,migrateWatchlist,stockChartDefaults,saveSymbolPreset,stockUrl} from '../watchlist.js';
import {projectResponse,projectFrame} from '../volume-display.js';
import {registerSymbolMeta,sessionStart,barTime} from '../../util.js';
const rows=[
{id:'EQ:M&M',kind:'EQ',underlying:'M&M',name:'Mahindra',ltp:100,chgPct:2,dayVolume:1000,dayDelta:15},
{id:'EQ:BAJAJ-AUTO',kind:'EQ',underlying:'BAJAJ-AUTO',name:'Bajaj Auto',ltp:200,chgPct:-1,dayVolume:2000,dayDelta:-10},
{id:'FUT:M&M',kind:'FUT',underlying:'M&M',name:'Mahindra Futures',ltp:101,chgPct:3,dayVolume:10},
{id:'EQ:SBIN',kind:'EQ',underlying:'SBIN',name:'State Bank',ltp:null,chgPct:null,dayVolume:null}];
test('watchlist searches company names, filters kinds/pins/movers and sorts nulls last',()=>{
 assert.deepEqual(watchlistRows(rows,{search:'mahindra'}).map(r=>r.id),['EQ:M&M']);
 assert.deepEqual(watchlistRows(rows,{filter:'Pinned',pins:['EQ:M&M']}).map(r=>r.id),['EQ:M&M']);
 assert.equal(watchlistRows(rows,{filter:'Gainers'}).length,1);assert.equal(watchlistRows(rows,{filter:'Losers'})[0].id,'EQ:BAJAJ-AUTO');
 assert.deepEqual(watchlistRows(rows,{sort:'ltp',direction:-1}).map(r=>r.id),['EQ:BAJAJ-AUTO','EQ:M&M','EQ:SBIN']);
 assert.equal(watchlistRows(rows,{filter:'Most active'})[0].id,'EQ:BAJAJ-AUTO');assert.equal(watchlistRows(rows,{kind:'FUT'})[0].id,'FUT:M&M');
});
test('URL encoding preserves ampersand and hyphen symbols',()=>{
 for(const id of ['EQ:M&M','FUT:BAJAJ-AUTO'])assert.equal(new URL(stockUrl(id),'http://localhost').searchParams.get('symbol'),id);
 assert.match(stockUrl('EQ:M&M'),/M%26M/);
});
test('stocks keep raw shares/lots in REST and live volume projection; Nifty stays /10',()=>{
 const bars={symbol:'EQ:M&M',bars:[{v:100,bv:70,sv:30,fp:[[200,30,70]]}]};assert.strictEqual(projectResponse('bars',bars),bars);
 const frame={ch:'trades',symbol:'FUT:BAJAJ-AUTO',data:[[1,100,5,1]]};assert.strictEqual(projectFrame(frame),frame);
 const nifty=projectResponse('bars',{symbol:'NIFTYV6',bars:[{v:10,bv:5,sv:5,fp:[]}]});assert.equal(nifty.bars[0].v,65);
});
test('auto rows target 0.05 percent, round to ticks, minimum one',()=>{
 assert.equal(autoRowTicks(3000,.1),15);assert.equal(autoRowTicks(200,.05),2);assert.equal(autoRowTicks(10,1),1);assert.equal(autoRowTicks(null,.05),1);
});
test('watchlist layout migration is idempotent and preserves workspaces, drawings and Nifty preset',()=>{
 const state={panels:['book'],workspaces:[{id:7,charts:[{root:'NIFTY',tf:300,studyInputs:{footprint:{rowTicks:25}},drawings:[{x:1}]}]}],niftyComparisonVersion:2};
 const before=structuredClone(state.workspaces);migrateWatchlist(state);migrateWatchlist(state);
 assert.deepEqual(state.panels,['book','watchlist']);assert.deepEqual(state.workspaces,before);assert.equal(state.niftyComparisonVersion,2);
 state.panels=[];migrateWatchlist(state);assert.deepEqual(state.panels,[]);
});
test('stock defaults include footprint, captured stats, CVD/profile/bubbles; user overrides restore',()=>{
 const s={root:'EQ:M&M',indicators:[]},meta={id:'EQ:M&M',tick:.05};stockChartDefaults(s,meta,200);
 assert.equal(s.tf,300);assert.equal(s.studyInputs.footprint.rowTicks,2);assert.ok(s.cvd&&s.svp&&s.bubbles);assert.equal(s.indicators[0].id,'barstats');
 s.tf=900;s.studyInputs.footprint.rowTicks=9;saveSymbolPreset(s);s.tf=300;stockChartDefaults(s,meta,200);
 assert.equal(s.tf,900);assert.equal(s.studyInputs.footprint.rowTicks,9);
});
test('NSE metadata anchors stock bar/session helpers at 09:15 IST',()=>{
 registerSymbolMeta({root:'EQ:M&M',provider:'Dhan',tz:'Asia/Kolkata'});
 const t=Date.parse('2026-10-26T10:22:00+05:30');assert.equal(sessionStart(t,'EQ:M&M'),Date.parse('2026-10-26T09:15:00+05:30'));
 assert.equal(barTime(t,3600,'EQ:M&M'),Date.parse('2026-10-26T10:15:00+05:30'));
});
