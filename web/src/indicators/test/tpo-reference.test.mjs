import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTPO } from '../market-profile.js';
import { INDICATORS, defaultInputs } from '../index.js';
const fixture=JSON.parse(fs.readFileSync(new URL('./fixtures/tpo-nq-20261023.json',import.meta.url)));
const bars=fixture.bars.map(([t,l,h])=>({t,l,h,o:l,c:h}));
const build=(rowTicks=fixture.rowTicks)=>buildTPO(bars,{symbol:fixture.symbol,tick:fixture.tick,rowTicks})[0];

test('matched NQ session reproduces every observed reference price row and letter id',()=>{
  const p=build();assert.equal(p.rows.length,47);assert.equal(p.total,514);
  assert.deepEqual(p.rows.map(r=>[r.price,r.letters]),fixture.expected.rows);
});
test('matched reference uses two-row value area, including its lower boundary',()=>{
  const p=build();for(const key of ['poc','vah','val'])assert.equal(p[key],fixture.expected[key],key);
});
test('TPO initial balance is the first two bracket price rows',()=>{
  const p=build();assert.equal(p.ibHigh,fixture.expected.ibHigh);assert.equal(p.ibLow,fixture.expected.ibLow);
});
test('TPO automatic row setting preserves the stable 30-tick reference grid',()=>{
  assert.equal(build(0).rowTicks,30);assert.equal(defaultInputs('tpo').rowTicks,30);assert.equal(defaultInputs('sessiontpo').rowTicks,30);
});
test('TPO shows separate daily profiles by default instead of silently merging sessions',()=>{
  const input=[bars[0],{...bars[0],t:bars[0].t+86400000}];
  const result=INDICATORS.tpo.compute({bars:input,tick:fixture.tick,symbol:fixture.symbol});
  assert.equal(result.profiles.length,2);assert.equal(result.profileComposite,false);
});
test('TPO defaults to full-session cells and a profile-only surface',()=>{
  const inputs=defaultInputs('sessiontpo');assert.equal(inputs.layout,'Session width');assert.equal(inputs.showCandles,false);
});
