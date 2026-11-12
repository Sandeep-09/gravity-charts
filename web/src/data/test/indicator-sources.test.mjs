import test from 'node:test';
import assert from 'node:assert/strict';
import { IndicatorSources } from '../indicator-sources.js';
import { registerSymbolMeta } from '../../util.js';
registerSymbolMeta({root:'EQ:M&M',provider:'Dhan',tz:'Asia/Kolkata'});
const start=Date.parse('2026-10-23T09:15:00+05:30');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('session history uses encoded ids, full 1m ranges, and deduplicates TPO consumers',async()=>{
  let calls=0;const urls=[];
  const store=new IndicatorSources(()=>{}, {now:()=>start+2*86400000,request:async url=>{calls++;urls.push(new URL(url,'http://localhost'));return {ok:true,json:async()=>({bars:[{t:start,l:100,h:101}]})};}});
  const bars=[{t:start+2*3600000}];
  store.sessionBars(bars,'EQ:M&M');store.sessionBars(bars,'EQ:M&M');await settle();
  assert.equal(calls,1);assert.equal(urls[0].searchParams.get('symbol'),'EQ:M&M');assert.equal(urls[0].searchParams.get('tf'),'60');assert.equal(Number(urls[0].searchParams.get('from')),start);
  assert.equal(store.sessionBars(bars,'EQ:M&M').bars.length,1);store.close();
});
test('failed session history remains explicitly unavailable, without falling back to chart bars',async()=>{
  const store=new IndicatorSources(()=>{}, {request:async()=>{throw new Error('offline');}});
  const bars=[{t:start,l:100,h:200}];store.sessionBars(bars,'EQ:M&M');await settle();
  const value=store.sessionBars(bars,'EQ:M&M');assert.deepEqual(value.bars,[]);assert.match(value.status,/unavailable/i);store.close();
});
test('default browser transport calls fetch without binding it to the source object',async()=>{
  const original=globalThis.fetch;let called=false;
  globalThis.fetch=function(){assert.equal(this,undefined);called=true;return Promise.resolve({ok:true,json:async()=>({status:'unsupported'})});};
  try{const store=new IndicatorSources(()=>{});store.options('NQZ6');await settle();assert.equal(called,true);assert.equal(store.options('NQZ6').status,'unsupported');store.close();}finally{globalThis.fetch=original;}
});
