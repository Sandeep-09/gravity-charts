import test from 'node:test';
import assert from 'node:assert/strict';
import { lineBreak, kagi, pointFigure, closedCount, niceSize, averageRange } from '../types/builders.js';

const closes = (...cs) => cs.map((c, i) => ({ t: i * 60000, o: c, h: c, l: c, c }));

test('three-line break extends on a new extreme and reverses past three lines', () => {
  // 10→11→12→13 make three up lines; 11 is inside them; 9 is below the lowest (10), so one down line from 12 to 9
  const out = lineBreak(closes(10, 11, 12, 13, 11, 9, 8, 12.5));
  assert.deepEqual(out.map(l => [l.o, l.c, l.up]), [[10, 11, true], [11, 12, true], [12, 13, true], [12, 9, false], [9, 8, false]]);
  assert.deepEqual(out.map(l => [l.i0, l.i]), [[0, 1], [2, 2], [3, 3], [4, 5], [6, 6]]);
  // 13.5 clears the highest of the last three lines (13): the up line starts at the last line's open, 9
  assert.deepEqual(lineBreak(closes(10, 11, 12, 13, 11, 9, 8, 13.5)).at(-1), { i0: 7, i: 7, o: 9, c: 13.5, up: true });
});
test('an unchanged close or a close on the extreme draws no line', () => {
  assert.deepEqual(lineBreak(closes(10, 10, 10)), []);
  assert.equal(lineBreak(closes(10, 11, 11, 10), { lines: 1 }).length, 1);
});

test('Kagi turns only after the reversal amount and changes thickness at the previous turn', () => {
  // up 10→14, down to 11 (3 back), up to 16 through the shoulder 14, down to 9 through the waist 11
  const out = kagi(closes(10, 11, 14, 13, 11, 12, 16, 9), { reversal: 2 });
  assert.deepEqual(out.map(l => [l.from, l.to, l.up, l.i]), [[10, 14, true, 2], [14, 11, false, 4], [11, 16, true, 6], [16, 9, false, 7]]);
  assert.deepEqual(out.map(l => l.parts), [
    [{ from: 10, to: 14, thick: true }], [{ from: 14, to: 11, thick: true }],
    [{ from: 11, to: 16, thick: true }],
    [{ from: 16, to: 11, thick: true }, { from: 11, to: 9, thick: false }],
  ]);
});
test('a thin Kagi line turns thick above the last shoulder, and percent uses the extreme', () => {
  const out = kagi(closes(100, 90, 95, 80, 97), { reversal: 5 });
  assert.deepEqual(out.at(-1).parts, [{ from: 80, to: 95, thick: false }, { from: 95, to: 97, thick: true }]);
  // 10% of 200 is 20: 181 does not turn it, 180 does
  assert.equal(kagi(closes(100, 200, 181), { percent: 10 }).length, 1);
  assert.equal(kagi(closes(100, 200, 180), { percent: 10 }).length, 2);
  assert.deepEqual(kagi(closes(1, 2, 3)), []);
});

test('point and figure fills whole boxes and needs three to turn', () => {
  // from 10: 13.9 fills 11..13; 11 is only two boxes down; 10 is three: O at 12, 11, 10; 12.9 is two up; 13 turns
  const out = pointFigure(closes(10, 13.9, 11, 10, 12.9, 13), { box: 1 });
  assert.deepEqual(out.map(c => [c.up, c.lo, c.hi, c.i0, c.i]), [[true, 11, 13, 0, 1], [false, 10, 12, 3, 3], [true, 11, 13, 5, 5]]);
});
test('point and figure by high and low extends before it reverses', () => {
  const bars = [{ o: 10, h: 10, l: 10, c: 10 }, { o: 10, h: 14, l: 9, c: 9 }, { o: 9, h: 15, l: 8, c: 8 }, { o: 8, h: 9, l: 8, c: 8 }];
  const out = pointFigure(bars, { box: 1, method: 'hl' });
  assert.deepEqual(out.map(c => [c.up, c.lo, c.hi]), [[true, 11, 15], [false, 8, 14]]);
});
test('decimal boxes keep to their grid', () => {
  // 0.3 / 0.1 is 2.9999999999999996 in floating point and must still fill box 3
  assert.deepEqual(pointFigure(closes(0.1, 0.3), { box: 0.1 }).map(c => [c.lo, c.hi]), [[2, 3]]);
});

test('only the forming bar is left out', () => {
  const bars = closes(1, 2, 3); // 1 minute bars at 0, 60 s and 120 s
  assert.equal(closedCount(bars, 60, 'NQ', 179999), 2);
  assert.equal(closedCount(bars, 60, 'NQ', 180000), 3);
  assert.equal(closedCount([], 60, 'NQ', 0), 0);
  assert.equal(lineBreak(bars, { end: 2 }).length, 1);
});
test('automatic sizes are round numbers on the tick', () => {
  assert.equal(niceSize(3.2, 0.25), 5);
  assert.equal(niceSize(0.02, 0.25), 0.25);
  assert.equal(niceSize(0), 1);
  // true ranges 2 and 4 (gap from 11 to 15) average 3
  assert.equal(averageRange([{ o: 10, h: 12, l: 10, c: 11 }, { o: 15, h: 15, l: 14, c: 14 }]), 3);
});
