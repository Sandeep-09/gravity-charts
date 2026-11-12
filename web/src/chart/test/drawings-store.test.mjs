// Persistence helpers: legacy migration, per-timeframe visibility, templates and tool defaults.
import test from 'node:test';
import assert from 'node:assert/strict';

// a minimal localStorage so the store helpers can be exercised outside the browser
const mem = new Map();
globalThis.localStorage = {
  getItem: k => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: k => { mem.delete(k); },
};

const S = await import('../drawings/store.js');
const { defaultLevels } = await import('../drawings/levels.js');

test('ids increase and stay numeric', () => {
  const a = S.newId();
  const b = S.newId();
  assert.ok(Number.isFinite(a));
  assert.ok(b > a);
});

test('points accept arrays, objects and the older field names', () => {
  assert.deepEqual(S.normalizePoint([1000, 25.5]), { t: 1000, p: 25.5 });
  assert.deepEqual(S.normalizePoint({ t: 5, p: 6 }), { t: 5, p: 6 });
  assert.deepEqual(S.normalizePoint({ time: 7, price: 8 }), { t: 7, p: 8 });
  assert.deepEqual(S.normalizePoint({ x: 9, y: 10 }), { t: 9, p: 10 });
  assert.deepEqual(S.normalizePoint(null), { t: 0, p: 0 });
});

test('a saved two-point trend line loads unchanged', () => {
  const item = S.normalizeItem({ id: 42, type: 'trend', pts: [{ t: 100, p: 200 }, { t: 300, p: 400 }], color: '#ff0000', width: 3 });
  assert.equal(item.id, 42);
  assert.equal(item.type, 'trend');
  assert.equal(item.color, '#ff0000');
  assert.equal(item.width, 3);
  assert.deepEqual(item.pts, [{ t: 100, p: 200 }, { t: 300, p: 400 }]);
  assert.equal(item.name, 'Trend Line');
  assert.equal(item.locked, false);
  assert.equal(item.hidden, false);
});

test('the six legacy tools migrate: a one-point trend line becomes a horizontal line', () => {
  const one = S.normalizeItem({ type: 'trend', pts: [{ t: 10, p: 20 }] });
  assert.equal(one.type, 'hline');
  assert.equal(one.name, 'Horizontal Line');
  assert.equal(one.pts.length, 1);
  assert.equal(S.normalizeItem({ type: 'rect', pts: [[1, 2]], name: 'My box' }).name, 'My box');
  const rect = S.normalizeItem({ type: 'rect', pts: [{ t: 1, p: 2 }, { t: 3, p: 4 }] });
  assert.equal(rect.type, 'rect');
  const text = S.normalizeItem({ type: 'text', pts: [{ t: 1, p: 2 }], text: 'hi' });
  assert.equal(text.text, 'hi');
  const measure = S.normalizeItem({ type: 'measure', pts: [{ t: 1, p: 2 }] });
  assert.equal(measure.type, 'measure');   // measure is never coerced
});

test('an unknown tool type is kept read-only instead of being dropped', () => {
  const item = S.normalizeItem({ type: 'madeUpTool', pts: [[1, 2]], name: 'Old thing' });
  assert.equal(item.type, 'madeUpTool');
  assert.equal(item.readonly, true);
  assert.equal(item.name, 'Old thing');
});

test('normalisation fills defaults, ids and level lists', () => {
  const item = S.normalizeItem({ type: 'fibRetracement', pts: [{ t: 1, p: 2 }, { t: 3, p: 4 }] });
  assert.ok(Number.isFinite(item.id));
  assert.equal(item.style, 'solid');
  assert.equal(item.textSize, 12);
  assert.equal(item.levels.length, defaultLevels('fibRetracement').length);
  assert.equal(item.align, 'left');
  assert.equal(item.src, '');
  assert.equal(S.normalizeItem({ type: 'note', pts: [[1, 2]], levels: [{ v: 0.5, label: '50', color: '#abc123' }] }).levels[0].v, 0.5);
  assert.equal(S.normalizeItem(null), null);
  assert.equal(S.normalizeItem({}), null);
  assert.deepEqual(S.normalizeList([{ type: 'trend', pts: [[1, 2], [3, 4]] }, null, 5]).length, 1);
  assert.deepEqual(S.normalizeList('nope'), []);
});

