import test from 'node:test';
import assert from 'node:assert/strict';
import { applyIndexPrice, markIndexHistory } from './index-price.js';
import { barTime } from '../util.js';
const ts = Date.UTC(2026,10,12,4,0);
test('index observations build candles without trades, volume or footprint', () => {
  const bars = [];
  assert.equal(applyIndexPrice(bars,{t:ts,price:25000},60,'NIFTY_SPOT'),1);
  applyIndexPrice(bars,{t:ts+1000,price:25020},60,'NIFTY_SPOT');
  applyIndexPrice(bars,{t:ts+2000,price:24990},60,'NIFTY_SPOT');
  assert.deepEqual([bars[0].o,bars[0].h,bars[0].l,bars[0].c],[25000,25020,24990,24990]);
  assert.equal(bars[0].v,null); assert.equal(bars[0].bv,null); assert.equal(bars[0].n,0); assert.deepEqual(bars[0].fp,[]);
  assert.equal(bars[0].flowCoverage,'unavailable');
  assert.equal(applyIndexPrice(bars,{t:ts+60000,price:25030},60,'NIFTY_SPOT'),1);
});
test('index merges minute OHLC after reconnect and ignores older close', () => {
  const bars = [], t=barTime(ts,300,'NIFTY_SPOT');
  applyIndexPrice(bars,{t:t+30000,price:25010,bar:{t,o:25000,h:25040,l:24980,c:25010}},300,'NIFTY_SPOT');
  applyIndexPrice(bars,{t:t+20000,price:25005},300,'NIFTY_SPOT');
  assert.deepEqual([bars[0].o,bars[0].h,bars[0].l,bars[0].c],[25000,25040,24980,25010]);
  assert.equal(applyIndexPrice(bars,{t:t-600000,price:24000},300,'NIFTY_SPOT'),0); assert.equal(bars.length,1);
  applyIndexPrice(bars,{t,price:NaN},300,'NIFTY_SPOT'); assert.equal(bars.length,1);
});

test('REST candle open and close survive old buffered observations', () => {
  const t=barTime(ts,300,'NIFTY_SPOT');
  const bars=markIndexHistory([{t,o:24900,h:25100,l:24800,c:25050,priceTs:t+40000}],300,'NIFTY_SPOT',t+60000);
  applyIndexPrice(bars,{t:t+30000,price:25010,bar:{t,o:25000,h:25040,l:24980,c:25010}},300,'NIFTY_SPOT');
  assert.deepEqual([bars[0].o,bars[0].h,bars[0].l,bars[0].c],[24900,25100,24800,25050]);
  applyIndexPrice(bars,{t:t+50000,price:25060,bar:{t,o:25000,h:25060,l:24980,c:25060}},300,'NIFTY_SPOT');
  assert.equal(bars[0].o,24900); assert.equal(bars[0].c,25060);
  const historical=markIndexHistory([{t,o:1,h:4,l:1,c:3}],300,'NIFTY_SPOT',t+600000);
  applyIndexPrice(historical,{t:t+50000,price:2},300,'NIFTY_SPOT');assert.equal(historical[0].c,3);
});
