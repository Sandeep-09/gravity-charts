import test from 'node:test';
import assert from 'node:assert/strict';
import { heatV, histogram, limits } from '../scale.js';
import { drawCells, drawProfile, inspect, palette, raster, record } from '../render.js';
import { heatInputs } from '../controls.js';
import { THEMES, applyTheme } from '../../theme.js';
import { applySnapshot, takeSnapshot } from '../../indicator-inputs.js';
import { IndicatorPresets } from '../../../data/indicator-presets.js';

test('automatic limits use the 94th and 100th entries out of 100, sensitivity divides both', () => {
  const sizes = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.deepEqual(limits(sizes), { floor: 94, top: 100 });
  assert.deepEqual(limits(sizes, { sensitivity: 2 }), { floor: 47, top: 50 });
  assert.deepEqual(limits(sizes, { sensitivity: 0.5 }), { floor: 188, top: 200 });
  assert.deepEqual(limits([]), { floor: 0, top: 2 });
  assert.deepEqual(limits([7]), { floor: 6, top: 7 });
});

test('typed sizes override automatic limits, with an exclusive floor and saturated ceiling', () => {
  const scale = limits([100], { threshold: 0, ceiling: 6.5 });
  assert.deepEqual(scale, { floor: 0, top: 6.5 });
  assert.equal(heatV(0, scale), -1);
  assert.equal(heatV(6.5, scale), 255);
  assert.equal(heatV(65, scale), 255);
  assert.deepEqual(limits([100], { threshold: 102 }), { floor: 102, top: 103 });
  assert.deepEqual(limits([100], { ceiling: 8 }), { floor: 7, top: 8 });
});

test('histogram bins [0,2), [2,4), [4,6), [6,8] include the upper endpoint', () => {
  assert.deepEqual([...histogram([1, 1.5, 2, 5, 6, 7, 8], 8, 4)], [2, 1, 1, 3]);
  assert.deepEqual([...histogram([], 8, 4)], [0, 0, 0, 0]);
});

function image() {
  return {
    cols: 0, books: [], lo: 99, hi: 101, rows: 3, W: 3, res: 1000, t0: 0,
    scale: { floor: 2, top: 10 }, lut: palette('Two tone'), bestB: [], bestA: [],
    cx: {
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w*h*4) }),
      putImageData(id) { this.pixels = id.data; },
    },
  };
}

test('one- and two-tone pixels follow the active theme, missing columns stay transparent', () => {
  for (const theme of ['light', 'dark']) {
    applyTheme(theme);
    const img = image();
    record(img, 0, { b: [[100, 12]], a: [[101, 10]] });
    record(img, 2, { b: [[99, 2]] });
    raster(img);
    const rgba = (c, row) => [...img.cx.pixels.slice((row*3+c)*4, (row*3+c+1)*4)];
    assert.deepEqual(rgba(0, 0), [...THEMES[theme].fpSell, 179]);
    assert.deepEqual(rgba(0, 1), [...THEMES[theme].fpBuy, 179]);
    for (const r of [0, 1, 2]) assert.deepEqual(rgba(1, r), [0, 0, 0, 0]);
    assert.deepEqual(rgba(2, 2), [0, 0, 0, 0]);
    img.lut = palette('One tone'); raster(img);
    assert.deepEqual(rgba(0, 0), [...THEMES[theme].fpBuy, 179]);
  }
});

test('magnifier preserves peaks on both sides, reads sub-bar times and skips gaps', () => {
  const img = image();
  record(img, 0, { b: [[100, 11]] });
  record(img, 0, { b: [[100, 4]], a: [[100, 7]] });
  record(img, 2, { a: [[100, 56]] });
  const ch = { plotW: 500, bars: [{t: 0}, {t: 2000}], idxAtX: x => x/100 - 0.5,
    tfms: 2000, app: {tz: 'UTC'}, tick: 1, decimals: 0, vAtY: () => 100 };
  const read = x => {
    const text = [];
    const ctx = { save(){}, translate(){}, fillRect(){}, strokeRect(){}, restore(){}, fillText(v){ text.push(v); } };
    inspect(ctx, ch, { top: 0, h: 300 }, img, { magnifier: true }, { x, y: 100 });
    return text.filter(Number.isFinite);
  };
  assert.deepEqual(read(25), [11, 7]);
  assert.deepEqual(read(75), []);
  assert.deepEqual(read(125), [56]);
  assert.deepEqual(read(300), []);
});

