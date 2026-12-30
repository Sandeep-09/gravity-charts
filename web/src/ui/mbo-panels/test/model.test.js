import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weightedBook, placement, mergePoints, segments, selectLarge, updateEvents } from '../model.js';
import { FakeSource } from './fake.js';

const book = {ts:123, bids:[[99,12,2,[['a',8],['b',4]]],[98,4,1,[['c',4]]]],
  asks:[[101,8,1,[['d',8]]],[104,20,1,[['e',20]]]]};

test('weights are measured from mid, with zero contribution at the radius', () => {
  // mid 100. Bid = 12 × 3/4 + 4 × 1/2, ask = 8 × 3/4.
  assert.deepEqual(weightedBook(book,4), [123,11,6,5/17]);
  assert.deepEqual(weightedBook(book,4,{min:8,max:8}), [123,6,6,0]);
});
test('one-sided, crossed, incomplete filtered and empty results stay blank', () => {
  const gap = [123,null,null,null];
  assert.deepEqual(weightedBook({...book,bids:[]},4), gap);
  assert.deepEqual(weightedBook({...book,bids:[[102,8]]},4), gap);
  assert.deepEqual(weightedBook({...book,bids:[[99,8]]},4,{min:4}), gap);
  assert.deepEqual(weightedBook(book,4,{min:10}), gap);
  assert.deepEqual(weightedBook(book,1), gap);
});
test('live points overwrite history, nulls and missing intervals split lines', () => {
  const a = [0,4,4,0], b = [1000,3,1,.5], c = [3000,1,3,-.5], d = [6000,1,1,0];
  const points = mergePoints([a,[1000,null,null,null],c], [b,[2000,null,null,null],d]);
  assert.deepEqual(segments(points), [[a,b],[c],[d]]);
  assert.deepEqual(segments([]), []);
  assert.equal(mergePoints(Array.from({length:900},(_,i)=>[i,1,1,0]),[])[0][0],300);
});
test('queue converts UTC and exact ticks without silently rounding', () => {
  assert.deepEqual(placement(21000.25,.25,1,'1970-01-01T00:01'), {side:1,pt:84001,t:60000});
  assert.deepEqual(placement(10.1,.1,-1,''), {side:-1,pt:101});
  assert.throws(() => placement(10.15,.1,1));
  assert.throws(() => placement(10,.1,1,'invalid'));
});
test('ids replace at most once, stale revisions lose and filters combine', () => {
  const a = {k:'large',id:'a',t:1,t2:1,side:1,state:'resting',size:80};
  const b = {...a,id:'b',t:2,side:-1};
  const change = {...a,t2:4,state:'pulled'};
  const list = updateEvents([a],[change,b,a],'large');
  assert.deepEqual(list,[b,change]);
  assert.deepEqual(selectLarge(list,{side:1,min:80,state:'pulled'}),[change]);
  assert.deepEqual(selectLarge(list,{side:1,min:81}),[]);
  assert.equal(updateEvents([],Array.from({length:500},(_,id)=>({...a,id,t:id})),'large').at(-1).t,200);
});
test('ended strong marks disappear', () => {
  const e = {id:1,k:'strong',active:true,t:2};
  assert.deepEqual(updateEvents([e],[{...e,active:false}],'strong'),[]);
});
test('demo source accepts place wire format and stops subscriptions', async () => {
  const source = new FakeSource();
  const stop = source.watch('NQ',{queue:{}},()=>{});
  assert.equal(source.watches.size,1);
  const data = await source.get('/api/mbo/queue',{symbol:'NQ',place:'1,84000'},new AbortController().signal);
  assert.equal(data.place.ordersAhead,8);
  stop();
  assert.equal(source.watches.size,0);
});
