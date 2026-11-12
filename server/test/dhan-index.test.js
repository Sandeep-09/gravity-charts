import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG, NIFTY_SPOT_INSTRUMENT as index } from '../src/config.js';
import { DhanInstrumentState, DhanConnectionManager } from '../src/dhan.js';
import { parseQuotes, segmentByte, instrumentKey, indexQuoteTime, IST_OFFSET } from '../src/dhan-protocol.js';
import { meta, isContract, rootOf, sessionOf } from '../src/registry.js';
import { activeContracts } from '../src/probe.js';
import { sessionStart, bucketOf } from '../src/time.js';
import { openDb } from '../src/db.js';
import { Queries } from '../src/queries.js';
import { IndexPriceWriter } from '../src/index-price-store.js';

const at = text => Date.parse('2026-11-12T' + text + '+05:30');
function ticker(ts, price = 25000, segment = 0) {
  const b=Buffer.alloc(16);b[0]=2;b.writeUInt16LE(16,1);b[3]=segment;
  b.writeUInt32LE(+index.securityId,4);b.writeFloatLE(price,8);b.writeUInt32LE(Math.floor(ts/1000),12);
  return b;
}

test('Nifty spot metadata is a separate price-only index; futures grammar and NSE sessions remain intact', () => {
  assert.equal(index.securityId,'13');assert.equal(index.segment,'IDX_I');assert.equal(segmentByte(index.segment),0);
  assert.equal(meta('NIFTY_SPOT').kind,'INDEX');assert.equal(meta('NIFTY_SPOT').tick,.05);
  for(const field of ['volumeAvailable','oiAvailable','depthAvailable','footprintAvailable']) assert.equal(meta('NIFTY_SPOT')[field],false);
  assert.equal(meta('NIFTY_SPOT').orderFlow,'unavailable');assert.ok(isContract('NIFTY_SPOT'));
  assert.equal(rootOf('NIFTYX6'),'NIFTY');assert.equal(meta('NIFTYX6').name,'Nifty 50 Futures');
  assert.equal(sessionOf('NIFTY_SPOT').tz,'Asia/Kolkata');
  assert.equal(sessionStart(at('12:15:00'),'NIFTY_SPOT'),at('09:15:00'));
  assert.equal(bucketOf(at('12:26:00'),3600,'NIFTY_SPOT'),at('12:15:00'));
  const previous={enabled:CONFIG.dhanEnabled,spot:CONFIG.dhanSpotEnabled};
  try {
    CONFIG.dhanEnabled=true;CONFIG.dhanSpotEnabled=true;assert.equal(activeContracts().NIFTY_SPOT,'NIFTY_SPOT');
    CONFIG.dhanSpotEnabled=false;assert.equal(activeContracts().NIFTY_SPOT,undefined);
    CONFIG.dhanEnabled=false;CONFIG.dhanSpotEnabled=true;assert.equal(activeContracts().NIFTY_SPOT,undefined);
  } finally {CONFIG.dhanEnabled=previous.enabled;CONFIG.dhanSpotEnabled=previous.spot;}
});

test('documented index ticker decodes LTP/LTT by segment and security id without invented quote fields', () => {
  const map=new Map([[instrumentKey(0,13),index],[instrumentKey(1,13),{id:'EQ:other',kind:'EQ'}]]);
  const packets=parseQuotes(Buffer.concat([ticker(at('10:00:00')),ticker(at('10:00:01'),25001),ticker(at('10:00:01'),25001,1)]),map);
  assert.equal(packets.length,2);assert.equal(packets[1].rawTs,at('10:00:01'));assert.equal(packets[1].price,25001);
  for(const field of ['volume','lastQty','oi','book','bid','ask']) assert.ok(!(field in packets[0]));
  const truncated=ticker(at('10:00:00')).subarray(0,12);truncated.writeUInt16LE(12,1);
  assert.throws(()=>parseQuotes(truncated,map),/truncated index ticker/);
  const invalid=ticker(at('10:00:00'));invalid.writeFloatLE(NaN,8);assert.throws(()=>parseQuotes(invalid,map),/invalid index price/);
  // Response code 1 has no published payload layout; never guess a price/time.
  const undocumented=Buffer.from(ticker(at('10:00:00')));undocumented[0]=1;assert.deepEqual(parseQuotes(undocumented,map),[]);
});

test('index clock accepts UTC and legacy IST wall epochs, rejects invalid source times', () => {
  const now=at('10:00:00');
  assert.deepEqual(indexQuoteTime(now,now),{ts:now,offset:0});
  assert.deepEqual(indexQuoteTime(now+IST_OFFSET,now),{ts:now,offset:IST_OFFSET});
  assert.throws(()=>indexQuoteTime(0,now),/timestamp/);
  assert.throws(()=>indexQuoteTime(now+8*86400000,now),/timestamp/);
});

