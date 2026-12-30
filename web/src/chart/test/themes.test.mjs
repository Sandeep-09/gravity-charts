// Regression, WCAG 2.1 AA contrast, colour-vision deficiency, and CSS parity tests for all built-in themes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  T,
  THEMES,
  THEME_META,
  applyTheme,
  previewTheme,
  isLightTheme,
  activeThemeId,
  themeRevision,
} from '../theme.js';
import { resolveColor, THEME_ROLES } from '../theme-roles.js';
import { applyColorPreset, isPreviousColors, currentColorPreset } from '../color-presets.js';
import { BUILTIN_THEMES, BUILTIN_BY_ID, CSS_TOKEN_KEYS } from '../../ui/themes/palettes.js';
import { auditThemeContrast, assessCVD, contrastRatio } from '../../ui/themes/color-math.js';

const APP_CSS = ['app', 'themes'].map(name => readFileSync(new URL(`../../../styles/${name}.css`, import.meta.url), 'utf8')).join('\n');

// Exact pixel-for-pixel snapshots of the original default dark and light palettes before D13.
const ORIGINAL_DARK = {
  bg: '#121214', border: '#222222', grid: 'rgba(255,255,255,0.035)',
  text: '#e6e7ec', text2: '#979aa5', warm: '#e8e6e3', warmSoft: '#9e9c99',
  axisDim: '#4a4946', axisMajor: '#9d9fa5', timeText: '#ffffff',
  accent: '#d97757', up: '#cc7c5e', down: '#cecece',
  upVol: 'rgba(204,124,94,0.20)', downVol: 'rgba(206,206,206,0.20)',
  upVolDim: 'rgba(204,124,94,0.12)', downVolDim: 'rgba(206,206,206,0.12)',
  lastUp: 'rgba(217,119,87,0.25)', lastDown: 'rgba(176,176,176,0.55)',
  tagUp: '#af5e41', tagDown: '#b0b0b0', tagText: '#000000',
  cross: '#414141', crossLabel: '#ffffff', crossLabelText: '#000000',
  timeHover: '#232324', ageText: '#acacad', sessionMark: '#2a2a2e',
  fpBuy: [217, 119, 87], fpSell: [206, 206, 206],
  fpText: '#e8e6e3', fpBuyImb: '#ff9a72', fpSellImb: '#ffffff',
  fpPoc: '#f8f8f8', fpVA: 'rgba(232,232,240,0.55)',
  vpBuy: 'rgba(217,119,87,0.55)', vpSell: 'rgba(206,206,206,0.55)',
  vpBuyOut: 'rgba(217,119,87,0.22)', vpSellOut: 'rgba(206,206,206,0.22)',
  vpBuyPoc: 'rgba(217,119,87,0.85)', vpSellPoc: 'rgba(206,206,206,0.85)',
  vpPoc: '#d97757', vpVA: 'rgba(232,230,227,0.35)', lvn: '#d6a45c',
  bubbleBuy: 'rgba(217,119,87,0.28)', bubbleBuyStroke: 'rgba(217,119,87,0.9)',
  bubbleSell: 'rgba(206,206,206,0.28)', bubbleSellStroke: 'rgba(206,206,206,0.9)',
  bubbleText: '#e8e6e3',
  bestBid: 'rgba(217,119,87,0.8)', bestAsk: 'rgba(206,206,206,0.8)',
  cvdUp: '#cc7c5e', cvdDown: '#cecece', zero: '#2a2a2e',
  drawing: '#5b9cf6', drawingSel: '#ffffff',
  font: '"Inter", -apple-system, "Helvetica Neue", Arial, sans-serif',
  blockExtrapolate: false, blockBase: [18, 18, 20, 0.1],
  blockPositive: [16, 121, 45, 1], blockNegative: [186, 38, 57, 1],
  blockText: '#f2f4f8', blockHighlight: '#a5bcff',
  profileText: '#ffffff', tooltip: '#17171c',
  tableLabel: 'rgba(18,18,20,.85)', neutralCell: 'rgba(255,255,255,.03)',
  profilePoc: 'rgba(245,245,245,.9)',
  statsBase: [18, 18, 20, 1], statsBlue: [66, 80, 195, 1],
  statsPositive: [16, 121, 45, 1], statsNegative: [186, 38, 57, 1],
  name: 'dark', warn: '#f2b01e',
  line1: '#7aa2f7', line2: '#e0af68', line3: '#9ece6a', line4: '#bb9af7',
  line5: '#73daca', line6: '#f38ba8', line7: '#d97757', line8: '#a3b1c6',
};

