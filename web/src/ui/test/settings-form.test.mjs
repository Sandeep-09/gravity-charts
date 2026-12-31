import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldsHTML, visibilityHTML, templateOptionsHTML, tabOf, readNumber } from '../settings-form.js';
import { INDICATORS, defaultInputs } from '../../indicators/index.js';
import { STUDIES } from '../../chart/studies.js';

const html = (inputs, values = {}, own = {}) => {
  const def = { inputs }, defaults = Object.fromEntries(inputs.map(i => [i.name, i.default]));
  return ['inputs', 'style'].map(t => fieldsHTML(def, t, { inputs: { ...defaults, ...values }, own, defaults }, 'p')).join('');
};

test('every input of every indicator and study appears once, with a real label', () => {
  for (const def of [...Object.values(INDICATORS), ...STUDIES]) {
    const inputs = Object.fromEntries(def.inputs.map(i => [i.name, i.default])), data = { inputs, own: {}, defaults: inputs };
    const out = fieldsHTML(def, 'inputs', data, 'i') + fieldsHTML(def, 'style', data, 's');
    for (const i of def.inputs) assert.ok(out.includes(`data-n="${i.name}"`), `${def.id}.${i.name}`);
    const ids = [...out.matchAll(/<(?:input|select) id="([^"]+)"/g)].map(m => m[1]), labels = [...out.matchAll(/<label for="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(ids, labels, def.id); assert.equal(new Set(ids).size, ids.length);
  }
  assert.ok(defaultInputs('sma'));
});
test('colours go to Style without the indicator doing anything else', () => {
  assert.equal(tabOf({ name: 'x', type: 'color' }), 'style');
  assert.equal(tabOf({ name: 'smooth', type: 'number' }), 'inputs');
  assert.equal(tabOf({ name: 'x', type: 'color', tab: 'inputs' }), 'inputs');
  const out = html([{ name: 'c', label: 'Line', type: 'color', default: 'theme:up' }]);
  assert.match(out, /Theme</); assert.doesNotMatch(out, /data-own/);
  assert.match(html([{ name: 'c', type: 'color', default: 'theme:up' }], {}, { c: '#123456' }), /value="#123456"[\s\S]*Custom/);
});
test('option labels change the words, never the stored value', () => {
  const input = { name: 'm', type: 'select', default: 'one', options: ['one', 'two'], optionLabels: { one: '<b>First</b>' } };
  const out = html([input], { m: 'one' });
  assert.match(out, /<option value="one" selected>&lt;b&gt;First&lt;\/b&gt;<\/option><option value="two">two<\/option>/);
  const combine = INDICATORS.bigtrades.inputs.find(i => i.name === 'combine');
  const real = html([combine]);
  for (const o of combine.options) assert.ok(real.includes(`<option value="${o}"`));
  assert.match(real, /value="One order \+ icebergs" selected>One order \+ same-price fills</);
});
test('names typed by the user are escaped', () => {
  const out = templateOptionsHTML([{ name: '<img src=x onerror=alert(1)>"' }], true);
  assert.doesNotMatch(out, /<img/); assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;&quot;/);
});
test('numbers fall back when blank and stay within limits', () => {
  const i = { min: 1, max: 10 };
  assert.deepEqual(['', 'x', '0', '99', '4.5'].map(v => readNumber(i, v, 7)), [7, 7, 1, 10, 4.5]);
});
test('intervals an indicator cannot use are disabled', () => {
  const out = visibilityHTML({ intervals: { max: 14400 } }, [60], 'v');
  assert.match(out, /data-tf="86400" disabled/); assert.match(out, /data-tf="60" checked/); assert.match(out, /4 hours and shorter/);
});
