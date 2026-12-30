import test from 'node:test';
import assert from 'node:assert/strict';
import './browser-stubs.mjs';
import { Emitter } from '../../../util.js';
const { gridMode, setGridMode, countLabel } = await import('../context-menu.js');
const { shotName, shotOptions } = await import('../screenshot.js');
const { LayoutSync } = await import('../sync.js');

test('grid modes keep the old on/off switch working', () => {
  const ch = { s: { grid: true }, setOpt(k, v) { this.s[k] = v; } };
  assert.equal(gridMode(ch.s), 'h');
  setGridMode(ch, 'both'); assert.deepEqual(ch.s, { grid: true, gridMode: 'both' });
  setGridMode(ch, 'none'); assert.equal(gridMode(ch.s), 'none'); assert.equal(ch.s.grid, false);
  ch.setOpt('grid', true); assert.equal(gridMode(ch.s), 'both', 'the Options switch brings the same lines back');
});
test('labels and file names', () => {
  assert.equal(countLabel(1, 'drawing'), '1 drawing'); assert.equal(countLabel(3, 'order-flow study', 'order-flow studies'), '3 order-flow studies');
  assert.equal(shotName('EQ:M&M', 'jpeg', 0), 'gravity-EQ-M-M-1970-01-01T00-00-00.jpg');
  assert.deepEqual(shotOptions({ screenshot: { scale: 2 } }), { area: 'all', scale: 2, type: 'png', title: true, time: false });
});
test('sync moves the other charts once and never echoes back', () => {
  class C extends Emitter { constructor(root, tf) { super(); this.s = { root, tf }; this.n = 0; } setSymbol(r) { this.n++; this.s.root = r; this.emit('settings'); } setTf(t) { this.n++; this.s.tf = t; this.emit('settings'); } }
  const a = new C('NQ', 60), b = new C('GC', 300), app = { charts: [a, b], active: a, ws: {}, save() {} }, sync = new LayoutSync(app);
  sync.attach(a); sync.attach(b);
  a.setTf(900); assert.equal(b.s.tf, 300, 'off by default');
  sync.set('interval', true); assert.equal(b.s.tf, 900); assert.deepEqual(app.ws.sync, { symbol: false, interval: true, time: false });
  b.setTf(60); assert.deepEqual([a.s.tf, a.n, b.n], [60, 2, 2]); assert.equal(a.s.root, 'NQ');
  sync.set('symbol', true); b.setSymbol('NIFTY'); assert.equal(a.s.root, 'NIFTY');
});