const ORIGINAL_LIGHT = {
  ...ORIGINAL_DARK,
  bg: '#ffffff', border: '#e2e5e9', grid: '#f1f1f2', text: '#25292e',
  text2: '#575e68', warm: '#30343a', warmSoft: '#626973', axisDim: '#a3a9b0',
  axisMajor: '#444950', timeText: '#30343a', accent: '#2864dc', up: '#119d7d', down: '#e93c32',
  upVol: 'rgba(17,157,125,.20)', downVol: 'rgba(233,60,50,.20)',
  upVolDim: 'rgba(17,157,125,.12)', downVolDim: 'rgba(233,60,50,.12)',
  lastUp: 'rgba(17,157,125,.35)', lastDown: 'rgba(233,60,50,.35)',
  tagUp: '#119d7d', tagDown: '#e93c32', tagText: '#ffffff',
  cross: '#9da6b1', crossLabel: '#20242a', crossLabelText: '#ffffff',
  timeHover: '#f3f5f7', ageText: '#575e68', sessionMark: '#dce1e7',
  fpBuy: [17, 157, 125], fpSell: [233, 60, 50], fpText: '#25292e',
  fpBuyImb: '#0000ff', fpSellImb: '#0000ff', fpPoc: '#484e57', fpVA: 'rgba(60,68,80,.45)',
  vpBuy: 'rgba(17,157,125,.55)', vpSell: 'rgba(233,60,50,.55)',
  vpBuyOut: 'rgba(17,157,125,.22)', vpSellOut: 'rgba(233,60,50,.22)',
  vpBuyPoc: 'rgba(17,157,125,.85)', vpSellPoc: 'rgba(233,60,50,.85)',
  vpPoc: '#2864dc', vpVA: 'rgba(60,68,80,.4)', lvn: '#a86b11',
  bubbleBuy: 'rgba(17,157,125,.25)', bubbleBuyStroke: '#119d7d',
  bubbleSell: 'rgba(233,60,50,.25)', bubbleSellStroke: '#e93c32', bubbleText: '#25292e',
  bestBid: '#119d7d', bestAsk: '#e93c32', cvdUp: '#119d7d', cvdDown: '#e93c32',
  zero: '#dce1e7', drawing: '#2864dc', drawingSel: '#20242a',
  blockExtrapolate: true, blockBase: [255, 255, 255, 0.1],
  blockPositive: [5, 179, 0, 1], blockNegative: [244, 0, 25, 1],
  blockText: '#000000', blockHighlight: '#0000ff',
  profileText: '#25292e', tooltip: '#ffffff',
  tableLabel: 'rgba(255,255,255,.92)', neutralCell: '#f3f5f7',
  profilePoc: '#515b68',
  statsBase: [255, 255, 255, 1], statsBlue: [28, 47, 253, 1],
  statsPositive: [23, 163, 18, 1], statsNegative: [248, 5, 29, 1],
  name: 'light', warn: '#9c6b00',
  line1: '#2864dc', line2: '#94620a', line3: '#3f7a1e', line4: '#7c3fd0',
  line5: '#0b7a86', line6: '#c02c74', line7: '#b5522a', line8: '#566579',
};

test.afterEach(() => {
  applyTheme('dark', null);
  applyColorPreset('gocharting', null);
});

