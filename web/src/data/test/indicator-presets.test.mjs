import test from 'node:test';
import assert from 'node:assert/strict';
import { IndicatorPresets, cleanName } from '../indicator-presets.js';

const memory = (value = null, ok = true) => ({ value, get() { return this.value == null ? null : JSON.parse(this.value); }, set(_, v) { if (ok) this.value = JSON.stringify(v); return ok; } });

test('defaults and templates are kept per indicator', () => {
  const p = new IndicatorPresets(memory());
  assert.equal(p.saveDefault('ind:cvd', { inputs: { a: 1 } }), true);
  assert.equal(p.defaultFor('study:cvd'), null);
  assert.equal(p.saveTemplate('ind:cvd', '  Night   view ', { inputs: { a: 2 } }), 'saved');
  assert.equal(p.saveTemplate('ind:cvd', 'night VIEW', { inputs: { a: 3 } }), 'replaced');
  assert.deepEqual(p.templates('ind:cvd'), [{ inputs: { a: 3 }, name: 'night VIEW' }]);
  p.deleteTemplate('ind:cvd', 'night VIEW'); p.clearDefault('ind:cvd');
  assert.deepEqual([p.templates('ind:cvd'), p.defaultFor('ind:cvd')], [[], null]);
});
test('bad names, a full store and damaged data do no harm', () => {
  assert.equal(new IndicatorPresets(memory()).saveTemplate('k', '   ', {}), 'unnamed');
  assert.equal(new IndicatorPresets(memory(null, false)).saveTemplate('k', 'a', {}), 'failed');
  assert.equal(cleanName('x'.repeat(99)).length, 40);
  const p = new IndicatorPresets(memory('{"defaults":[1],"templates":{"k":[null,{"name":5},{"name":"ok"}]}}'));
  assert.equal(p.defaultFor('0'), null); assert.equal(p.defaultFor('toString'), null); assert.deepEqual(p.templates('k'), [{ name: 'ok' }]);
});
