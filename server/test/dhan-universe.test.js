import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseUniverse, loadUniverse, saveUniverse, nextUniverseRefresh, DhanUniverse } from '../src/dhan-universe.js';
const fixture = [
'SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_SMST_SECURITY_ID,SEM_INSTRUMENT_NAME,SEM_TRADING_SYMBOL,SEM_EXPIRY_DATE,SEM_TICK_SIZE,SEM_LOT_UNITS,SEM_SERIES,SM_SYMBOL_NAME',
'NSE,E,1,EQUITY,M&M,,5,1,EQ,"Mahindra, Auto"',
'NSE,E,2,EQUITY,BAJAJ-AUTO,,10,1,EQ,Bajaj Auto',
'NSE,D,101,FUTSTK,M&M-Oct2026-FUT,2026-10-27,5,200,,',
'NSE,D,102,FUTSTK,M&M-Nov2026-FUT,2026-11-23,5,200,,',
'NSE,D,103,FUTSTK,BAJAJ-AUTO-Oct2026-FUT,2026-10-27,10,75,,',
'NSE,D,104,FUTSTK,BAJAJ-AUTO-Sep2026-FUT,2026-09-29,10,75,,',
'NSE,D,105,FUTSTK,MISSING-Oct2026-FUT,2026-10-27,5,500,,',
'NSE,E,4,EQUITY,011NSETEST,,5,1,EQ,Exchange test',
'NSE,D,106,FUTSTK,011NSETEST-Nov2036-FUT,2036-11-27,5,50,,',
'BSE,E,3,EQUITY,MISSING,,5,1,EQ,Missing'].join('\n');
const now = Date.parse('2026-10-25T10:00:00Z');
test('universe preserves punctuation, selects near future, skips missing cash', () => {
 const data = parseUniverse(fixture, { now });
 assert.deepEqual(data.instruments.map(i => i.id), ['EQ:BAJAJ-AUTO','FUT:BAJAJ-AUTO','EQ:M&M','FUT:M&M']);
 assert.deepEqual(data.unmatched, ['MISSING']);
 assert.deepEqual(data.excludedTests, ['011NSETEST']);
 assert.equal(data.instruments[2].name, 'Mahindra, Auto');
 assert.equal(data.instruments[3].securityId, '101');
 assert.equal(data.instruments[3].lotSize, 200);
 assert.equal(data.instruments[2].tick, .05);
 assert.equal(parseUniverse(fixture, {now, limit:1}).instruments.length, 2);
});
test('rollover chooses next unexpired future after close', () => {
 const data = parseUniverse(fixture, {now:Date.parse('2026-10-27T10:01:00Z')});
 assert.equal(data.instruments.find(i => i.id === 'FUT:M&M').securityId, '102');
 assert.equal(data.instruments.length, 2);
});
test('cache drops expired futures, refresh schedules 08:45 IST, invalid metadata fails closed', () => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-universe-'));
 try {
  const file=path.join(dir,'universe.json'); saveUniverse(file,parseUniverse(fixture,{now}));
  assert.equal(loadUniverse(file,Date.parse('2026-10-28T00:00:00Z')).instruments.length,2);
  assert.equal(loadUniverse(file+'-missing',now).instruments.length,0);
  const before=Date.parse('2026-10-26T03:00:00Z');
  assert.equal(nextUniverseRefresh(before),15*60000);
  assert.equal(nextUniverseRefresh(before+15*60000),86400000);
  assert.throws(()=>parseUniverse('bad\nrow',{now}),/lacks/);
  assert.throws(()=>parseUniverse(fixture.replace('NSE,E,1,','NSE,E,bad,').replace('NSE,E,2,','NSE,E,bad,'),{now}),/No matched/);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
test('registry accepts canonical stock ids before regex and preserves CME contract resolution', async () => {
 const {CONFIG}=await import('../src/config.js'); const r=await import('../src/registry.js');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-registry-')), prior=CONFIG.dhanUniverseFile;
 try {
  CONFIG.dhanUniverseFile=path.join(dir,'universe.json'); const data=parseUniverse(fixture,{now});
  for(const i of data.instruments) if(i.kind==='FUT') i.expiry='2099-01-01';
  saveUniverse(CONFIG.dhanUniverseFile,data); r.refreshRegistry(true);
  assert.equal(r.meta('EQ:M&M').quantityUnit,'shares'); assert.equal(r.meta('FUT:BAJAJ-AUTO').lotSize,75);
  assert.equal(r.tickOf('EQ:M&M'),.05); assert.equal(r.rootOf('EQ:M&M'),'EQ:M&M');
  assert.equal(r.isContract('EQ:BAJAJ_AUTO'),false); assert.equal(r.isContract('EQ:BAJAJ-AUTO'),true);
  for(const [sym,root,tick] of [['NQZ6','NQ',.25],['GCZ6','GC',.1]]) {
   assert.equal(r.rootOf(sym),root);assert.equal(r.isContract(sym),true);assert.equal(r.tickOf(sym),tick);
  }
  assert.equal(r.isKnown('EQ:UNKNOWN'),false);assert.equal(r.sessionOf('EQ:M&M').tz,'Asia/Kolkata');
 } finally {CONFIG.dhanUniverseFile=prior;r.refreshRegistry(true);fs.rmSync(dir,{recursive:true,force:true});}
});

test('cached candidate directory rolls futures without another network download', () => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-roll-')),updates=[];
 const universe=new DhanUniverse({file:path.join(dir,'universe.json'),onUpdate:data=>updates.push(data)});
 try {
  universe.candidates=fixture;universe.currentData=parseUniverse(fixture,{now});
  universe.roll(Date.parse('2026-10-27T10:01:00Z'));
  assert.equal(updates.length,1);assert.equal(updates[0].instruments.find(i=>i.id==='FUT:M&M').securityId,'102');
  universe.roll(Date.parse('2026-10-27T10:02:00Z'));assert.equal(updates.length,1);
 } finally {universe.stop();fs.rmSync(dir,{recursive:true,force:true});}
});
