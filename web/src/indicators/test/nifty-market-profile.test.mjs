import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { INDICATORS, defaultInputs } from '../index.js';
import {buildNiftyMarketProfile,niftyMpValueArea} from '../nifty-market-profile.js';
const fixture=JSON.parse(fs.readFileSync(new URL('./fixtures/nifty-market-profile-20261023.json',import.meta.url)));

test('Nifty MP is opt-in and preserves the reference tick grid, clock periods and view options',()=>{
  assert.ok(INDICATORS.marketprofile,'Nifty MP definition exists');
  const inputs=defaultInputs('marketprofile');
  assert.equal(inputs.rowTicks,50);assert.equal(inputs.bracket,15);assert.equal(inputs.ibPeriods,2);assert.equal(inputs.va,70);
  assert.equal(inputs.widthPct,75);assert.equal(inputs.showCandles,false);assert.equal(inputs.showVolumeBars,false);assert.equal(inputs.showSessionVolumeProfile,true);
  assert.equal(inputs.includeClosingSnapshot,true);assert.equal(defaultInputs('tpo').rowTicks,30);assert.equal(defaultInputs('tpo').bracket,30);
});
test('same reference OHLC input reproduces the observed calculator time rows and VA/POC arithmetic',()=>{
  assert.ok(INDICATORS.marketprofile);
  const result=INDICATORS.marketprofile.compute({bars:fixture.referenceBars,tick:.1,symbol:fixture.symbol});
  const p=result.profiles[0],e=fixture.referenceExpected;
  for(const key of ['poc','vah','val','total'])assert.equal(p[key],e[key],key);
  assert.equal(p.rows.length,85);assert.equal(p.periodCount,26);assert.equal(p.step,5);assert.equal(p.rowAnchor,'upper');
  assert.deepEqual(p.rows.map(r=>[r.price,r.letters]),e.expectedRows);
  assert.equal(p.ibHigh,Math.max(...fixture.referenceBars.slice(0,2).map(b=>b.h)));
  assert.equal(p.ibLow,Math.min(...fixture.referenceBars.slice(0,2).map(b=>b.l)));
});
test('actual Dhan range differences remain visible rather than fitted to the reference POC',()=>{
  assert.ok(INDICATORS.marketprofile);
  const p=INDICATORS.marketprofile.compute({bars:fixture.dhanBars,tick:.1,symbol:fixture.symbol}).profiles[0];
  assert.equal(p.poc,22515);assert.equal(p.total,381);assert.equal(p.vah,22625);assert.equal(p.val,22470);
  assert.notEqual(p.poc,fixture.referenceExpected.poc);
});
test('closing snapshot is a separate observed price period and never creates recorded volume',()=>{
  assert.ok(INDICATORS.marketprofile);
  const def=INDICATORS.marketprofile;
  const withClose=def.compute({bars:fixture.referenceBars,tick:.1,symbol:fixture.symbol});
  const without=def.compute({bars:fixture.referenceBars,tick:.1,symbol:fixture.symbol,inputs:{includeClosingSnapshot:false}});
  assert.equal(withClose.profiles[0].periodCount,26);assert.equal(without.profiles[0].periodCount,25);
  assert.equal(withClose.profiles[0].volumeProfile,null);assert.match(withClose.sourceNote,/captured/i);
  const missingClose=def.compute({bars:fixture.referenceBars.slice(0,-1),tick:.1,symbol:fixture.symbol});assert.equal(missingClose.profiles[0].periodCount,25);
});
test('Nifty MP uses only supplied captured VP rows and leaves other providers unsupported',()=>{
  assert.ok(INDICATORS.marketprofile);
  const start=fixture.referenceBars[0].t,captured={status:'ready',rows:[[225300,2,3]],tick:.1,total:5,poc:225300,vah:225300,val:225300};
  const r=INDICATORS.marketprofile.compute({bars:fixture.referenceBars,tick:.1,symbol:fixture.symbol,sessionVolumeProfiles:{[start]:captured}});
  assert.strictEqual(r.profiles[0].volumeProfile,captured);
  assert.equal(INDICATORS.marketprofile.compute({bars:fixture.referenceBars,tick:.25,symbol:'NQZ6'}).profiles.length,0);
});

test('MP does not invent zero-count rows across price gaps and preserves the reference VAL clamp',()=>{
 const start=Date.parse('2026-10-23T09:15:00+05:30');
 const profiles=buildNiftyMarketProfile([{t:start,o:100,h:101,l:100,c:101},{t:start+900000,o:120,h:121,l:120,c:121}],{tick:.1,rowTicks:50,includeClosingSnapshot:false});
 assert.deepEqual(profiles[0].rows.map(r=>r.price),[100,105,120,125]);
 assert.ok(profiles[0].rows.every(r=>r.count>0));
 assert.deepEqual(niftyMpValueArea([{price:100,count:2}],70),{poc:100,vah:100,val:100,total:2});
});
