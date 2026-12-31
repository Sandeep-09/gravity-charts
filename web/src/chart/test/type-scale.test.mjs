import test from 'node:test';
import assert from 'node:assert/strict';
import { scaleMode, toScale, fromScale, fmtScale, paneY, paneValue, scaleRange, tiedSpacing, fitSlots, drawUpright } from '../types/scale.js';
import { to12 } from '../types/clock.js';

test('percent and index are measured from the base price', () => {
  assert.equal(toScale('percent', 200, 210), 5);
  assert.equal(toScale('index', 200, 210), 105);
  assert.equal(fromScale('percent', 200, -10), 180);
  assert.equal(fromScale('index', 200, 90), 180);
  assert.equal(toScale('price', 200, 210), 210);
  assert.equal(fmtScale('percent', 5), '+5.00%');
  assert.equal(fmtScale('percent', -0.0001), '0.00%');
  assert.equal(fmtScale('percent', -1.5), '−1.50%');
  assert.equal(fmtScale('index', 105), '105.00');
});
test('comparing symbols switches prices to percent, but keeps a chosen index scale', () => {
  assert.equal(scaleMode({}), 'price');
  assert.equal(scaleMode({ compare: [{ root: 'GC' }] }), 'percent');
  assert.equal(scaleMode({ scaleMode: 'index', compare: [{ root: 'GC' }] }), 'index');
});
test('an upside-down pane puts high prices at the bottom and reads them back', () => {
  const up = { top: 100, h: 200, lo: 10, hi: 20 }, down = { ...up, flip: true };
  assert.equal(paneY(up, 20), 100); assert.equal(paneY(up, 12.5), 250);
  assert.equal(paneY(down, 20), 300); assert.equal(paneY(down, 12.5), 150);
  assert.equal(paneValue(up, 250), 12.5); assert.equal(paneValue(down, 150), 12.5);
});
test('zooming a range keeps its anchor in place', () => {
  assert.deepEqual(scaleRange(10, 20, 2), [5, 25]);
  assert.deepEqual(scaleRange(10, 20, 0.5, 10), [10, 15]);
});
test('tied zoom shows more bars for a taller range and stops with the bar width limit', () => {
  assert.deepEqual(tiedSpacing(10, 2, 1, 420), { spacing: 5, factor: 2 });
  // 10 px / 20 would be 0.5 px: held at 1 px, so the price may only grow 10 times
  assert.deepEqual(tiedSpacing(10, 20, 1, 420), { spacing: 1, factor: 10 });
});
test('a time range fills the plot after an interval change', () => {
  // slots 49.5 to 99.5 of 100 bars over 500 px: 10 px each, right edge half a bar after the last centre
  assert.deepEqual(fitSlots(49.5, 99.5, 100, 500, 1, 420), { spacing: 10, ro: 0 });
  assert.deepEqual(fitSlots(0, 1000, 100, 500, 1, 420), { spacing: 1, ro: 900.5 });
});
test('layers without upside-down support are mirrored and their text is mirrored back', () => {
  const calls = [], ctx = { textBaseline: 'top', save() {}, restore() {}, translate: (...a) => calls.push(['t', ...a]), scale: (...a) => calls.push(['s', ...a]), fillText: (...a) => calls.push([ctx.textBaseline, ...a]), strokeText() {} };
  const p = { top: 10, h: 100, flip: true }, real = ctx.fillText;
  drawUpright(ctx, p, () => { assert.equal(p.flip, false); ctx.fillText('9', 5, 30); });
  // the pane is mirrored around y = 60, the text around its own y = 30
  assert.deepEqual(calls, [['t', 0, 120], ['s', 1, -1], ['t', 0, 60], ['s', 1, -1], ['bottom', '9', 5, 30]]);
  assert.equal(p.flip, true); assert.equal(ctx.fillText, real);
});
test('12-hour clock', () => {
  assert.equal(to12('13:05'), '1:05 PM');
  assert.equal(to12('00:30:09'), '12:30:09 AM');
  assert.equal(to12('12:00'), '12:00 PM');
  assert.equal(to12('Wed, 30 Dec 2026 09:15'), 'Wed, 30 Dec 2026 9:15 AM');
  assert.equal(to12('Wed, 30 Dec 2026'), 'Wed, 30 Dec 2026');
});
