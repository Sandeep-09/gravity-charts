import test from 'node:test';
import assert from 'node:assert/strict';
import { createMboSource, fakeMboSource } from '../mbo-tools.js';
import { setTimeout as wait } from 'node:timers/promises';

const exact = { mode: 'exact' };
const caps = { symbol: 'NQZ6', mode: 'exact', tools: { large: exact, depth: exact,
  stopruns: { mode: 'unavailable', reason: 'Off' } } };
const ok = data => ({ ok: true, json: () => data });

test('opt-in, shared canonical options, contract routing, reconnect and last unsubscribe', async () => {
  const sockets = [], frames = [], sent = [];
  const source = createMboSource({ retryMs: 1, fetcher: async () => ok(caps), socket() {
    const ws = { send: s => sent.push(JSON.parse(s)), close() { this.closed = true; this.onclose(); } };
    sockets.push(ws);
    return ws;
  } });
  await source.capabilities('NQ');
  assert.equal(sockets.length, 0);
  const a = source.watch('NQ', { kinds: ['stoprun','large'], depth:{min:1,max:5} }, f => frames.push(f));
  const b = source.watch('NQ', { depth:{max:5,min:1}, kinds:['large'] }, f => frames.push(f));
  const c = source.watch('NQ', { depth:{min:9} }, () => {});
  await wait(0);
  assert.equal(sockets.length, 2);
  sockets[0].onopen();
  assert.deepEqual(sent[0], { op:'subscribe', channels:['mbo'], symbol:'NQ', mbo:{kinds:['large'],depth:{min:1,max:5}} });
  for (const symbol of ['GC','NQZ6']) sockets[0].onmessage({data:JSON.stringify({ch:'mbo',symbol})});
  assert.equal(frames.length, 2);
  a(); a();
  assert.ok(!sockets[0].closed);
  sockets[0].onclose();
  await wait(10);
  sockets[2].onopen();
  assert.deepEqual(sent[1],sent[0]);
  b(); c();
  assert.ok(sockets[1].closed && sockets[2].closed);
});

test('no unsupported requests, encodes symbol, omits null filters and filters mixed kinds', async () => {
  const urls = [];
  const source = createMboSource({ fetcher: async url => { urls.push(url); return ok(caps); },
    socket:assert.fail });
  const symbol='EQ:M&M';
  const data=await source.get('events',{symbol,kinds:'stoprun'});
  assert.equal(data.reason,'Off');
  await source.get('/api/mbo/strong',{symbol});
  const off=source.watch(symbol,{kinds:['stoprun']},()=>{});
  await source.get('/api/mbo/events',{symbol,kinds:['large','stoprun']});
  await source.get('depth/history',{symbol,min:10,max:null});
  off();
  assert.deepEqual(urls,['/api/mbo/capabilities?symbol=EQ%3AM%26M','/api/mbo/events?symbol=EQ%3AM%26M&kinds=large',
    '/api/mbo/depth/history?symbol=EQ%3AM%26M&min=10']);
});

test('503 retries are finite, other failures immediate, cancelled watch never connects', async () => {
  let calls=0, status=503;
  const source=createMboSource({retryMs:1,retries:2,fetcher:async()=>{calls++;return {status};},socket:assert.fail});
  await assert.rejects(source.capabilities('GC'),/503/);
  assert.equal(calls,3);
  status=400;
  await assert.rejects(source.capabilities('GC'),/400/);
  assert.equal(calls,4);
  const fake=fakeMboSource({NQ:{capabilities:caps}});
  fake.watch('NQ',{kinds:['large']},assert.fail)();
  await wait(0);
  fake.emit('NQ',{events:[{k:'large'}]});
});

test('abort during backoff prevents retries',async()=>{
  let attempts=0;
  const control=new AbortController();
  const source=createMboSource({fetcher: async url=>{
    if(url.includes('capabilities')) return ok(caps);
    attempts++;
    setTimeout(()=>control.abort(),1);
    return {status:503};
  }});
  await assert.rejects(source.get('large',{symbol:'NQ'},control.signal),{name:'AbortError'});
  assert.equal(attempts,1);
});

test('base marks opt in without sending ordinary event kinds as optional ones', async () => {
  const sockets = [], sent = [];
  const source = createMboSource({ fetcher: async () => ok(caps), socket() {
    const ws = { send: s => sent.push(JSON.parse(s)), close() { this.closed = true; } };
    sockets.push(ws);
    return ws;
  } });
  source.watch('NQ', {}, assert.fail);
  await wait(0);
  assert.equal(sockets.length, 0);
  const a = source.watch('NQ', {base:true}, assert.fail);
  const b = source.watch('NQ', {base:true}, assert.fail);
  await wait(0);
  assert.equal(sockets.length, 1);
  sockets[0].onopen();
  assert.deepEqual(sent[0], { op:'subscribe', channels:['mbo'], symbol:'NQ', mbo:{} });
  a();
  assert.ok(!sockets[0].closed);
  b();
  assert.ok(sockets[0].closed);
});