test('default dark and light themes stay pixel-for-pixel identical to original values', () => {
  assert.deepEqual(THEMES.dark, ORIGINAL_DARK);
  assert.deepEqual(THEMES.light, ORIGINAL_LIGHT);

  applyTheme('dark', null);
  assert.deepEqual({ ...T }, ORIGINAL_DARK);
  assert.equal(isLightTheme(), false);

  applyTheme('light', null);
  assert.deepEqual({ ...T }, ORIGINAL_LIGHT);
  assert.equal(isLightTheme(), true);

  // Unknown value falls back to dark (existing default)
  assert.equal(applyTheme(undefined, null), 'dark');
  assert.equal(applyTheme('does-not-exist', null), 'dark');
  assert.deepEqual({ ...T }, ORIGINAL_DARK);
});

test('catalog ships 10 built-in themes (2 defaults + 8 original) with complete token sets', () => {
  assert.ok(BUILTIN_THEMES.length >= 8, `expected >= 8 built-in themes, got ${BUILTIN_THEMES.length}`);
  assert.equal(BUILTIN_THEMES.length, 10);
  const ids = BUILTIN_THEMES.map(t => t.id);
  const labels = BUILTIN_THEMES.map(t => t.label);
  assert.equal(new Set(ids).size, BUILTIN_THEMES.length);
  assert.equal(new Set(labels).size, BUILTIN_THEMES.length);
  assert.equal(ids[0], 'dark');
  assert.equal(ids[1], 'light');

  const expectedKeys = Object.keys(ORIGINAL_DARK).sort();
  for (const th of BUILTIN_THEMES) {
    assert.deepEqual(Object.keys(th.canvas).sort(), expectedKeys, `${th.id} canvas keys`);
    assert.ok(THEME_META[th.id], `${th.id} has metadata`);
    assert.ok(th.mode === 'dark' || th.mode === 'light');
    // Verify 8 distinct indicator line hues
    const lines = THEME_ROLES.filter(r => r.startsWith('line')).map(r => th.canvas[r]);
    assert.equal(new Set(lines).size, 8, `${th.id} must have 8 distinct line hues`);
  }
});

test('every built-in theme meets WCAG 2.1 AA contrast across text, UI chrome, tags, and indicator roles', () => {
  for (const th of BUILTIN_THEMES) {
    const audit = auditThemeContrast(th.canvas, th.css, { strictTags: !th.isDefault });
    assert.equal(
      audit.pass,
      true,
      `${th.id} failed WCAG AA: ${audit.failures.map(f => `${f.id} (${f.fg} on ${f.bg} = ${f.ratio.toFixed(2)} < ${f.min})`).join('; ')}`,
    );
    // Double-check primary text, secondary text, and button ink explicitly
    assert.ok(contrastRatio(th.canvas.text, th.canvas.bg) >= 4.5, `${th.id} primary text`);
    assert.ok(contrastRatio(th.canvas.text2, th.canvas.bg) >= 4.5, `${th.id} secondary text`);
    if (!th.isDefault) {
      assert.ok(contrastRatio(th.css['--button-ink'], th.css['--up']) >= 4.5, `${th.id} button ink`);
      assert.ok(contrastRatio(th.css['--text-faint'], th.css['--bg']) >= 4.5, `${th.id} faint text`);
    }
  }
});

test('at least two built-in themes (in both dark and light) stay distinguishable for colour-blind users', () => {
  const safeDark = [];
  const safeLight = [];
  for (const th of BUILTIN_THEMES) {
    const cvd = assessCVD(th.canvas.up, th.canvas.down);
    if (th.colorBlindSafe) {
      assert.equal(
        cvd.distinguishable,
        true,
        `${th.id} marked colour-blind safe but failed CVD check: ${JSON.stringify(cvd)}`,
      );
      assert.ok(cvd.protanopia >= 35, `${th.id} protanopia ΔE >= 35 (got ${cvd.protanopia.toFixed(1)})`);
      assert.ok(cvd.deuteranopia >= 35, `${th.id} deuteranopia ΔE >= 35 (got ${cvd.deuteranopia.toFixed(1)})`);
      assert.ok(cvd.tritanopia >= 35, `${th.id} tritanopia ΔE >= 35 (got ${cvd.tritanopia.toFixed(1)})`);
      if (th.mode === 'dark') safeDark.push(th.id);
      else safeLight.push(th.id);
    }
  }
  assert.ok(safeDark.length + safeLight.length >= 2, 'need at least two CVD-safe themes');
  assert.ok(safeDark.length >= 1, 'at least one dark CVD-safe theme');
  assert.ok(safeLight.length >= 1, 'at least one light CVD-safe theme');

  // Verify the two flagship CVD themes exceed ΔE >= 75 across all three dichromacies
  for (const id of ['cobalt-signal', 'clear-horizon']) {
    const th = BUILTIN_BY_ID[id];
    const cvd = assessCVD(th.canvas.up, th.canvas.down);
    assert.ok(cvd.protanopia >= 75, `${id} protanopia ${cvd.protanopia.toFixed(1)}`);
    assert.ok(cvd.deuteranopia >= 75, `${id} deuteranopia ${cvd.deuteranopia.toFixed(1)}`);
    assert.ok(cvd.tritanopia >= 75, `${id} tritanopia ${cvd.tritanopia.toFixed(1)}`);
  }
});

