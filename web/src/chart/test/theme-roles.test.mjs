import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTheme, THEMES, T } from '../theme.js';
import { THEME_ROLES, resolveColor, resolveShape, resolveInputColors, toHexColor, withOpacityOf } from '../theme-roles.js';
import { parseColor } from '../../indicators/lib/color.js';

test.afterEach(() => applyTheme('dark', null));

test('a role follows the active theme; other colours pass through', () => {
  applyTheme('dark', null); assert.equal(resolveColor('theme:up'), THEMES.dark.up);
  applyTheme('light', null); assert.equal(resolveColor('theme:up'), THEMES.light.up);
  assert.equal(resolveColor('theme:up/20'), 'rgba(17, 157, 125, 0.2)');
  for (const c of ['red', '#D6A2E8', 'rgba(1,2,3,.4)', 'teal', null, undefined]) assert.equal(resolveColor(c), c);
});
test('an unknown role is a visible neutral colour, not a crash', t => {
  t.mock.method(console, 'warn', () => {});
  assert.equal(resolveColor('theme:nope'), T.text2);
  assert.equal(resolveColor('theme:toString'), T.text2);
});
test('line hues are distinct and readable on their own background', () => {
  const lum = c => { const [r, g, b] = parseColor(c).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  for (const th of Object.values(THEMES)) {
    const lines = THEME_ROLES.filter(r => r.startsWith('line')).map(r => th[r]);
    assert.equal(new Set(lines).size, 8);
    for (const c of [...lines, th.warn]) assert.ok(ratio(c, th.bg) >= 4.5, `${th.name} ${c} ${ratio(c, th.bg).toFixed(2)}`);
  }
});
test('inputs and shapes resolve into copies', () => {
  const def = { inputs: [{ name: 'colors', type: 'color[]' }, { name: 'c', type: 'color' }, { name: 'n', type: 'number' }] };
  const inputs = { colors: ['theme:up', '#123456'], c: 'theme:down', n: 3 };
  assert.deepEqual(resolveInputColors(def, inputs), { colors: [T.up, '#123456'], c: T.down, n: 3 });
  assert.equal(inputs.c, 'theme:down');
  const plain = { color: '#fff' }; assert.equal(resolveShape(plain), plain);
  assert.equal(resolveShape({ color: 'theme:up', text: 'x' }).color, T.up);
});
test('colour fields understand names and keep opacity', () => {
  assert.equal(toHexColor('red'), '#ff0000');
  assert.equal(withOpacityOf('#010203', 'rgba(9,9,9,0.5)'), 'rgba(1, 2, 3, 0.5)');
  assert.equal(withOpacityOf('#010203', '#999999'), '#010203');
});
