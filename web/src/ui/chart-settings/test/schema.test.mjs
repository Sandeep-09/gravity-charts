import test from 'node:test';
import assert from 'node:assert/strict';
import '../../layouts/test/browser-stubs.mjs';
const { TABS, settings, findSettings, change, reset } = await import('../schema.js');

const zones = [['America/New_York', 'Exchange (New York)'], ['UTC', 'UTC'], ['local', 'Local']], list = settings(zones);
const chart = s => ({ s: { root: 'NQ', tf: 300, grid: false, ...s }, panes: [{ auto: true }], calls: [], setOpt(k, v) { this.s[k] = v; this.calls.push(k); }, setHours(v) { this.s.hours = v; }, resetPrice() { this.panes[0].auto = true; }, emit() {} });
const app = () => ({ state: { theme: 'dark', colorPreset: 'gocharting', tz: 'local' }, crosshairMode: 'crosshair', save() {}, renderDrawbar() {}, applyCursor() {},
  setTheme(v) { this.state.theme = v; }, setColorPreset(v) { this.state.colorPreset = v; }, setLightMode(v) { this.state.lightMode = v; }, setTz(v) { this.state.tz = v; } });

test('a chart saved before these settings existed reads as the defaults', () => {
  const ctx = { app: app(), ch: chart({}) };
  for (const s of list) assert.equal(s.get(ctx), s.def, s.id);
  assert.equal(list.find(s => s.id === 'grid').get({ app: app(), ch: chart({ grid: true }) }), 'h', 'the old grid switch drew horizontal lines');
});
test('every setting has a tab, a unique id, and a default among its options', () => {
  assert.equal(new Set(list.map(s => s.id)).size, list.length);
  for (const s of list) { assert.ok(TABS.some(t => t[0] === s.tab)); if (s.options) assert.ok(s.options.some(o => o[0] === s.def), s.id); }
});
test('every setting keeps a changed value, and reset brings the default back', () => {
  for (const s of list) {
    const a = app(), ch = chart({}), other = s.type === 'toggle' ? !s.def : s.options.find(o => o[0] !== s.def)[0];
    change(s, a, [ch], other); assert.equal(s.get({ app: a, ch }), other, s.id);
    reset([s], a, [ch]); assert.equal(s.get({ app: a, ch }), s.def, s.id);
  }
});
test('search looks at labels, extra words, options and tab names', () => {
  const ids = q => findSettings(list, q).map(s => s.id);
  assert.deepEqual(ids('overnight'), ['session', 'shade']); assert.deepEqual(ids('fast'), ['light']);
  assert.deepEqual(ids('trading hours zone'), ['tz']); assert.deepEqual(ids('zzz'), []);
  assert.equal(ids('').length, list.length);
});
test('one change can go to every chart; unchanged charts are left alone', () => {
  const a = chart({}), b = chart({ volume: false }), vol = list.find(s => s.id === 'volume');
  change(vol, app(), [a, b], false);
  assert.deepEqual([a.s.volume, b.s.volume, a.calls.length, b.calls.length], [false, false, 1, 0]);
});
test('regular hours are off, with a reason, where there are none', () => {
  const s = list.find(x => x.id === 'session');
  assert.equal(s.off({ ch: chart({}) }), null); assert.match(s.off({ ch: chart({ root: 'NIFTY' }) }), /NSE/);
});
