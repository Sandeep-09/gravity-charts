import test from 'node:test';
import assert from 'node:assert/strict';
import { MergedBar, fpRows, mergeBars, sessionDelta } from '../bars.js';

const bar = (t, o, h, l, c, bv, sv, over) => ({ t, o, h, l, c, v: bv + sv, bv, sv, n: 1, fp: [], ...over });
const by3 = (t) => Math.floor(t / 3) * 3;
const hundreds = (t) => Math.floor(t / 100);
const none = { flowCoverage: 'unavailable' };
const deltas = (bars) => bars.map((b) => [b.cvo, b.cvd]);

test('longer bars take the first open, the extremes, the last close and the sums', () => {
  const src = [bar(1, 10, 12, 9, 11, 3, 1), bar(2, 11, 15, 11, 14, 2, 2), bar(3, 14, 14, 8, 9, 0, 5), bar(5, 9, 10, 9, 10, 1, 0)];
  const out = []; mergeBars(out, src, by3);
  assert.deepEqual(out.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v, b.bv, b.sv, b.n]), [[0, 10, 15, 9, 14, 8, 5, 3, 2], [3, 14, 14, 8, 10, 6, 1, 5, 2]]);
  assert.ok(!('flowCoverage' in out[0]));
});

test('footprint rows add up, including those of a live bar that is still changing', () => {
  const live = bar(1, 1, 1, 1, 1, 4, 0, { fpm: new Map([[7, [0, 4]]]), fpDirty: true });
  const src = [bar(0, 1, 1, 1, 1, 3, 2, { fp: [[5, 2, 0], [7, 0, 3]] }), live], out = [];
  mergeBars(out, src, by3);
  assert.deepEqual(fpRows(out[0]), [[5, 2, 0], [7, 0, 7]]);
  live.fpm.set(6, [1, 0]); live.fpDirty = true;
  mergeBars(out, src, by3, 1);
  assert.deepEqual(out[0].fp, [[5, 2, 0], [6, 1, 0], [7, 0, 7]]);
});

test('an update only rebuilds from the bar that changed and keeps bar objects', () => {
  const src = [0, 1, 2, 3, 4, 5].map((t) => bar(t, t, t, t, t, 1, 0)), out = [];
  mergeBars(out, src, by3);
  const [a, b] = out; let touched = 0; a.set = () => { touched++; return a; };
  src.push(bar(6, 6, 9, 6, 6, 1, 0)); src[4].h = 50;
  assert.equal(mergeBars(out, src, by3, 4), 1);
  assert.equal(out[1], b); assert.equal(b.h, 50); assert.equal(touched, 0);
  assert.deepEqual(out.map((x) => x.t), [0, 3, 6]);
});

test('bars without volume stay without volume, and mixed flow is called partial', () => {
  const index = (t) => ({ t, o: 1, h: 1, l: 1, c: 1, v: null, bv: null, sv: null, n: 0, fp: [], volumeAvailable: false, ...none });
  assert.deepEqual((({ v, bv, sv, volumeAvailable, flowCoverage }) => ({ v, bv, sv, volumeAvailable, flowCoverage }))(new MergedBar(0).set([index(0), index(1)])),
    { v: null, bv: null, sv: null, volumeAvailable: false, flowCoverage: 'unavailable' });
  assert.equal(new MergedBar(0).set([bar(0, 1, 1, 1, 1, 0, 0, none), bar(1, 1, 1, 1, 1, 2, 0, { flowCoverage: 'estimated' })]).flowCoverage, 'partial');
});

test('session delta: unknown until an open is loaded, then a running total', () => {
  const src = [bar(50, 1, 1, 1, 1, 5, 2), bar(60, 1, 1, 1, 1, 5, 2), bar(100, 1, 1, 1, 1, 4, 1), bar(110, 1, 1, 1, 1, 0, 2)];
  sessionDelta(src, 0, hundreds, false);
  assert.deepEqual(deltas(src), [[NaN, NaN], [NaN, NaN], [0, 3], [3, 1]]);
  sessionDelta(src, 0, hundreds, true);
  assert.deepEqual(deltas(src), [[0, 3], [3, 6], [0, 3], [3, 1]]);
});

test('session delta: bars without flow are blank and the total runs on, also when resumed after them', () => {
  const src = [bar(0, 1, 1, 1, 1, 9, 0), bar(100, 1, 1, 1, 1, 5, 1), bar(101, 1, 1, 1, 1, 0, 0, none), bar(102, 1, 1, 1, 1, 0, 0, none), bar(103, 1, 1, 1, 1, 1, 3)];
  const want = [[0, 9], [0, 4], [NaN, NaN], [NaN, NaN], [4, 2]];
  for (const from of [0, 1, 2, 3, 4]) { sessionDelta(src, from, hundreds, true); assert.deepEqual(deltas(src), want, `from ${from}`); }
  // a session that opens without flow counts from its first recorded bar
  const quiet = [bar(100, 1, 1, 1, 1, 0, 0, none), bar(101, 1, 1, 1, 1, 2, 1)];
  sessionDelta(quiet, 1, hundreds, true); assert.deepEqual(deltas(quiet)[1], [0, 1]);
  const late = [bar(50, 1, 1, 1, 1, 0, 0, none), bar(51, 1, 1, 1, 1, 2, 1)];
  sessionDelta(late, 0, hundreds, false); sessionDelta(late, 1, hundreds, false);
  assert.deepEqual(deltas(late)[1], [NaN, NaN]);
});