test('beads and labels draw only recorded cells, at tick and time centers', () => {
  const img = image(), arcs = [], labels = [];
  record(img, 0, { b: [[100, 10]] });
  const ctx = { save(){}, restore(){}, beginPath(){}, rect(){}, clip(){}, fill(){}, strokeText(){},
    arc(x,y){ arcs.push([x,y]); }, measureText: () => ({width: 12}), fillText(v){ labels.push(v); } };
  drawCells(ctx, img, { style: 'Beads', values: true }, 0, 3, 101, 99, 0, 0, 20, 16, 1);
  assert.deepEqual(arcs, [[10, 24]]);
  assert.deepEqual(labels, [10]);
});

test('profile aligns 5 and 20 units to the right edge at a 1:4 width ratio', () => {
  const bars = [];
  const ctx = { save(){}, restore(){}, beginPath(){}, rect(){}, clip(){}, fillText(){},
    fillRect(...args){ bars.push(args); } };
  drawProfile(ctx, { tick: 1, plotW: 1000, y: (_, p) => 1100 - p*10 },
    { top: 0, h: 200 }, [[[99, 5]], [[101, 20]]], 'Latest book', 1000);
  assert.deepEqual(bars.slice(0, 2), [[966, 105, 34, 9], [864, 85, 136, 9]]);
});

test('named heatmap template restores typed limits and styles, old layouts get defaults', () => {
  const def = { inputs: heatInputs };
  const defaults = Object.fromEntries(heatInputs.map(i => [i.name, i.default]));
  const inputs = { ...defaults, threshold: 3, ceiling: 20, palette: 'Two tone', style: 'Beads', profile: true };
  const data = new Map();
  const presets = new IndicatorPresets({ get: k => data.get(k), set: (k, v) => data.set(k, v) });
  presets.saveTemplate('study:heatmap', 'Depth', takeSnapshot(def, inputs, {}, null));
  assert.deepEqual(applySnapshot(def, defaults, presets.templates('study:heatmap')[0]).inputs, inputs);
  assert.deepEqual(applySnapshot(def, defaults, {inputs: {}}).inputs, {
    threshold: -1, ceiling: -1, palette: 'Classic', style: 'Blocks',
    profile: false, section: false, magnifier: false, values: false,
  });
});

test('blank, whitespace and null thresholds fall back to automatic rather than zero', () => {
  const sizes = [10, 20, 30, 40];
  assert.deepEqual(limits(sizes, { threshold: '', ceiling: 30 }), { floor: 29, top: 30 });
  assert.deepEqual(limits(sizes, { threshold: '   ', ceiling: 30 }), { floor: 29, top: 30 });
  assert.deepEqual(limits(sizes, { threshold: null, ceiling: 30 }), { floor: 29, top: 30 });
  assert.deepEqual(limits(sizes, { threshold: '0', ceiling: 30 }), { floor: 0, top: 30 });
});

test('record preserves the other side best price on partial updates to the same column', () => {
  const img = image();
  img.bestB = new Float64Array(3).fill(NaN);
  img.bestA = new Float64Array(3).fill(NaN);
  record(img, 0, { b: [[99, 10]], a: [[101, 10]] });
  assert.equal(img.bestB[0], 99);
  assert.equal(img.bestA[0], 101);
  record(img, 0, { b: [[100, 12]] });
  assert.equal(img.bestB[0], 100);
  assert.equal(img.bestA[0], 101);
  record(img, 0, { a: [[102, 8]] });
  assert.equal(img.bestB[0], 100);
  assert.equal(img.bestA[0], 102);
  assert.ok(Number.isNaN(img.bestB[1]) && Number.isNaN(img.bestA[1]));
});
