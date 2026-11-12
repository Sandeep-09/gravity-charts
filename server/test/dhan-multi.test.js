import test from 'node:test';
import assert from 'node:assert/strict';
import {parseQuotes,parseDepth,subscribeChunks,instrumentKey,IST_OFFSET} from '../src/dhan-protocol.js';
import {DepthAllocator,HistoryQueue} from '../src/dhan-allocation.js';
import {DhanInstrumentState,DhanConnectionManager} from '../src/dhan.js';
import {nseSession} from '../src/nse-session.js';
const eq={id:'EQ:M&M',kind:'EQ',underlying:'M&M',segment:'NSE_EQ',securityId:'123',tick:.05,lotSize:1};
const fut={...eq,id:'FUT:M&M',kind:'FUT',segment:'NSE_FNO',lotSize:200};
function quote(i,volume=100) {
 const b=Buffer.alloc(162);b[0]=8;b.writeUInt16LE(162,1);b[3]=i.segment==='NSE_EQ'?1:2;b.writeUInt32LE(+i.securityId,4);
 b.writeFloatLE(100,8);b.writeUInt32LE(1792997100,14);b.writeUInt32LE(volume,22);b.writeFloatLE(99,46);
 for(let n=0;n<5;n++) {const p=62+n*20;b.writeUInt32LE(200+n,p);b.writeUInt32LE(400+n,p+4);b.writeUInt16LE(n+1,p+8);b.writeUInt16LE(n+2,p+10);b.writeFloatLE(99-n*.05,p+12);b.writeFloatLE(100+n*.05,p+16);}
 return b;
}
function depth(i,code=41,levels=20,seq=123456) {
 const b=Buffer.alloc(12+levels*16);b.writeUInt16LE(b.length);b[2]=code;b[3]=i.segment==='NSE_EQ'?1:2;b.writeUInt32LE(+i.securityId,4);b.writeUInt32LE(seq,8);
 for(let n=0;n<levels;n++){b.writeDoubleLE(100+n*.05,12+n*16);b.writeUInt32LE(200,20+n*16);b.writeUInt32LE(2,24+n*16);}return b;
}
const instruments=new Map([[instrumentKey(1,123),eq],[instrumentKey(2,123),fut]]);
test('stacked Full packets dispatch by segment + id and decode all five MBP levels',()=>{
 const parsed=parseQuotes(Buffer.concat([quote(eq),quote(fut)]),instruments);
 assert.equal(parsed.length,2);assert.equal(parsed[0].instrument.id,'EQ:M&M');assert.equal(parsed[1].instrument.id,'FUT:M&M');
 assert.equal(parsed[0].book.bids.length,5);assert.equal(parsed[0].book.asks[4].quantity,404);assert.equal(parsed[0].book.bids[2].orders,3);
 assert.ok(Math.abs(parsed[0].book.asks[2].price-100.1)<.0001);
});
test('20-depth sequence is not row count, stack and segment keying stay separate',()=>{
 const p=parseDepth(Buffer.concat([depth(eq),depth(eq,51),depth(fut)]),instruments,20);
 assert.equal(p.length,3);assert.equal(p[0].rows.length,20);assert.equal(p[0].sequence,123456);assert.equal(p[2].instrument.id,'FUT:M&M');
 assert.throws(()=>parseDepth(depth(eq,41,19),instruments,20));
 assert.throws(()=>parseDepth(depth(eq,41,20),instruments,200));
});
test('subscriptions never exceed 100, depth unsubscribe uses 24',()=>{
 const list=Array.from({length:431},(_,n)=>({...eq,securityId:String(n)}));
 assert.deepEqual(subscribeChunks(list).map(m=>m.InstrumentCount),[100,100,100,100,31]);
 assert.equal(subscribeChunks(list,24,50)[0].RequestCode,24);
});
test('allocator caps 20 pool at 50 and prioritises recent focus, debounces swaps',()=>{
 const a=new DepthAllocator();a.update({pins:Array.from({length:60},(_,n)=>'EQ:'+n),open:['EQ:recent'],focus:'EQ:recent'},100);
 assert.equal(a.pool().length,50);assert.equal(a.pool()[0],'EQ:recent');assert.equal(a.focused(3099),null);assert.equal(a.focused(3100),'EQ:recent');
 a.update({focus:'EQ:other'},4000);assert.equal(a.focused(8000),'EQ:recent');assert.equal(a.focused(13100),'EQ:other');
 a.update({focus:null},14000);assert.equal(a.focused(14000),null);
});
const at=s=>Date.parse('2026-10-26T'+s+'+05:30');
const q=(now,v=100)=>({price:100,volume:v,bid:99,ask:100,open:99,rawTs:now+IST_OFFSET,book:{bids:[],asks:[]}});
test('per-symbol baselines, shares/lots, pre-open, opening jump, reconnect and long gaps',()=>{
 const a=new DhanInstrumentState(eq),b=new DhanInstrumentState(fut);
 assert.equal(a.quote(q(at('09:10:00'),50),at('09:10:00')),null);
 assert.equal(a.quote(q(at('09:15:00'),100),at('09:15:00')),null);
 const row=a.quote(q(at('09:15:01'),110),at('09:15:01'));assert.equal(row[1],99);assert.equal(row[2],10);
 const next=a.quote({...q(at('09:15:02'),120),price:102},at('09:15:02'));assert.equal(next[1],102);assert.equal(next[2],10);
 assert.equal(b.quote(q(at('09:15:00'),100),at('09:15:00')),null);
 assert.equal(b.quote(q(at('09:15:01'),300),at('09:15:01'))[2],1);
 a.resetConnection();assert.equal(a.quote(q(at('09:16:00'),500),at('09:16:00')),null);
 assert.equal(a.quote(q(at('09:20:00'),900),at('09:20:00')),null);assert.equal(a.state.gaps.length,1);
});
test('holidays prevent recording, deep heat selection never invents five-level heat',()=>{
 const holiday=Date.parse('2026-11-10T10:00:00+05:30');assert.equal(nseSession(holiday).state,'Market holiday');
 const a=new DhanInstrumentState(eq);assert.equal(a.quote(q(holiday),holiday),null);assert.equal(a.quote(q(holiday+1000,120),holiday+1000),null);
 const nifty=new DhanInstrumentState({symbol:'NIFTYV6',lotSize:65,tick:.1});assert.equal(nifty.quote(q(holiday),holiday),null);assert.equal(nifty.quote(q(holiday+1000,165),holiday+1000),null);
 const now=at('10:00:00');a.setBook(5,{bids:[{price:99,quantity:10,orders:1}],asks:[{price:100,quantity:10,orders:1}]},now);
 assert.equal(a.bestBook(now).levels,5);assert.equal(a.bestBook(now,3000,true),null);
 a.depth({side:'bid',rows:[{price:99,quantity:10,orders:1}]},20,now);assert.equal(a.bestBook(now).levels,5);
 a.depth({side:'ask',rows:[{price:100,quantity:10,orders:1}]},20,now);assert.equal(a.bestBook(now).levels,20);
 assert.equal(a.bestBook(now+16000),null);
});
test('history queue spaces requests, deduplicates, prioritises and stops',async()=>{
 let now=0;const timers=[],starts=[];
 const queue=new HistoryQueue({rps:3,now:()=>now,schedule:(f,ms)=>{timers.push({f,at:now+ms});return timers.length;},cancel:()=>{}});
 queue.add('low',()=>{starts.push([now,'low']);},10);queue.add('nifty',()=>{starts.push([now,'nifty']);},0);queue.add('nifty',()=>{},0);
 while(timers.length){const t=timers.shift();now=t.at;await t.f();}
 assert.deepEqual(starts,[[0,'nifty'],[334,'low']]);assert.equal(queue.depth,0);queue.stop();queue.add('no',()=>{});assert.equal(queue.depth,0);
});
test('auth failure pauses history for 60 seconds and reports only safe metadata',()=>{
 const manager=new DhanConnectionManager({});let closed=0;manager.sockets.set('quote',{ids:[],ws:{terminate:()=>closed++}});manager.expired(401);assert.equal(closed,1);const d=manager.diagnostics();
 assert.equal(d.auth,'expired');assert.equal(d.lastAuthErrorCode,401);assert.ok(manager.authRetryAt>Date.now()+59000);
 assert.equal(d.budget.used,0);assert.ok(!JSON.stringify(d).includes('token='));manager.stop();
});
test('captured RELIANCE Full packet confirms actual equity field offsets',async()=>{
 const fs=await import('node:fs');
 const m=JSON.parse(fs.readFileSync(new URL('./fixtures/dhan-stock-full.json',import.meta.url)));
 const bytes=fs.readFileSync(new URL('./fixtures/dhan-stock-full.bin',import.meta.url));
 const q=parseQuotes(bytes,new Map([[instrumentKey(1,m.instrument.securityId),m.instrument]])).find(q=>q.type!=='previous');
 assert.equal(q.price,1190);assert.equal(q.volume,14905641);assert.equal(q.open,1184);
 assert.deepEqual(q.book.asks,[{price:1190,quantity:1704,orders:38}]);assert.deepEqual(q.book.bids,[]);
});
test('depth disconnect packet retains auth/budget code before row validation',()=>{
 const b=Buffer.alloc(14);b.writeUInt16LE(14);b[2]=50;b.writeUInt16LE(806,12);
 assert.throws(()=>parseDepth(b,instruments,20),e=>e.code===806);
});
test('broker history uses the right segment/instrument and canonical quantity units',async()=>{
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
 const {CONFIG}=await import('../src/config.js');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-history-'));
 const previous=CONFIG.dhanCredentials,oldFetch=global.fetch,calls=[],received=[];
 try {
  CONFIG.dhanCredentials=path.join(dir,'credentials');fs.writeFileSync(CONFIG.dhanCredentials,'DHAN_CLIENT_ID=fixture\nDHAN_ACCESS_TOKEN=fixture\n',{mode:0o600});
  global.fetch=async(_url,options)=>{calls.push(JSON.parse(options.body));return {ok:true,status:200,json:async()=>({timestamp:[Math.floor(Date.now()/1000)-3600],open:[100],high:[101],low:[99],close:[100],volume:[10000],open_interest:[2000]})};};
  const manager=new DhanConnectionManager({onCandles:(symbol,rows)=>received.push({symbol,rows})});
  const a=manager.addInstrument(eq),b=manager.addInstrument(fut);
  await manager.history(a,true);await manager.history(b,true);
  assert.equal(calls[0].instrument,'EQUITY');assert.equal(calls[0].exchangeSegment,'NSE_EQ');assert.equal(calls[0].oi,false);
  assert.equal(calls[1].instrument,'FUTSTK');assert.equal(calls[1].exchangeSegment,'NSE_FNO');assert.equal(calls[1].oi,true);
  assert.equal(received[0].rows[0][5],10000);assert.equal(received[1].rows[0][5],50);
  global.fetch=async()=>({ok:false,status:401});await manager.history(a,false);assert.equal(manager.auth,'expired');manager.stop();
 } finally {global.fetch=oldFetch;CONFIG.dhanCredentials=previous;fs.rmSync(dir,{recursive:true,force:true});}
});
test('change percent uses the previous traded session, prefers explicit previous-close packets',()=>{
 const a=new DhanInstrumentState(eq);a.historyCloses=new Map([['2026-10-22',98],['2026-10-23',100]]);
 a.updatePreviousClose(Date.parse('2026-10-23T15:30:00+05:30'));assert.equal(a.state.prevClose,98);assert.equal(a.state.chgReference,'broker_previous_session_close');
 a.quotePreviousClose=97;a.quotePreviousDate='2026-10-23';a.updatePreviousClose(Date.parse('2026-10-23T15:30:00+05:30'));assert.equal(a.state.prevClose,97);assert.equal(a.state.chgReference,'quote_previous_close');
 a.updatePreviousClose(Date.parse('2026-10-26T10:00:00+05:30'));assert.equal(a.state.prevClose,100);
});
test('focus swaps and future rollovers reuse sockets with unsubscribe-before-subscribe',()=>{
 const messages=[],manager=new DhanConnectionManager({});manager.addInstrument(eq);manager.addInstrument(fut);
 const ws={readyState:1,send:value=>messages.push(JSON.parse(value)),terminate:()=>{}};
 manager.sockets.set('focus200',{ws,ids:[eq.id],instruments:[eq]});
 manager.syncSingleDepth('focus200',fut.id);
 assert.deepEqual(messages.map(m=>m.RequestCode),[24,23]);assert.equal(messages[0].ExchangeSegment,'NSE_EQ');assert.equal(messages[1].ExchangeSegment,'NSE_FNO');assert.equal(manager.sockets.get('focus200').ws,ws);assert.equal(manager.sockets.size,1);
 messages.length=0;
 const quoteWs={...ws};manager.sockets.set('quote',{ws:quoteWs,ids:[fut.id],instruments:[fut]});
 manager.addInstrument({...fut,securityId:'456'});manager.replaceSubscriptions('quote',[fut.id]);
 assert.deepEqual(messages.map(m=>m.RequestCode),[22,21]);assert.equal(messages[0].InstrumentList[0].SecurityId,'123');assert.equal(messages[1].InstrumentList[0].SecurityId,'456');manager.stop();
});
test('replacing the private credential file releases auth retry delay without token renewal',async()=>{
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');const {CONFIG}=await import('../src/config.js');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-auth-file-')),prior=CONFIG.dhanCredentials,manager=new DhanConnectionManager({});
 try {
  CONFIG.dhanCredentials=path.join(dir,'credentials');fs.writeFileSync(CONFIG.dhanCredentials,'fixture',{mode:0o600});
  manager.tokenFileMtime=fs.statSync(CONFIG.dhanCredentials).mtimeMs-1;manager.expired(401);manager.retryAt={quote:Date.now()+60000};manager.tick();
  assert.equal(manager.authRetryAt,0);assert.deepEqual(manager.retryAt,{});assert.equal(manager.historyQueue.notBefore,0);assert.equal(manager.sockets.size,0);
  assert.equal(manager.auth,'expired'); // only successful quote data clears the banner
 } finally {manager.stop();CONFIG.dhanCredentials=prior;fs.rmSync(dir,{recursive:true,force:true});}
});
