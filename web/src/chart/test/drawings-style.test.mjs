// Fib/Gann level lists and the colour helpers used by the quick bar and settings dialog.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVEL_COLORS, STYLE_DEFAULT, FIB_RETRACEMENT, FIB_TIME, FIB_CIRCLE, SPEED_FAN, GANN_FAN, GANN_BOX,
  levelColor, makeLevels, defaultLevels, normalizeLevels, levelPrice,
} from '../drawings/levels.js';
import { toHex, withAlpha } from '../drawings/color.js';

test('level colours cycle through the palette', () => {
  assert.equal(LEVEL_COLORS.length, 8);
  assert.equal(levelColor(0), LEVEL_COLORS[0]);
  assert.equal(levelColor(8), LEVEL_COLORS[0]);
  assert.equal(levelColor(9), LEVEL_COLORS[1]);
  assert.equal(levelColor(-1), LEVEL_COLORS[1]);
});

test('default level lists per tool', () => {
  assert.equal(defaultLevels('fibRetracement').length, FIB_RETRACEMENT.length);
  assert.equal(defaultLevels('fibCircles').length, FIB_CIRCLE.length);
  assert.equal(defaultLevels('fibTimeZone').length, FIB_TIME.length);
  assert.equal(defaultLevels('gannFan').length, GANN_FAN.length);
  assert.equal(defaultLevels('gannBox').length, GANN_BOX.length);
  assert.equal(defaultLevels('speedFan').length, SPEED_FAN.length);
  assert.equal(defaultLevels('speedArcs').length, SPEED_FAN.length);
  assert.deepEqual(defaultLevels('trend'), []);
  assert.deepEqual(defaultLevels('unknownTool'), []);
  const fib = defaultLevels('fibRetracement');
  assert.deepEqual(fib.map(l => l.v).slice(0, 3), [0, 0.236, 0.382]);
  assert.ok(fib.every(l => l.on === true && typeof l.color === 'string' && typeof l.label === 'string'));
});

test('normalizeLevels keeps saved values and repairs missing fields', () => {
  const list = normalizeLevels([{ v: '0.5' }, { v: 0.61, label: 'Golden', color: '#ff0000', on: false }, { nope: 1 }], 'fibRetracement');
  assert.equal(list.length, 2);
  assert.equal(list[0].v, 0.5);
  assert.equal(list[0].label, '0.5');
  assert.ok(list[0].color);
  assert.equal(list[1].label, 'Golden');
  assert.equal(list[1].on, false);
  assert.equal(normalizeLevels(null, 'fibCircles').length, FIB_CIRCLE.length);
  assert.equal(normalizeLevels([], 'fibCircles').length, FIB_CIRCLE.length);
  assert.equal(normalizeLevels(undefined, 'trend').length, 0);
});

test('makeLevels assigns colours in order', () => {
  const made = makeLevels([{ v: 0, label: '0' }, { v: 1, label: '1' }]);
  assert.equal(made[0].color, LEVEL_COLORS[0]);
  assert.equal(made[1].color, LEVEL_COLORS[1]);
  assert.equal(made[0].on, true);
  assert.equal(makeLevels([{ v: 0, label: '0' }], false)[0].color, null);
});

test('fib prices interpolate between the two anchors', () => {
  assert.equal(levelPrice(100, 200, 0), 100);
  assert.equal(levelPrice(100, 200, 1), 200);
  assert.equal(levelPrice(100, 200, 0.5), 150);
  assert.equal(levelPrice(200, 100, 0.5), 150);
});

test('the default style is complete', () => {
  for (const k of ['color', 'width', 'style', 'fill', 'fillAlpha', 'text', 'textSize']) assert.ok(k in STYLE_DEFAULT, k);
  assert.equal(STYLE_DEFAULT.width, 1.5);
  assert.equal(STYLE_DEFAULT.style, 'solid');
});

test('toHex normalises every colour form the tools accept', () => {
  assert.equal(toHex('#ABCDEF'), '#abcdef');
  assert.equal(toHex('#abc'), '#aabbcc');
  assert.equal(toHex('#11223344'), '#112233');
  assert.equal(toHex('rgb(255, 0, 16)'), '#ff0010');
  assert.equal(toHex('rgba(0, 128, 255, 0.5)'), '#0080ff');
  assert.equal(toHex(''), '#d97757');
  assert.equal(toHex(null), '#d97757');
  assert.equal(toHex('not a colour'), '#d97757');
});

test('withAlpha returns css rgba for hex colours and passes others through', () => {
  assert.equal(withAlpha('#ff8000', 0.5), 'rgba(255,128,0,0.50)');
  assert.equal(withAlpha('#000000', 2), 'rgba(0,0,0,1.00)');
  assert.equal(withAlpha('#000000', -1), 'rgba(0,0,0,0.00)');
  assert.equal(withAlpha('red', 0.5), 'red');
  assert.equal(withAlpha('rgba(1,2,3,.4)', 0.5), 'rgba(1,2,3,.4)');
});
