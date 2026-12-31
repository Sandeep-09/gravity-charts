import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateDrawingAt, stepZone, isAlertableDrawing, isZoneDrawing, cleanDrawingRef, drawingSummary,
} from '../drawing-eval.js';

test('horizontal drawings: hline, crossLine and hray domain', () => {
  const hline = { type: 'hline', pts: [{ t: 1000, p: 30050.25 }] };
  assert.deepEqual(evaluateDrawingAt(hline, 0), { kind: 'line', price: 30050.25 });
  assert.deepEqual(evaluateDrawingAt(hline, 999999), { kind: 'line', price: 30050.25 });

  const hray = { type: 'hray', pts: [{ t: 5000, p: 29900 }] };
  assert.equal(evaluateDrawingAt(hray, 4999), null, 'before ray origin');
  assert.deepEqual(evaluateDrawingAt(hray, 5000), { kind: 'line', price: 29900 });
  assert.deepEqual(evaluateDrawingAt(hray, 9000), { kind: 'line', price: 29900 });

  const cross = { type: 'crossLine', pts: [{ t: 2000, p: 4125.5 }] };
  assert.deepEqual(evaluateDrawingAt(cross, 100), { kind: 'line', price: 4125.5 });
});

test('sloped trendline interpolation, projection, bounding and degenerate vertical guard', () => {
  // Anchors: (t=1000, p=100) to (t=2000, p=120) -> slope = +0.02 / ms
  const trend = { type: 'trend', pts: [{ t: 1000, p: 100 }, { t: 2000, p: 120 }], extend: true };
  assert.equal(evaluateDrawingAt(trend, 500), null, 'before left anchor when not extended left');
  assert.deepEqual(evaluateDrawingAt(trend, 1000), { kind: 'line', price: 100 });
  assert.deepEqual(evaluateDrawingAt(trend, 1500), { kind: 'line', price: 110 });
  assert.deepEqual(evaluateDrawingAt(trend, 2000), { kind: 'line', price: 120 });
  assert.deepEqual(evaluateDrawingAt(trend, 2500), { kind: 'line', price: 130 }, 'projected forward');

  const bounded = { ...trend, extend: false };
  assert.equal(evaluateDrawingAt(bounded, 2500), null, 'bounded stops at right anchor');
  assert.deepEqual(evaluateDrawingAt(bounded, 1250), { kind: 'line', price: 105 });

  const ext = { type: 'extendedLine', pts: [{ t: 1000, p: 100 }, { t: 2000, p: 120 }] };
  assert.deepEqual(evaluateDrawingAt(ext, 500), { kind: 'line', price: 90 }, 'extended left too');

  const vertical = { type: 'trend', pts: [{ t: 1000, p: 100 }, { t: 1000, p: 120 }] };
  assert.equal(evaluateDrawingAt(vertical, 1000), null, 'vertical segment has undefined price(t)');
});

test('ray respects direction from anchor 0 through anchor 1', () => {
  const fwd = { type: 'ray', pts: [{ t: 1000, p: 100 }, { t: 2000, p: 110 }] };
  assert.equal(evaluateDrawingAt(fwd, 900), null);
  assert.deepEqual(evaluateDrawingAt(fwd, 3000), { kind: 'line', price: 120 });

  const rev = { type: 'ray', pts: [{ t: 2000, p: 110 }, { t: 1000, p: 100 }] };
  assert.equal(evaluateDrawingAt(rev, 2100), null);
  assert.deepEqual(evaluateDrawingAt(rev, 0), { kind: 'line', price: 90 });
});

