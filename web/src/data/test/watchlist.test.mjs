import test from 'node:test';
import assert from 'node:assert/strict';
import {watchlistRows,autoRowTicks,migrateWatchlist,stockChartDefaults,saveSymbolPreset,stockUrl,cashStockId,cashStockPins,cashWatchlistControls,watchlistEmpty} from '../watchlist.js';
import {projectResponse,projectFrame} from '../volume-display.js';
import {registerSymbolMeta,sessionStart,barTime} from '../../util.js';
const rows=[
{id:'EQ:M&M',kind:'EQ',underlying:'M&M',name:'Mahindra',ltp:100,chgPct:2,dayVolume:1000,dayDelta:15},
{id:'EQ:BAJAJ-AUTO',kind:'EQ',underlying:'BAJAJ-AUTO',name:'Bajaj Auto',ltp:200,chgPct:-1,dayVolume:2000,dayDelta:-10},
{id:'FUT:M&M',kind:'FUT',underlying:'M&M',name:'Mahindra Futures',ltp:101,chgPct:3,dayVolume:10},
{id:'EQ:SBIN',kind:'EQ',underlying:'SBIN',name:'State Bank',ltp:null,chgPct:null,dayVolume:null}];
test('cash watchlist searches company names, filters pins/movers and sorts nulls last',()=>{
 assert.deepEqual(watchlistRows(rows,{search:'mahindra'}).map(r=>r.id),['EQ:M&M']);
 assert.deepEqual(watchlistRows(rows,{filter:'Pinned',pins:['EQ:M&M']}).map(r=>r.id),['EQ:M&M']);
 assert.equal(watchlistRows(rows,{filter:'Gainers'}).length,1);assert.equal(watchlistRows(rows,{filter:'Losers'})[0].id,'EQ:BAJAJ-AUTO');
 assert.deepEqual(watchlistRows(rows,{sort:'ltp',direction:-1}).map(r=>r.id),['EQ:BAJAJ-AUTO','EQ:M&M','EQ:SBIN']);
 assert.equal(watchlistRows(rows,{filter:'Most active'})[0].id,'EQ:BAJAJ-AUTO');
});
test('cash-only filtering survives stale FUT settings and mislabeled server rows',()=>{
 const incoming=[...rows,{id:'FUT:SBIN',kind:'EQ',underlying:'SBIN',name:'Future mislabeled as cash'},{id:'NIFTY',kind:'FUT',underlying:'NIFTY'}];
 assert.deepEqual(watchlistRows(incoming,{kind:'FUT'}).map(r=>r.id),['EQ:BAJAJ-AUTO','EQ:M&M','EQ:SBIN']);
 assert.deepEqual(watchlistRows(incoming,{kind:'FUT',filter:'Pinned',pins:['FUT:M&M']}).map(r=>r.id),['EQ:M&M']);
});
test('legacy controls and pins migrate to cash without losing stock selections',()=>{
 const saved={kind:'FUT',search:'Bank',filter:'Pinned',sort:'ltp',direction:-1};
 assert.deepEqual(cashWatchlistControls(saved),{...saved,kind:'EQ'});
 assert.equal(saved.kind,'FUT');
 assert.deepEqual(cashStockPins(['FUT:M&M','EQ:M&M','FUT:BAJAJ-AUTO','EQ:SBIN',null,'FUT:','NIFTY']),['EQ:M&M','EQ:BAJAJ-AUTO','EQ:SBIN']);
 assert.equal(cashStockId('FUT:M&M'),'EQ:M&M');
 assert.equal(cashStockId('NIFTY'),'NIFTY');
 assert.equal(cashStockId('NIFTYV6'),'NIFTYV6');
 assert.equal(cashWatchlistControls({kind:'FUT',sort:'depthLevels',filter:'Unknown',search:null}).sort,'underlying');
 assert.equal(cashWatchlistControls({filter:'Most active',sort:'underlying',direction:1}).sort,'dayVolume');
 assert.equal(cashWatchlistControls({filter:'Most active'}).direction,-1);
});
test('stock URLs encode cash symbols and preserve the separate Nifty futures chart',()=>{
 for(const id of ['EQ:M&M','EQ:BAJAJ-AUTO','NIFTY'])assert.equal(new URL(stockUrl(id),'http://localhost').searchParams.get('symbol'),id);
 assert.equal(new URL(stockUrl('FUT:BAJAJ-AUTO'),'http://localhost').searchParams.get('symbol'),'EQ:BAJAJ-AUTO');
 assert.match(stockUrl('EQ:M&M'),/M%26M/);
});
test('empty cash stock states distinguish loading, unavailable data and filters',()=>{
 assert.match(watchlistEmpty({loading:true}).title,/Loading/);
 assert.match(watchlistEmpty({error:true}).title,/unavailable/);
 assert.match(watchlistEmpty({auth:'expired'}).detail,/token has expired/);
 assert.match(watchlistEmpty({total:218,search:'missing'}).title,/No matching/);
 assert.match(watchlistEmpty({total:218,filter:'Pinned'}).title,/No pinned/);
 assert.match(watchlistEmpty({total:218,filter:'Gainers'}).title,/filter/);
 // Cached stock metadata makes this a filtered-empty state even if the REST
 // refresh failed; connection failure must not erase available stocks.
 assert.match(watchlistEmpty({total:218,error:true,search:'missing'}).title,/No matching/);
});
test('cash stock watchlist volume remains raw shares regardless of lot metadata',()=>{
 const stock={...rows[0],lotSize:700,dayVolume:3500};
 const result=watchlistRows([stock],{filter:'Most active'})[0];
 assert.strictEqual(result,stock);assert.equal(result.dayVolume,3500);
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