test('timeframe visibility', () => {
  assert.equal(S.visibleOnTf({}, 300), true);
  assert.equal(S.visibleOnTf({ hidden: true }, 300), false);
  assert.equal(S.visibleOnTf({ tfs: [60, 300] }, 300), true);
  assert.equal(S.visibleOnTf({ tfs: [60] }, 300), false);
  assert.deepEqual(S.normalizeTfs('all'), null);
  assert.deepEqual(S.normalizeTfs([300, '60', 60, 'x', -1]), [60, 300]);
  assert.deepEqual(S.normalizeTfs([]), null);
});

test('drawings saved by the older build are read from their per-symbol key', () => {
  localStorage.setItem('gravity.drawings.NQ', JSON.stringify([{ type: 'hline', pts: [{ t: 1, p: 2 }] }]));
  const legacy = S.readLegacy('NQ');
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].type, 'hline');
  assert.deepEqual(S.readLegacy('GC'), []);
});

test('style copy, apply and clone', () => {
  const src = S.normalizeItem({ type: 'trend', pts: [[1, 2], [3, 4]], color: '#123456', width: 4, fill: '#ffffff', fillAlpha: 0.4, text: 'x', locked: true });
  const style = S.styleOf(src);
  assert.equal(style.color, '#123456');
  assert.equal(style.fillAlpha, 0.4);
  const dst = S.normalizeItem({ type: 'trend', pts: [[5, 6], [7, 8]] });
  S.applyStyle(dst, style);
  assert.equal(dst.color, '#123456');
  assert.equal(dst.width, 4);
  assert.equal(dst.text, 'x');
  const copy = S.cloneItem(src);
  assert.notEqual(copy.id, src.id);
  assert.equal(copy.color, '#123456');
  assert.equal(copy.locked, false);
  assert.match(copy.name, /copy$/);
  assert.deepEqual(copy.pts, src.pts);
});

test('serialize and deserialize round-trip a drawing list', () => {
  const list = [S.normalizeItem({ type: 'hline', pts: [{ t: 1, p: 2 }], color: '#abcdef' })];
  const json = S.serialize(list);
  const back = S.deserialize(json);
  assert.equal(back.length, 1);
  assert.equal(back[0].type, 'hline');
  assert.equal(back[0].color, '#abcdef');
  assert.deepEqual(S.deserialize('not json'), []);
  assert.deepEqual(S.deserialize(null), []);
});

test('templates save, overwrite by name and delete', () => {
  localStorage.removeItem('gravity.drawTemplates');
  const saved = S.saveTemplate({ name: 'My fib', type: 'fibRetracement', style: { color: '#ff0000', width: 2 } });
  assert.equal(saved.length, 1);
  assert.equal(S.loadTemplates()[0].name, 'My fib');
  const again = S.saveTemplate({ name: 'My fib', type: 'fibRetracement', style: { color: '#00ff00' } });
  assert.equal(again.length, 1);
  assert.equal(S.loadTemplates()[0].style.color, '#00ff00');
  S.saveTemplate({ name: 'Other', type: 'trend', style: {} });
  assert.equal(S.loadTemplates().length, 2);
  const left = S.deleteTemplate(S.loadTemplates()[0].id);
  assert.equal(left.length, 1);
  assert.equal(S.loadTemplates()[0].name, 'Other');
});

test('per-tool default styles', () => {
  localStorage.removeItem('gravity.drawDefaults');
  assert.deepEqual(S.loadDefaults(), {});
  assert.equal(S.initialStyle('trend'), null);
  const item = S.normalizeItem({ type: 'trend', pts: [[1, 2], [3, 4]], color: '#aa0000', width: 5 });
  S.setToolDefault('trend', item);
  const style = S.initialStyle('trend');
  assert.equal(style.color, '#aa0000');
  assert.equal(style.width, 5);
  S.clearToolDefault('trend');
  assert.equal(S.initialStyle('trend'), null);
});

test('image sources are limited to URLs and small data URLs', () => {
  assert.equal(S.validImageSource('https://example.com/a.png').ok, true);
  assert.equal(S.validImageSource('http://example.com/a.png').ok, true);
  assert.equal(S.validImageSource('data:image/png;base64,' + 'A'.repeat(64)).ok, true);
  assert.equal(S.validImageSource('javascript:alert(1)').ok, false);
  assert.equal(S.validImageSource('').ok, false);
  assert.equal(S.validImageSource(null).ok, false);
  const big = 'data:image/png;base64,' + 'A'.repeat(Math.ceil(S.MAX_IMAGE_BYTES * 4 / 3) + 8);
  const res = S.validImageSource(big);
  assert.equal(res.ok, false);
  assert.match(res.reason, /1024 KB/);
  assert.equal(S.MAX_IMAGE_BYTES, 1024 * 1024);
});