test('parallel channel and disjoint channel compute exact upper and lower bounds', () => {
  // Base line: (0, 100) -> (1000, 110) => base(t) = 100 + 0.01*t
  // Anchor 3: (500, 125) => base(500) = 105, offset = +20 => line2(t) = 120 + 0.01*t
  const par = {
    type: 'parallelLine',
    pts: [{ t: 0, p: 100 }, { t: 1000, p: 110 }, { t: 500, p: 125 }],
    extend: true,
  };
  assert.deepEqual(evaluateDrawingAt(par, 500), { kind: 'zone', lo: 105, hi: 125 });
  assert.deepEqual(evaluateDrawingAt(par, 2000), { kind: 'zone', lo: 120, hi: 140 });

  // Disjoint channel: line1 (0, 100)->(1000, 110), line2 (0, 120)->(1000, 120)
  // At t=500: 105 & 120; at t=3000: 130 & 120 (crossed!) -> lo=120, hi=130
  const dis = {
    type: 'disjointChannel',
    pts: [{ t: 0, p: 100 }, { t: 1000, p: 110 }, { t: 0, p: 120 }, { t: 1000, p: 120 }],
    extend: true,
  };
  assert.deepEqual(evaluateDrawingAt(dis, 500), { kind: 'zone', lo: 105, hi: 120 });
  assert.deepEqual(evaluateDrawingAt(dis, 3000), { kind: 'zone', lo: 120, hi: 130 });
});

test('rectangle, flatChannel and fibRetracement hand-worked levels', () => {
  const rect = { type: 'rect', pts: [{ t: 100, p: 250 }, { t: 500, p: 200 }], extend: true };
  assert.equal(evaluateDrawingAt(rect, 50), null);
  assert.deepEqual(evaluateDrawingAt(rect, 300), { kind: 'zone', lo: 200, hi: 250 });
  assert.deepEqual(evaluateDrawingAt(rect, 900), { kind: 'zone', lo: 200, hi: 250 });
  assert.equal(evaluateDrawingAt({ ...rect, extend: false }, 900), null);

  // Fib retracement from 200 to 100 at 0.618: 200 + (100 - 200) * 0.618 = 138.2
  const fib = { type: 'fibRetracement', pts: [{ t: 0, p: 200 }, { t: 1000, p: 100 }], levelRatio: 0.618, extend: true };
  const res = evaluateDrawingAt(fib, 1500);
  assert.equal(res.kind, 'line');
  assert.ok(Math.abs(res.price - 138.2) < 1e-9);
});

test('stepZone detects enter, exit, above, below and edge crossings cleanly', () => {
  const zone = { lo: 100, hi: 110 };
  // Enter from below
  assert.deepEqual(stepZone(-1, 100, zone, 'enter'), { pos: 0, dir: 1, level: 100 });
  // Stay inside -> no fire
  assert.deepEqual(stepZone(0, 105, zone, 'enter'), { pos: 0, dir: 0, level: null });
  // Enter from above
  assert.deepEqual(stepZone(1, 110, zone, 'enter'), { pos: 0, dir: -1, level: 110 });
  // Exit upward / downward
  assert.deepEqual(stepZone(0, 111, zone, 'exit'), { pos: 1, dir: 1, level: 110 });
  assert.deepEqual(stepZone(0, 99, zone, 'exit'), { pos: -1, dir: -1, level: 100 });
  // Above / below
  assert.deepEqual(stepZone(0, 111, zone, 'above'), { pos: 1, dir: 1, level: 110 });
  assert.deepEqual(stepZone(0, 99, zone, 'above'), { pos: -1, dir: 0, level: null });
  assert.deepEqual(stepZone(0, 99, zone, 'below'), { pos: -1, dir: -1, level: 100 });
  // Cross either edge
  assert.deepEqual(stepZone(-1, 101, zone, 'cross'), { pos: 0, dir: 1, level: 100 });
  assert.deepEqual(stepZone(1, 109, zone, 'cross'), { pos: 0, dir: -1, level: 110 });
});

test('alertable drawing validation and summary formatting', () => {
  assert.equal(isAlertableDrawing({ type: 'trend', pts: [{ t: 1, p: 10 }, { t: 2, p: 20 }] }), true);
  assert.equal(isAlertableDrawing({ type: 'trend', pts: [{ t: 1, p: 10 }] }), false);
  assert.equal(isAlertableDrawing({ type: 'text', pts: [{ t: 1, p: 10 }] }), false);
  assert.equal(isZoneDrawing({ type: 'rect' }), true);
  assert.equal(isZoneDrawing({ type: 'trend' }), false);

  const cleaned = cleanDrawingRef({ id: 7, type: 'fibRetracement', name: 'Fib A', pts: [{ t: 1, p: 10 }, { t: 2, p: 20 }], levelRatio: 0.5 });
  assert.equal(cleaned.id, 7);
  assert.equal(drawingSummary(cleaned, 'above'), 'crosses above Fib A (50%)');
});
