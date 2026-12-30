import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTPO, profileValueArea, initialBalance, previousSession } from '../market-profile.js';
import { optionsExposure } from '../options-exposure.js';
import { INDICATORS } from '../index.js';
import { registerSymbolMeta } from '../../util.js';
for (const root of ['EQ:M&M','EQ:SBIN']) registerSymbolMeta({root,provider:'Dhan',tz:'Asia/Kolkata'});

const open=Date.parse('2026-10-23T09:15:00+05:30');
const bar=(minute,l,h=l)=>({t:open+minute*60000,o:l,h,l,c:h,v:100,bv:60,sv:40});
test('TPO counts one opportunity per bracket, independent of volume and duplicate minute rows',()=>{
  const p=buildTPO([bar(0,100,102),bar(1,100,102),bar(30,101,103)],{tick:1,rowTicks:1,symbol:'EQ:M&M'})[0];
  assert.deepEqual(p.rows.map(r=>[r.price,r.count]),[[100,1],[101,2],[102,2],[103,1]]);
  assert.equal(p.brackets,2);assert.equal(p.total,6);assert.equal(p.poc,101);
});
test('TPO does not bridge missing prices or time brackets; excludes cash pre-open and post-close',()=>{
  const p=buildTPO([bar(-1,1),bar(0,100),bar(90,110),bar(375,1000)],{tick:1,rowTicks:1,symbol:'EQ:SBIN'})[0];
  assert.deepEqual(p.rows.map(r=>r.price),[100,110]);assert.equal(p.brackets,2);assert.deepEqual(p.rows[1].letters,[3]);
});
test('TPO session split follows NSE, composite counts separate days independently',()=>{
  const bars=[bar(0,100),{...bar(0,100),t:open+86400000}];
  assert.equal(buildTPO(bars,{tick:1,symbol:'EQ:SBIN'}).length,2);
  assert.equal(buildTPO(bars,{tick:1,symbol:'EQ:SBIN',composite:true})[0].rows[0].count,2);
  const composite=buildTPO([bar(0,100),{...bar(0,200),t:open+86400000}],{tick:1,rowTicks:1,symbol:'EQ:SBIN',composite:true})[0];
  assert.equal(composite.ibHigh,100); // Composite IB belongs to its first session's opening hour.
});
test('TPO row allocation is bounded even for penny ticks and large ranges',()=>{
  const p=buildTPO([bar(0,1,100000)],{tick:.0001,rowTicks:1,symbol:'NQZ6'})[0];assert.ok(p.rows.length<=2050);
});
test('one-row value area expands from midpoint-tied POC and includes both equal neighbors',()=>{
  const va=profileValueArea([{price:1,count:2},{price:2,count:4},{price:3,count:2}],.7,'One row');
  assert.deepEqual(va,{poc:2,val:1,vah:3,total:8});assert.equal(profileValueArea([]),null);
});
test('initial balance develops without future information and freezes after opening hour',()=>{
  const r=initialBalance.compute({bars:[bar(0,100,101),bar(59,99,103),bar(60,1,999)],symbol:'EQ:SBIN',inputs:{minutes:60,extensions:true}});
  assert.deepEqual([...r.plots[0].values],[101,103,103]);assert.deepEqual([...r.plots[1].values],[100,99,99]);
});
test('previous session uses completed observed session, never the developing one',()=>{
  const r=previousSession.compute({bars:[bar(0,100,101),bar(1,99,102),{...bar(0,200),t:open+3*86400000}],symbol:'EQ:SBIN'});
  assert.ok(Number.isNaN(r.plots[0].values[0]));assert.equal(r.plots[0].values[2],102);
});
test('options gamma uses underlying OI quantity once, signed puts, and 1% spot move',()=>{
  const chain={spot:100,rows:[{strike:100,ce:{oi:10,gamma:.02,delta:.5},pe:{oi:5,gamma:.03,delta:-.4}}]};
  assert.ok(Math.abs(optionsExposure(chain).total-5)<1e-9);
  assert.equal(optionsExposure(chain,'absolute').total,35);assert.equal(optionsExposure(chain,'oi').total,15);assert.equal(optionsExposure(chain,'dex').total,300);
});
test('max pain minimizes aggregate call/put intrinsic payout, with OI walls',()=>{
  const e=optionsExposure({spot:105,rows:[{strike:90,ce:{oi:1},pe:{oi:10}},{strike:100,ce:{oi:10},pe:{oi:10}},{strike:110,ce:{oi:20},pe:{oi:1}}]},'oi');
  assert.equal(e.levels['Max pain'],100);assert.equal(e.levels['Call wall (OI)'],110);assert.equal(e.levels['Put wall (OI)'],90);
});
test('missing Greeks do not become zero GEX and missing chain explains unavailability',()=>{
  assert.equal(optionsExposure({spot:100,rows:[{strike:100,ce:{oi:10}}]}).known,0);
  assert.match(INDICATORS.gex.compute({bars:[bar(0,100)]}).status,/unavailable/i);
  const r=INDICATORS.deltapercent.compute({bars:[{...bar(0,100),flowCoverage:'unavailable'},bar(1,100)]});
  assert.ok(Number.isNaN(r.plots[0].values[0]));assert.equal(r.plots[0].values[1],20);
});
test('footprint indicators use exact recorded rows, not candle volume',()=>{
  const b={...bar(0,100),fp:[[100,2,8],[101,1,12]]};
  const r=INDICATORS.footprintpoc.compute({bars:[b],tick:.5});assert.equal(r.plots[0].values[0],50.5);
  // 12 against 2 below, and 8 at the lowest price with nothing below it: both are marked on the footprint
  const im=INDICATORS.imbalancecount.compute({bars:[b]});assert.equal(im.plots[0].values[0],2);
});
