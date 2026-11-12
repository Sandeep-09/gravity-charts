import test from 'node:test';
import assert from 'node:assert/strict';
import { projectResponse, projectFrame } from '../volume-display.js';

test('Nifty comparison uses the reference divisor 10 consistently and only once', () => {
  const input = { symbol: 'NIFTYV6', tick: .1, bars: [{ t: 1000, o: 22500, h: 22501, l: 22499, c: 22500, v: 1214, bv: 602, sv: 612, n: 153, fp: [[225000, 1, 2]] }] };
  const out = projectResponse('bars', input);
  assert.equal(out.bars[0].v, 7891); assert.equal(out.bars[0].bv - out.bars[0].sv, -65);
  assert.deepEqual(out.bars[0].fp, [[225000, 6.5, 13]]);
  assert.equal(out.bars[0].n, 153); assert.equal(out.bars[0].c, 22500);
  assert.deepEqual(projectResponse('bars', out), out);
  assert.equal(input.bars[0].v, 1214); // raw responses/storage remain canonical lots
  const live = projectFrame({ ch: 'trades', symbol: 'NIFTYV6', data: [[1000, 22500, 1, -1, null, 'local:1']] });
  assert.equal(live.data[0][2], 6.5); assert.equal(live.data[0][3], -1);
  assert.equal(projectResponse('trades', { symbol: 'NIFTYV6', trades: [[1000, 22500, 1, -1, null, 'local:1']] }).trades[0][2], live.data[0][2]);
});

test('CME quantities and other numeric fields retain their original values', () => {
  const nq = { symbol: 'NQZ6', bars: [{ v: 15, bv: 10, sv: 5, n: 4, fp: [[120000, 5, 10]] }] };
  assert.deepEqual(projectResponse('bars', nq), nq);
  const gc = { ch: 'book', symbol: 'GCZ6', bids: [[40000, 20, 3]], asks: [[40001, 40, 5]] };
  assert.deepEqual(projectFrame(gc), gc);
});

test('profiles, depth, metadata and bootstrap use the same scale as footprint and tape', () => {
  const symbols = projectResponse('symbols', [{ root: 'NIFTY', symbol: 'NIFTYV6', lotSize: 65, dayVolume: 100, oi: 6500, pointValue: 65 }]);
  assert.equal(symbols[0].dayVolume, 650); assert.equal(symbols[0].oi, 6500);
  assert.equal(symbols[0].pointValue, 65); assert.equal(symbols[0].quantityUnit, 'units/10');
  assert.deepEqual(projectResponse('symbols', symbols), symbols);
  const profile = projectResponse('profile', { symbol: 'NIFTYV6', rows: [[225000, 2, 3]], total: 5, poc: 225000, vah: 225010, val: 224990 });
  assert.deepEqual(profile.rows, [[225000, 13, 19.5]]); assert.equal(profile.total, 32.5); assert.equal(profile.poc, 225000);
  const book = projectFrame({ ch: 'book', symbol: 'NIFTYV6', bids: [[225000, 2, 3]], asks: [[225001, 4, 5]] });
  assert.deepEqual(book.bids, [[225000, 13, 3]]); assert.deepEqual(book.asks, [[225001, 26, 5]]);
  const heat = projectFrame({ ch: 'heat', symbol: 'NIFTYV6', t: 1000, b: [[225000, 2]], a: [[225001, 3]] });
  assert.deepEqual(heat.b, [[225000, 13]]); assert.equal(heat.t, 1000);
  const init = projectResponse('init', { symbol: 'NIFTYV6', symbols: [{ root: 'NIFTY', symbol: 'NIFTYV6', lotSize: 65, dayVolume: 100 }],
    bars: { symbol: 'NIFTYV6', bars: [{ v: 10, bv: 3, sv: 7, fp: [[225000, 7, 3]] }] },
    profile: { symbol: 'NIFTYV6', rows: [[225000, 7, 3]], total: 10 },
    bigtrades: { symbol: 'NIFTYV6', trades: [[1000, 22500, 4, 1, 2, null]] },
    heatmap: { symbol: 'NIFTYV6', cols: [{ t: 1000, b: [[225000, 2]], a: [[225001, 3]] }] } });
  assert.equal(init.bars.bars[0].v, 65); assert.equal(init.bigtrades.trades[0][2], 26);
  assert.equal(init.profile.total, 65); assert.equal(init.heatmap.cols[0].a[0][1], 19.5);
  assert.deepEqual(projectResponse('init', init), init);
  const status = projectFrame({ ch: 'status', symbols: [{ root: 'NIFTY', symbol: 'NIFTYV6', dayVolume: 100, tradesToday: 20, oi: 6500 }] });
  assert.equal(status.symbols[0].dayVolume, 650); assert.equal(status.symbols[0].tradesToday, 20); assert.equal(status.symbols[0].oi, 6500);
});

test('displayed Nifty bubble thresholds are converted back to canonical lots for history requests',async()=>{
  const projection=await import('../volume-display.js');
  assert.equal(typeof projection.canonicalQuantity,'function');
  projectResponse('symbols',[{root:'NIFTY',symbol:'NIFTYV6',lotSize:65}]);
  assert.equal(projection.canonicalQuantity('NIFTY',65),10);
  for(const symbol of ['NQ','GCZ6','EQ:SBIN','FUT:RELIANCE'])assert.equal(projection.canonicalQuantity(symbol,65),65);
  projectResponse('symbols',[{root:'NIFTY',symbol:'NIFTYV6',lotSize:75}]);
  assert.equal(projection.canonicalQuantity('NIFTYV6',75),10);
  projectResponse('symbols',[{root:'NIFTY',symbol:'NIFTYV6',lotSize:65}]);
});