test('index price observations produce OHLC and honest availability, never trades, depth or stock watch rows', () => {
  const prices=[],trades=[],minutes=[],manager=new DhanConnectionManager({onPrice:(sym,p)=>prices.push({sym,...p}),onTrades:(...p)=>trades.push(p),onCandles:(sym,rows)=>minutes.push(...rows)});
  const s=manager.addInstrument(index);manager.stopped=true;manager.rebuild();
  assert.equal(s.status(at('10:00:00')).lastEventAgeMs,null);
  manager.quotes(ticker(at('10:00:00'),25000),at('10:00:00'));
  manager.quotes(ticker(at('10:00:01'),25002),at('10:00:01'));
  manager.quotes(ticker(at('10:00:02'),24999),at('10:00:02'));
  manager.quotes(ticker(at('09:59:59'),25100),at('10:00:03')); // reordered update
  assert.equal(prices.length,3);assert.equal(trades.length,0);assert.equal(prices[2].bar.o,25000);
  assert.equal(prices[2].bar.h,25002);assert.equal(prices[2].bar.l,24999);assert.equal(prices[2].bar.c,24999);
  assert.equal(minutes.length,0); // live quotes use the atomic price writer, not REST replacement
  assert.deepEqual([prices[2].bar.t,prices[2].bar.o,prices[2].bar.h,prices[2].bar.l,prices[2].bar.c],[at('10:00:00'),25000,25002,24999,24999]);
  const status=s.status(at('10:00:03'));
  for(const field of ['dayVolume','oi','dayDelta','cvdCaptured','capturedVolume','lastTradeMs']) assert.equal(status[field],null);
  assert.equal(status.recordedEvents,0);assert.equal(status.recordedPriceEvents,3);assert.equal(status.depthLevels,0);
  assert.equal(status.flowCoverage,'unavailable');assert.equal(status.bookKnown,false);assert.equal(s.snapshot(200,false),null);
  assert.deepEqual(manager.watchlist(),[]);
  manager.setInterest({pins:['NIFTY_SPOT'],open:['NIFTY_SPOT'],focus:'NIFTY_SPOT'});assert.deepEqual(manager.allocator.pool(),[]);
  manager.stop();
});

test('stale and closed-session index quotes cannot masquerade as live OHLC', () => {
  const s=new DhanInstrumentState(index),now=at('10:00:00');
  assert.equal(s.quote({price:25000,rawTs:now-120000},now),null);
  assert.equal(s.status(now).lastEventAgeMs,120000);assert.equal(s.status(now).recordedPriceEvents,0);
  assert.equal(s.quote({price:25001,rawTs:at('15:30:00')},at('16:00:00')),null);
});

test('index subscription uses ticker mode on the existing quote socket without allocating depth sockets', () => {
  const sent=[],manager=new DhanConnectionManager({});manager.addInstrument(index);
  const eq={id:'EQ:test',kind:'EQ',segment:'NSE_EQ',securityId:'99',tick:.05,lotSize:1};manager.addInstrument(eq);
  const ws={readyState:1,send:value=>sent.push(JSON.parse(value)),terminate:()=>{}};
  manager.sockets.set('quote',{ws,ids:[eq.id],instruments:[eq]});
  manager.replaceSubscriptions('quote',[eq.id,index.id]);
  assert.equal(sent.length,1);assert.equal(sent[0].RequestCode,15);
  assert.deepEqual(sent[0].InstrumentList,[{ExchangeSegment:'IDX_I',SecurityId:'13'}]);
  assert.equal(manager.sockets.size,1);assert.equal(manager.sockets.get('quote').ws,ws);
  manager.replaceSubscriptions('quote',[eq.id]);assert.equal(sent[1].RequestCode,16);
  manager.stop();
});

