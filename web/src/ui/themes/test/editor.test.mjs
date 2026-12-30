// Tests for Theme Editor HTML builders, XSS escaping, gallery filters, WCAG/CVD meter,
// and Canvas 2D live preview rendering (including CVD simulation modes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_THEMES, BUILTIN_BY_ID, extractEditableValues } from '../palettes.js';
import { resolveCustomTheme } from '../store.js';
import { simulateCVD } from '../color-math.js';
import { renderThemePreview, themeCardSwatchHTML } from '../preview.js';
import {
  filterThemes,
  themeCardHTML,
  accessibilityMeterHTML,
  customizeFieldsHTML,
  chartFieldsHTML,
} from '../editor.js';

function mockCanvas() {
  const fills = [];
  const strokes = [];
  const texts = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    font: '',
    textBaseline: 'alphabetic',
    textAlign: 'left',
    save() {},
    restore() {},
    setTransform() {},
    setLineDash() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    fillRect(x, y, w, h) { fills.push({ style: this.fillStyle, x, y, w, h }); },
    stroke() { strokes.push(this.strokeStyle); },
    fillText(t) { texts.push({ text: t, style: this.fillStyle }); },
  };
  return {
    width: 360,
    height: 220,
    clientWidth: 360,
    clientHeight: 220,
    fills,
    strokes,
    texts,
    getContext(kind) { return kind === '2d' ? ctx : null; },
  };
}

test('filterThemes partitions built-in and saved themes accurately', () => {
  const custom = resolveCustomTheme({
    id: 'custom:night-desk',
    name: 'Night Desk',
    base: 'dark',
    mode: 'dark',
    overrides: { up: '#5ec2f7', down: '#e86e2c' },
  });
  const all = [...BUILTIN_THEMES, custom];

  assert.equal(filterThemes(all, 'all').length, 11);
  assert.equal(filterThemes(all, 'saved').length, 1);
  assert.equal(filterThemes(all, 'saved')[0].id, 'custom:night-desk');
  assert.ok(filterThemes(all, 'dark').every(t => t.mode === 'dark'));
  assert.ok(filterThemes(all, 'light').every(t => t.mode === 'light'));
  assert.ok(filterThemes(all, 'light').length >= 4);
  const cvd = filterThemes(all, 'cvd');
  assert.ok(cvd.some(t => t.id === 'cobalt-signal'));
  assert.ok(cvd.some(t => t.id === 'clear-horizon'));
  assert.ok(!cvd.some(t => t.id === 'pine-studio'));
});

test('editor HTML builders strictly escape user-controlled names and descriptions', () => {
  const evilName = '<img src=x onerror=alert(1)> & "quote"';
  const evilDesc = '<script>evil()</script>';
  const custom = {
    ...resolveCustomTheme({
      id: 'custom:xss-test',
      name: evilName,
      base: 'dark',
      mode: 'dark',
      overrides: {},
    }),
    description: evilDesc,
  };

  const card = themeCardHTML(custom, custom.id);
  assert.ok(!card.includes('<img'), 'must escape <img tag');
  assert.ok(!card.includes('<script'), 'must escape <script tag');
  assert.ok(card.includes('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quote&quot;'));
  assert.ok(card.includes('&lt;script&gt;evil()&lt;/script&gt;'));
  assert.ok(card.includes('role="radio"'));
  assert.ok(card.includes('aria-checked="true"'));
  assert.ok(card.includes('data-card-act="delete"'));

  // Built-in cards never expose delete button
  const builtInCard = themeCardHTML(BUILTIN_BY_ID.dark, 'light');
  assert.ok(!builtInCard.includes('data-card-act="delete"'));
  assert.ok(builtInCard.includes('aria-checked="false"'));
  assert.ok(builtInCard.includes('Default'));

  // SVG swatch renders all key theme colours safely
  const swatch = themeCardSwatchHTML(BUILTIN_BY_ID['cobalt-signal']);
  assert.ok(swatch.includes(BUILTIN_BY_ID['cobalt-signal'].canvas.bg));
  assert.ok(swatch.includes(BUILTIN_BY_ID['cobalt-signal'].canvas.up));
  assert.ok(swatch.includes(BUILTIN_BY_ID['cobalt-signal'].canvas.down));
});

test('accessibilityMeterHTML reports WCAG AA pass/fail and CVD status accurately', () => {
  const safeHtml = accessibilityMeterHTML(BUILTIN_BY_ID['cobalt-signal']);
  assert.ok(safeHtml.includes('AA Pass'));
  assert.ok(safeHtml.includes('CVD-safe'));
  assert.ok(!safeHtml.includes('>Low<'));

  // Deliberately broken low-contrast custom draft triggers Low warnings
  const lowContrast = resolveCustomTheme({
    id: 'custom:low',
    name: 'Low Contrast',
    base: 'dark',
    mode: 'dark',
    overrides: { bg: '#222222', text: '#333333', text2: '#2e2e2e', up: '#42d191', down: '#f27782' },
  });
  const badHtml = accessibilityMeterHTML(lowContrast);
  assert.ok(badHtml.includes('>Low<'));
  assert.ok(badHtml.includes('>Standard<'));
});

test('customize and per-chart field HTML builders produce labelled controls and reset toggles', () => {
  const baseVals = extractEditableValues(BUILTIN_BY_ID.dark);
  const custHtml = customizeFieldsHTML(baseVals, { up: '#11ccaa' }, 'p1');
  assert.ok(custHtml.includes('for="p1-c-up"'));
  assert.ok(custHtml.includes('value="#11ccaa"'));
  assert.ok(custHtml.includes('data-reset-field="up">Reset</button>'));
  assert.ok(custHtml.includes('data-reset-field="down" hidden>Reset</button>'));

  const chartHtml = chartFieldsHTML(BUILTIN_BY_ID.dark.canvas, { bg: '#081018' }, 'p2');
  assert.ok(chartHtml.includes('for="p2-ch-bg"'));
  assert.ok(chartHtml.includes('value="#081018"'));
  assert.ok(chartHtml.includes('>Chart<'));
  assert.ok(chartHtml.includes('>Theme<'));
  assert.ok(chartHtml.includes('data-ch-reset="bg">Reset</button>'));
  assert.ok(chartHtml.includes('data-ch-reset="up" hidden>Reset</button>'));
});

test('renderThemePreview paints background, candles, lines, and applies CVD simulation', () => {
  assert.equal(renderThemePreview(null, BUILTIN_BY_ID.dark.canvas), false);

  const tokens = BUILTIN_BY_ID['cobalt-signal'].canvas;
  const normalCanvas = mockCanvas();
  assert.equal(renderThemePreview(normalCanvas, tokens, { cvd: 'normal', label: 'NQ · 5m' }), true);
  assert.equal(normalCanvas.fills[0].style, tokens.bg);
  assert.ok(normalCanvas.fills.some(f => f.style === tokens.up));
  assert.ok(normalCanvas.fills.some(f => f.style === tokens.down));
  assert.ok(normalCanvas.strokes.includes(tokens.line1));
  assert.ok(normalCanvas.texts.some(t => t.text === 'NQ · 5m'));

  const protanCanvas = mockCanvas();
  assert.equal(renderThemePreview(protanCanvas, tokens, { cvd: 'protanopia' }), true);
  assert.equal(protanCanvas.fills[0].style, simulateCVD(tokens.bg, 'protanopia'));
  assert.ok(protanCanvas.fills.some(f => f.style === simulateCVD(tokens.up, 'protanopia')));
  assert.ok(protanCanvas.fills.some(f => f.style === simulateCVD(tokens.down, 'protanopia')));
});