test('loaded stylesheets define matching CSS custom properties for every built-in theme', () => {
  const parseBlock = selector => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`);
    const match = APP_CSS.match(re);
    assert.ok(match, `missing CSS block for ${selector}`);
    const props = {};
    for (const m of match[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      props[m[1]] = m[2].trim();
    }
    return props;
  };

  for (const th of BUILTIN_THEMES) {
    const sel = th.id === 'dark' ? ':root' : `:root[data-theme="${th.id}"]`;
    const cssProps = parseBlock(sel);
    for (const key of CSS_TOKEN_KEYS) {
      assert.equal(cssProps[key], th.css[key], `${sel} ${key} mismatch between app.css and palettes.js`);
    }
  }
});

test('switching across built-in themes updates T, isLightTheme, DOM metadata, and role resolution', () => {
  const props = new Map();
  const root = {
    dataset: {},
    style: {
      colorScheme: '',
      setProperty: (k, v) => props.set(k, v),
      removeProperty: k => props.delete(k),
    },
  };

  for (const th of BUILTIN_THEMES) {
    const revBefore = themeRevision();
    assert.equal(applyTheme(th.id, root), th.id);
    assert.equal(activeThemeId(), th.id);
    assert.ok(themeRevision() > revBefore);
    assert.equal(T.bg, th.canvas.bg);
    assert.equal(isLightTheme(), th.mode === 'light');
    assert.equal(root.dataset.theme, th.id);
    assert.equal(root.dataset.themeMode, th.mode);
    assert.equal(root.style.colorScheme, th.mode);
    assert.equal(resolveColor('theme:up'), th.canvas.up);
    assert.equal(resolveColor('theme:line1'), th.canvas.line1);
    // Built-in themes never leave stale inline overrides on root.style
    assert.equal(props.size, 0, `${th.id} should rely on stylesheet tokens without inline overrides`);
  }

  // Live preview of an unsaved draft writes inline CSS vars and invalidates role cache
  previewTheme({ name: 'Draft', base: 'cobalt-signal', overrides: { up: '#11aaff', bg: '#08101a' } }, root);
  assert.equal(T.up, '#11aaff');
  assert.equal(resolveColor('theme:up'), '#11aaff');
  assert.equal(props.get('--bg'), '#08101a');
  // Returning to default light clears every inline CSS var
  applyTheme('light', root);
  assert.equal(props.size, 0);
  assert.equal(T.bg, '#ffffff');
});

test('color-presets stay independent of the expanded built-in themes', () => {
  const root = { dataset: {}, style: {} };
  assert.equal(currentColorPreset(), 'gocharting');
  applyTheme('cobalt-signal', root);
  applyColorPreset('previous', root);
  assert.equal(isPreviousColors(), true);
  assert.equal(currentColorPreset(), 'previous');
  assert.equal(root.dataset.theme, 'cobalt-signal');
  assert.equal(root.dataset.colorPreset, 'previous');
  applyTheme('warm-linen', root);
  assert.equal(isPreviousColors(), true);
  assert.equal(root.dataset.theme, 'warm-linen');
});