test('INDEX history requests IDX_I without OI, ignores broker volume and never populates trades or footprint', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-index-')),prior=CONFIG.dhanCredentials,request=global.fetch;
  const db=openDb({file:path.join(dir,'test.db')}),calls=[],received=[];
  const historyTime=Math.floor((Date.now()-86400000)/60000)*60000;
  try {
    CONFIG.dhanCredentials=path.join(dir,'credentials');fs.writeFileSync(CONFIG.dhanCredentials,'DHAN_CLIENT_ID=fixture\nDHAN_ACCESS_TOKEN=fixture\n',{mode:0o600});
    global.fetch=async(_url,options)=>{calls.push(JSON.parse(options.body));return {ok:true,status:200,json:async()=>({timestamp:[historyTime/1000],open:[25000],high:[25020],low:[24990],close:[25010],volume:[123456],open_interest:[999]})};};
    const manager=new DhanConnectionManager({onCandles:(sym,rows)=>received.push(...rows)}),state=manager.addInstrument(index);
    await manager.history(state,true);manager.stop();
    assert.equal(calls[0].instrument,'INDEX');assert.equal(calls[0].exchangeSegment,'IDX_I');assert.equal(calls[0].oi,false);
    assert.equal(received.length,1);assert.equal(received[0][5],null);assert.equal(received[0][6],null);
    db.prepare('INSERT INTO broker_min(sym,t,o,h,l,c,v,oi) VALUES(?,?,?,?,?,?,?,?)').run(index.id,...received[0]);
    const q=new Queries(db,()=>.05),args={sym:index.id,tf:60,from:historyTime,to:historyTime+60000,limit:10,fp:true},bars=q.bars(args);
    assert.equal(bars.length,1);assert.equal(bars[0].o,25000);assert.equal(bars[0].c,25010);
    assert.equal(bars[0].v,null);assert.equal(bars[0].bv,null);assert.equal(bars[0].sv,null);
    assert.equal(bars[0].volumeAvailable,false);assert.equal(bars[0].flowCoverage,'unavailable');assert.deepEqual(bars[0].fp,[]);
    assert.equal(bars[0].priceTs,null);
    assert.equal(q.profile({sym:index.id,from:historyTime,to:historyTime+60000,va:.7}).total,0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM trades').get().n,0);
    const secondTime=historyTime+2000;
    db.prepare('INSERT INTO sec(sym,t,o,h,l,c,v,bv,sv,n,fp) VALUES(?,?,?,?,?,?,NULL,NULL,NULL,0,NULL)').run(index.id,secondTime,25000,25002,25000,25002);
    const seconds=q.bars({...args,tf:5});
    assert.equal(seconds[0].v,null);assert.equal(seconds[0].c,25002);assert.equal(seconds[0].n,0);assert.deepEqual(seconds[0].fp,[]);
    assert.equal(seconds[0].priceTs,secondTime);assert.equal(q.bars(args)[0].priceTs,secondTime);
    db.exec('BEGIN');assert.equal(q.bars(args)[0].priceTs,secondTime);assert.equal(db.isTransaction,true);db.exec('COMMIT');
  } finally {db.close();CONFIG.dhanCredentials=prior;global.fetch=request;fs.rmSync(dir,{recursive:true,force:true});}
});

test('index writer preserves OHLC across a midminute restart and commits source watermark with price', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-index-store-')),db=openDb({file:path.join(dir,'test.db')});
  try {
    const first=new DhanInstrumentState(index),time=at('10:00:00'),writer=new IndexPriceWriter(db);
    for(const [offset,price] of [[0,25000],[1000,25010],[2000,24990]]) writer.write(index.id,first.price({rawTs:time+offset,price},time+offset));
    const restarted=new DhanInstrumentState(index),next=restarted.price({rawTs:time+20000,price:25005},time+20000);
    new IndexPriceWriter(db).write(index.id,next);
    const bars=new Queries(db,()=>.05).bars({sym:index.id,tf:60,from:time,to:time+60000,limit:10,fp:true});
    assert.equal(bars[0].o,25000);assert.equal(bars[0].h,25010);assert.equal(bars[0].l,24990);assert.equal(bars[0].c,25005);
    assert.equal(bars[0].priceTs,time+20000);assert.equal(bars[0].v,null);assert.deepEqual(bars[0].fp,[]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM trades').get().n,0);
  } finally {db.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('index REST OHLC and watermark stay on one WAL snapshot during a concurrent quote commit', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-index-snapshot-')),file=path.join(dir,'test.db');
  const db=openDb({file}),other=openDb({file});
  try {
    const state=new DhanInstrumentState(index),time=at('10:00:00'),writer=new IndexPriceWriter(other);
    writer.write(index.id,state.price({rawTs:time,price:25000},time));
    const q=new Queries(db,()=>.05),args={sym:index.id,tf:60,from:time,to:time+60000,limit:10,fp:false};
    const readTimes=q.q.indexPriceTimes;
    q.q.indexPriceTimes={all:(...params)=>{
      writer.write(index.id,state.price({rawTs:time+1000,price:25010},time+1000));
      return readTimes.all(...params);
    }};
    const old=q.bars(args)[0];assert.equal(old.c,25000);assert.equal(old.priceTs,time);
    q.q.indexPriceTimes=readTimes;
    const fresh=q.bars(args)[0];assert.equal(fresh.c,25010);assert.equal(fresh.priceTs,time+1000);
  } finally {db.close();other.close();fs.rmSync(dir,{recursive:true,force:true});}
});
