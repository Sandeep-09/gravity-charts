import test from 'node:test';
import assert from 'node:assert/strict';
import { DhanOptions, normalizeChain } from '../src/dhan-options.js';

const lookup=symbol=>symbol==='EQ:SBIN'?{kind:'EQ',underlying:'SBIN',securityId:'123'}:symbol==='FUT:SBIN'?{kind:'FUT',underlying:'SBIN'}:null;
const response=data=>({ok:true,status:200,json:async()=>({status:'success',data})});
test('options queue spaces REST calls, deduplicates requests and caches cash/future together',async()=>{
  let now=Date.parse('2026-10-25T10:00:00Z');const calls=[];
  const options=new DhanOptions({enabled:true,lookup,now:()=>now,wait:async ms=>{now+=ms;},readCredentials:()=>({id:'test-only',token:'test-only'}),request:async(url,req)=>{
    calls.push({url,time:now,body:JSON.parse(req.body)});
    return response(url.endsWith('expirylist')?['2026-10-29']:{last_price:100,oc:{'100':{ce:{oi:10,greeks:{gamma:.02,delta:.5}}}}});
  }});
  const [a,b]=await Promise.all([options.get('EQ:SBIN'),options.get('FUT:SBIN')]);
  assert.equal(calls.length,2);assert.ok(calls[1].time-calls[0].time>=3200);assert.deepEqual(a,b);assert.equal(a.rows.length,1);
  assert.equal(calls[1].body.Expiry,'2026-10-29');assert.equal(calls[1].body.UnderlyingSeg,'NSE_EQ');
  assert.ok(!JSON.stringify(a).includes('test-only'));await options.get('EQ:SBIN');assert.equal(calls.length,2);
});
test('authentication failures expose only a safe state, never upstream response values',async()=>{
  const options=new DhanOptions({enabled:true,lookup,wait:async()=>{},readCredentials:()=>({id:'test-only',token:'test-only'}),request:async()=>({ok:false,status:401})});
  assert.deepEqual(await options.get('EQ:SBIN'),{status:'auth-expired'});
});
test('transport errors are sanitized; disabled/unsupported symbols make no authenticated calls',async()=>{
  const options=new DhanOptions({enabled:true,lookup,wait:async()=>{},readCredentials:()=>({}),request:async()=>{throw new Error('private upstream detail');}});
  assert.equal((await options.get('EQ:SBIN')).status,'unavailable');assert.equal((await options.get('NQZ6')).status,'unsupported');
  assert.equal((await new DhanOptions({enabled:false}).get('EQ:SBIN')).status,'disabled');
});
test('chain normalizer rejects invalid prices and retains missing Greeks as null',()=>{
  assert.equal(normalizeChain({last_price:0,oc:{}}),null);
  const r=normalizeChain({last_price:100,oc:{100:{ce:{oi:12,greeks:{gamma:null,delta:null}}},bad:{ce:{oi:1}},110:{pe:{oi:-1}}}});
  assert.deepEqual(r.rows,[{strike:100,ce:{oi:12,gamma:null,delta:null}}]);
});
test('Nifty option underlying is resolved from the directory, including contract aliases',async()=>{
  const csv='SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_SMST_SECURITY_ID,SEM_INSTRUMENT_NAME,SEM_TRADING_SYMBOL\nNSE,I,99999,INDEX,NIFTY\n';
  let downloads=0;
  const options=new DhanOptions({enabled:true,lookup:()=>({provider:'Dhan'}),request:async()=>{downloads++;return {ok:true,text:async()=>csv};}});
  const a=await options.underlying('NIFTYV6'),b=await options.underlying('NIFTY');
  assert.equal(a.UnderlyingScrip,99999);assert.equal(a.UnderlyingSeg,'IDX_I');assert.deepEqual(a,b);assert.equal(downloads,1);
});
