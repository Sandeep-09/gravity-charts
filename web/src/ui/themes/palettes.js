// Built-in colour themes (10 total: default dark & light pixel-for-pixel, plus 8 original themes)
// and deterministic token synthesis for custom themes and per-chart overrides.
import {
  toRgba,
  rgbToHex,
  withAlpha,
  mixColor,
  relativeLuminance,
  contrastRatio,
  pickContrastingInk,
} from './color-math.js';

const FONT_STACK = '"Inter", -apple-system, "Helvetica Neue", Arial, sans-serif';

// Exact default DARK theme (pixel-for-pixel identical to original theme.js).
export const DARK_DEFAULT = Object.freeze({
  bg: '#121214',
  border: '#222222',
  grid: 'rgba(255,255,255,0.035)',
  text: '#e6e7ec',
  text2: '#979aa5',
  warm: '#e8e6e3',
  warmSoft: '#9e9c99',
  axisDim: '#4a4946',
  axisMajor: '#9d9fa5',
  timeText: '#ffffff',
  accent: '#d97757',
  up: '#cc7c5e',
  down: '#cecece',
  upVol: 'rgba(204,124,94,0.20)', downVol: 'rgba(206,206,206,0.20)',
  upVolDim: 'rgba(204,124,94,0.12)', downVolDim: 'rgba(206,206,206,0.12)',
  lastUp: 'rgba(217,119,87,0.25)', lastDown: 'rgba(176,176,176,0.55)',
  tagUp: '#af5e41', tagDown: '#b0b0b0', tagText: '#000000',
  cross: '#414141',
  crossLabel: '#ffffff', crossLabelText: '#000000',
  timeHover: '#232324', ageText: '#acacad',
  sessionMark: '#2a2a2e',
  fpBuy: Object.freeze([217, 119, 87]), fpSell: Object.freeze([206, 206, 206]),
  fpText: '#e8e6e3', fpBuyImb: '#ff9a72', fpSellImb: '#ffffff',
  fpPoc: '#f8f8f8', fpVA: 'rgba(232,232,240,0.55)',
  vpBuy: 'rgba(217,119,87,0.55)', vpSell: 'rgba(206,206,206,0.55)',
  vpBuyOut: 'rgba(217,119,87,0.22)', vpSellOut: 'rgba(206,206,206,0.22)',
  vpBuyPoc: 'rgba(217,119,87,0.85)', vpSellPoc: 'rgba(206,206,206,0.85)',
  vpPoc: '#d97757', vpVA: 'rgba(232,230,227,0.35)',
  lvn: '#d6a45c',
  bubbleBuy: 'rgba(217,119,87,0.28)', bubbleBuyStroke: 'rgba(217,119,87,0.9)',
  bubbleSell: 'rgba(206,206,206,0.28)', bubbleSellStroke: 'rgba(206,206,206,0.9)',
  bubbleText: '#e8e6e3',
  bestBid: 'rgba(217,119,87,0.8)', bestAsk: 'rgba(206,206,206,0.8)',
  cvdUp: '#cc7c5e', cvdDown: '#cecece', zero: '#2a2a2e',
  drawing: '#5b9cf6', drawingSel: '#ffffff',
  font: FONT_STACK,
  blockExtrapolate: false,
  blockBase: Object.freeze([18, 18, 20, 0.1]),
  blockPositive: Object.freeze([16, 121, 45, 1]),
  blockNegative: Object.freeze([186, 38, 57, 1]),
  blockText: '#f2f4f8', blockHighlight: '#a5bcff',
  profileText: '#ffffff', tooltip: '#17171c',
  tableLabel: 'rgba(18,18,20,.85)', neutralCell: 'rgba(255,255,255,.03)',
  profilePoc: 'rgba(245,245,245,.9)',
  statsBase: Object.freeze([18, 18, 20, 1]),
  statsBlue: Object.freeze([66, 80, 195, 1]),
  statsPositive: Object.freeze([16, 121, 45, 1]),
  statsNegative: Object.freeze([186, 38, 57, 1]),
  name: 'dark',
  warn: '#f2b01e',
  line1: '#7aa2f7', line2: '#e0af68', line3: '#9ece6a', line4: '#bb9af7',
  line5: '#73daca', line6: '#f38ba8', line7: '#d97757', line8: '#a3b1c6',
});

// Exact default LIGHT theme (pixel-for-pixel identical to original theme.js).
export const LIGHT_DEFAULT = Object.freeze({
  ...DARK_DEFAULT,
  bg: '#ffffff', border: '#e2e5e9', grid: '#f1f1f2', text: '#25292e',
  text2: '#575e68', warm: '#30343a', warmSoft: '#626973', axisDim: '#a3a9b0',
  axisMajor: '#444950', timeText: '#30343a', accent: '#2864dc', up: '#119d7d', down: '#e93c32',
  upVol: 'rgba(17,157,125,.20)', downVol: 'rgba(233,60,50,.20)',
  upVolDim: 'rgba(17,157,125,.12)', downVolDim: 'rgba(233,60,50,.12)',
  lastUp: 'rgba(17,157,125,.35)', lastDown: 'rgba(233,60,50,.35)',
  tagUp: '#119d7d', tagDown: '#e93c32', tagText: '#ffffff',
  cross: '#9da6b1', crossLabel: '#20242a', crossLabelText: '#ffffff',
  timeHover: '#f3f5f7', ageText: '#575e68', sessionMark: '#dce1e7',
  fpBuy: Object.freeze([17, 157, 125]), fpSell: Object.freeze([233, 60, 50]), fpText: '#25292e',
  fpBuyImb: '#0000ff', fpSellImb: '#0000ff', fpPoc: '#484e57', fpVA: 'rgba(60,68,80,.45)',
  vpBuy: 'rgba(17,157,125,.55)', vpSell: 'rgba(233,60,50,.55)',
  vpBuyOut: 'rgba(17,157,125,.22)', vpSellOut: 'rgba(233,60,50,.22)',
  vpBuyPoc: 'rgba(17,157,125,.85)', vpSellPoc: 'rgba(233,60,50,.85)',
  vpPoc: '#2864dc', vpVA: 'rgba(60,68,80,.4)', lvn: '#a86b11',
  bubbleBuy: 'rgba(17,157,125,.25)', bubbleBuyStroke: '#119d7d',
  bubbleSell: 'rgba(233,60,50,.25)', bubbleSellStroke: '#e93c32', bubbleText: '#25292e',
  bestBid: '#119d7d', bestAsk: '#e93c32', cvdUp: '#119d7d', cvdDown: '#e93c32',
  zero: '#dce1e7', drawing: '#2864dc', drawingSel: '#20242a',
  blockExtrapolate: true,
  blockBase: Object.freeze([255, 255, 255, 0.1]),
  blockPositive: Object.freeze([5, 179, 0, 1]),
  blockNegative: Object.freeze([244, 0, 25, 1]),
  blockText: '#000000', blockHighlight: '#0000ff',
  profileText: '#25292e', tooltip: '#ffffff',
  tableLabel: 'rgba(255,255,255,.92)', neutralCell: '#f3f5f7',
  profilePoc: '#515b68',
  statsBase: Object.freeze([255, 255, 255, 1]),
  statsBlue: Object.freeze([28, 47, 253, 1]),
  statsPositive: Object.freeze([23, 163, 18, 1]),
  statsNegative: Object.freeze([248, 5, 29, 1]),
  name: 'light',
  warn: '#9c6b00',
  line1: '#2864dc', line2: '#94620a', line3: '#3f7a1e', line4: '#7c3fd0',
  line5: '#0b7a86', line6: '#c02c74', line7: '#b5522a', line8: '#566579',
});

// Exact CSS custom property defaults matching :root and :root[data-theme="light"] in styles/app.css.
export const DARK_CSS_DEFAULT = Object.freeze({
  '--legend-bg': 'rgba(18,18,20,.78)',
  '--chip-bg': 'rgba(37,38,44,.88)',
  '--button-ink': '#121214',
  '--selection-ink': '#19191e',
  '--card': '#0b0c0e',
  '--field': '#131417',
  '--border-strong': '#343238',
  '--bg': '#121214',
  '--bg-page': '#0f0f11',
  '--chrome-bg': '#191a1e',
  '--chrome-toolbar': '#202126',
  '--popover': '#25262c',
  '--hover': '#2b2d34',
  '--active': '#30323a',
  '--border': 'rgba(255,255,255,.07)',
  '--border-2': 'rgba(255,255,255,.08)',
  '--border-3': 'rgba(255,255,255,.10)',
  '--axis-line': '#222222',
  '--text': '#e6e7ec',
  '--text-hi': '#eeeef1',
  '--text-muted': '#979aa5',
  '--text-quiet': '#898d98',
  '--text-faint': '#727681',
  '--text-table': '#888b95',
  '--text-warm': '#e8e6e3',
  '--text-warm-sub': '#c2c0bd',
  '--text-warm-soft': '#9e9c99',
  '--text-warm-muted': '#8a8985',
  '--up': '#d97757',
  '--up-candle': '#cc7c5e',
  '--down': '#cecece',
  '--live': '#23d18b',
  '--amber': '#f2b01e',
  '--danger': '#f14c4c',
  '--tooltip-bg': '#17171c',
  '--chart-btn-bg': 'rgba(37,38,44,.85)',
});

export const LIGHT_CSS_DEFAULT = Object.freeze({
  '--legend-bg': 'rgba(255,255,255,.90)',
  '--chip-bg': '#f0f3f6',
  '--button-ink': '#ffffff',
  '--selection-ink': '#ffffff',
  '--bg': '#ffffff',
  '--bg-page': '#f7f9fb',
  '--chrome-bg': '#f5f8fa',
  '--chrome-toolbar': '#f0f3f6',
  '--popover': '#ffffff',
  '--hover': '#edf2f8',
  '--active': '#e3ecfb',
  '--card': '#ffffff',
  '--field': '#f5f7fa',
  '--border': 'rgba(38,48,64,.10)',
  '--border-2': 'rgba(38,48,64,.14)',
  '--border-3': 'rgba(38,48,64,.20)',
  '--border-strong': '#d4dae3',
  '--axis-line': '#e2e5e9',
  '--text': '#25292e',
  '--text-hi': '#20242a',
  '--text-muted': '#575e68',
  '--text-quiet': '#626973',
  '--text-faint': '#6b727c',
  '--text-table': '#575e68',
  '--text-warm': '#30343a',
  '--text-warm-sub': '#444b55',
  '--text-warm-soft': '#626973',
  '--text-warm-muted': '#626973',
  '--up': '#2864dc',
  '--up-candle': '#119d7d',
  '--down': '#e93c32',
  '--live': '#14836b',
  '--amber': '#9c6b00',
  '--danger': '#c52e28',
  '--tooltip-bg': '#ffffff',
  '--chart-btn-bg': 'rgba(255,255,255,.92)',
});

export const CSS_TOKEN_KEYS = Object.freeze(Object.keys(DARK_CSS_DEFAULT));

const rgb3 = c => {
  const rgba = toRgba(c);
  return rgba ? [Math.round(rgba[0]), Math.round(rgba[1]), Math.round(rgba[2])] : [128, 128, 128];
};

/**
 * Derive a complete 64-token canvas palette + 36-token CSS palette from concise base colours
 * and optional user overrides. Keeps every dependent order-flow, volume, tag, and UI token coherent.
 */
export function buildThemeTokens(spec, baseCanvas = null, baseCss = null) {
  const inferredLight = spec.mode
    ? spec.mode === 'light'
    : (spec.bg ? relativeLuminance(spec.bg) > 0.35 : (baseCanvas ? relativeLuminance(baseCanvas.bg) > 0.35 : false));
  const mode = inferredLight ? 'light' : 'dark';
  const fallbackCanvas = baseCanvas || (inferredLight ? LIGHT_DEFAULT : DARK_DEFAULT);
  const fallbackCss = baseCss || (inferredLight ? LIGHT_CSS_DEFAULT : DARK_CSS_DEFAULT);

  const bg = spec.bg || fallbackCanvas.bg;
  const text = spec.text || fallbackCanvas.text;
  const text2 = spec.text2 || fallbackCanvas.text2;
  const up = spec.up || fallbackCanvas.up;
  const down = spec.down || fallbackCanvas.down;
  const accent = spec.accent || fallbackCanvas.accent;
  const border = spec.border || fallbackCanvas.border;
  const grid = spec.grid || fallbackCanvas.grid;
  const cross = spec.cross || fallbackCanvas.cross;
  const sessionMark = spec.sessionMark || (inferredLight ? mixColor(bg, text2, 0.16) : mixColor(bg, text2, 0.14));
  const drawing = spec.drawing || fallbackCanvas.drawing;
  const warn = spec.warn || fallbackCanvas.warn;

  const chromeBg = spec.chromeBg || (spec.bg ? mixColor(bg, inferredLight ? '#000000' : '#ffffff', inferredLight ? 0.035 : 0.045) : fallbackCss['--chrome-bg']);
  const toolbarBg = spec.toolbarBg || (spec.chromeBg || spec.bg ? mixColor(chromeBg, inferredLight ? '#000000' : '#ffffff', inferredLight ? 0.03 : 0.04) : fallbackCss['--chrome-toolbar']);
  const popoverBg = spec.popoverBg || (spec.chromeBg || spec.bg ? mixColor(toolbarBg, inferredLight ? '#ffffff' : '#ffffff', inferredLight ? 0.7 : 0.04) : fallbackCss['--popover']);
  const cardBg = spec.cardBg || (spec.bg ? (inferredLight ? mixColor(bg, '#ffffff', 0.65) : mixColor(bg, '#000000', 0.28)) : fallbackCss['--card']);
  const fieldBg = spec.fieldBg || (spec.bg ? mixColor(bg, chromeBg, 0.55) : fallbackCss['--field']);
  const hoverBg = spec.hoverBg || mixColor(popoverBg, text, inferredLight ? 0.07 : 0.08);
  const activeBg = spec.activeBg || mixColor(popoverBg, accent, inferredLight ? 0.14 : 0.18);
  const pageBg = spec.pageBg || mixColor(bg, chromeBg, 0.6);

  const upRgb = rgb3(up);
  const dnRgb = rgb3(down);
  const bgRgb = rgb3(bg);

  // Choose tag ink with highest contrast against both tags
  const darkInk = '#000000';
  const lightInk = '#ffffff';
  const tagUp = spec.tagUp || up;
  const tagDown = spec.tagDown || down;
  const tagDarkMin = Math.min(contrastRatio(darkInk, tagUp), contrastRatio(darkInk, tagDown));
  const tagLightMin = Math.min(contrastRatio(lightInk, tagUp), contrastRatio(lightInk, tagDown));
  const tagText = spec.tagText || (tagDarkMin >= tagLightMin ? darkInk : lightInk);

  const crossLabel = spec.crossLabel || (inferredLight ? text : '#ffffff');
  const crossLabelText = spec.crossLabelText || pickContrastingInk(crossLabel);
  const buttonInk = spec.buttonInk || pickContrastingInk(accent, '#0b0d12', '#ffffff');

  const line1 = spec.line1 || fallbackCanvas.line1;
  const line2 = spec.line2 || fallbackCanvas.line2;
  const line3 = spec.line3 || fallbackCanvas.line3;
  const line4 = spec.line4 || fallbackCanvas.line4;
  const line5 = spec.line5 || fallbackCanvas.line5;
  const line6 = spec.line6 || fallbackCanvas.line6;
  const line7 = spec.line7 || fallbackCanvas.line7;
  const line8 = spec.line8 || fallbackCanvas.line8;

  const warm = spec.warm || text;
  const warmSoft = spec.warmSoft || text2;
  const axisMajor = spec.axisMajor || (inferredLight ? mixColor(text, text2, 0.35) : text2);
  const axisDim = spec.axisDim || mixColor(bg, text2, 0.45);
  const timeText = spec.timeText || text;
  const ageText = spec.ageText || text2;
  const timeHover = spec.timeHover || toolbarBg;
  const tooltip = spec.tooltip || popoverBg;

  const canvas = {
    ...fallbackCanvas,
    name: spec.id || spec.name || fallbackCanvas.name,
    bg,
    border,
    grid,
    text,
    text2,
    warm,
    warmSoft,
    axisDim,
    axisMajor,
    timeText,
    accent,
    up,
    down,
    upVol: withAlpha(up, 0.2),
    downVol: withAlpha(down, 0.2),
    upVolDim: withAlpha(up, 0.12),
    downVolDim: withAlpha(down, 0.12),
    lastUp: withAlpha(up, inferredLight ? 0.38 : 0.32),
    lastDown: withAlpha(down, inferredLight ? 0.38 : 0.45),
    tagUp,
    tagDown,
    tagText,
    cross,
    crossLabel,
    crossLabelText,
    timeHover,
    ageText,
    sessionMark,
    fpBuy: upRgb,
    fpSell: dnRgb,
    fpText: text,
    fpBuyImb: spec.fpBuyImb || (inferredLight ? '#0038cc' : mixColor(up, '#ffffff', 0.32)),
    fpSellImb: spec.fpSellImb || (inferredLight ? '#0038cc' : '#ffffff'),
    fpPoc: spec.fpPoc || (inferredLight ? text : '#f8f8f8'),
    fpVA: spec.fpVA || withAlpha(text, 0.5),
    vpBuy: withAlpha(up, 0.55),
    vpSell: withAlpha(down, 0.55),
    vpBuyOut: withAlpha(up, 0.22),
    vpSellOut: withAlpha(down, 0.22),
    vpBuyPoc: withAlpha(up, 0.85),
    vpSellPoc: withAlpha(down, 0.85),
    vpPoc: accent,
    vpVA: withAlpha(text, 0.38),
    lvn: spec.lvn || warn,
    bubbleBuy: withAlpha(up, 0.26),
    bubbleBuyStroke: inferredLight ? up : withAlpha(up, 0.9),
    bubbleSell: withAlpha(down, 0.26),
    bubbleSellStroke: inferredLight ? down : withAlpha(down, 0.9),
    bubbleText: text,
    bestBid: inferredLight ? up : withAlpha(up, 0.85),
    bestAsk: inferredLight ? down : withAlpha(down, 0.85),
    cvdUp: up,
    cvdDown: down,
    zero: sessionMark,
    drawing,
    drawingSel: spec.drawingSel || (inferredLight ? text : '#ffffff'),
    font: FONT_STACK,
    blockExtrapolate: inferredLight,
    blockBase: [...bgRgb, 0.1],
    blockPositive: spec.blockPositive || (inferredLight ? [5, 179, 0, 1] : [16, 121, 45, 1]),
    blockNegative: spec.blockNegative || (inferredLight ? [244, 0, 25, 1] : [186, 38, 57, 1]),
    blockText: spec.blockText || (inferredLight ? '#000000' : '#f2f4f8'),
    blockHighlight: spec.blockHighlight || (inferredLight ? '#0000ff' : '#a5bcff'),
    profileText: text,
    tooltip,
    tableLabel: withAlpha(bg, inferredLight ? 0.92 : 0.86),
    neutralCell: inferredLight ? toolbarBg : withAlpha(text, 0.045),
    profilePoc: inferredLight ? axisMajor : withAlpha(text, 0.9),
    statsBase: [...bgRgb, 1],
    statsBlue: spec.statsBlue || (inferredLight ? [28, 47, 253, 1] : [66, 80, 195, 1]),
    statsPositive: spec.statsPositive || (inferredLight ? [23, 163, 18, 1] : [16, 121, 45, 1]),
    statsNegative: spec.statsNegative || (inferredLight ? [248, 5, 29, 1] : [186, 38, 57, 1]),
    warn,
    line1, line2, line3, line4, line5, line6, line7, line8,
  };

  const borderLine = inferredLight ? withAlpha(text, 0.11) : withAlpha(text, 0.09);
  const border2 = inferredLight ? withAlpha(text, 0.15) : withAlpha(text, 0.12);
  const border3 = inferredLight ? withAlpha(text, 0.21) : withAlpha(text, 0.16);
  const borderStrong = spec.borderStrong || mixColor(bg, text2, inferredLight ? 0.28 : 0.26);

  const css = {
    '--legend-bg': withAlpha(bg, inferredLight ? 0.9 : 0.82),
    '--chip-bg': inferredLight ? toolbarBg : withAlpha(popoverBg, 0.9),
    '--button-ink': buttonInk,
    '--selection-ink': pickContrastingInk(text, '#0b0d12', '#ffffff'),
    '--card': cardBg,
    '--field': fieldBg,
    '--border-strong': borderStrong,
    '--bg': bg,
    '--bg-page': pageBg,
    '--chrome-bg': chromeBg,
    '--chrome-toolbar': toolbarBg,
    '--popover': popoverBg,
    '--hover': hoverBg,
    '--active': activeBg,
    '--border': borderLine,
    '--border-2': border2,
    '--border-3': border3,
    '--axis-line': border,
    '--text': text,
    '--text-hi': spec.textHi || (inferredLight ? mixColor(text, '#000000', 0.25) : mixColor(text, '#ffffff', 0.3)),
    '--text-muted': text2,
    '--text-quiet': spec.textQuiet || text2,
    '--text-faint': spec.textFaint || text2,
    '--text-table': spec.textTable || text2,
    '--text-warm': warm,
    '--text-warm-sub': spec.textWarmSub || mixColor(text, text2, 0.35),
    '--text-warm-soft': warmSoft,
    '--text-warm-muted': spec.textWarmMuted || text2,
    '--up': accent,
    '--up-candle': up,
    '--down': down,
    '--live': spec.live || (inferredLight ? '#0d7a5f' : '#2ee098'),
    '--amber': warn,
    '--danger': spec.danger || (inferredLight ? '#b82520' : '#ff6b6b'),
    '--tooltip-bg': tooltip,
    '--chart-btn-bg': withAlpha(popoverBg, inferredLight ? 0.92 : 0.88),
  };

  return { canvas, css, mode };
}

// 8 original themes on top of default dark & light = 10 built-in themes total.
// Every built-in theme is verified for WCAG 2.1 AA text contrast (>= 4.5:1) and distinct line1..line8 roles.
// Five themes (cobalt-signal, clear-horizon, obsidian-contrast, deep-harbor, ember-forge) keep up/down
// strongly distinguishable across protanopia, deuteranopia, and tritanopia.
const EXTRA_SPECS = [
  {
    id: 'deep-harbor',
    label: 'Deep Harbor',
    mode: 'dark',
    description: 'Maritime slate canvas with sky-cyan and warm-coral candles',
    colorBlindSafe: true,
    highContrast: false,
    bg: '#0c1420',
    chromeBg: '#111c2c',
    toolbarBg: '#162336',
    popoverBg: '#1a2940',
    cardBg: '#09101a',
    fieldBg: '#101a29',
    border: '#1f314a',
    grid: 'rgba(180,210,245,0.055)',
    cross: '#4d6584',
    sessionMark: '#243752',
    text: '#e6eef8',
    text2: '#9cb3ce',
    up: '#52cdf7',
    down: '#e87a3e',
    accent: '#52cdf7',
    drawing: '#7cb8ff',
    warn: '#f5c342',
    line1: '#72b4ff', line2: '#f2bd57', line3: '#68d99a', line4: '#c49eff',
    line5: '#52ddd2', line6: '#f78db2', line7: '#f29559', line8: '#a6bad1',
  },
  {
    id: 'pine-studio',
    label: 'Pine Studio',
    mode: 'dark',
    description: 'Deep spruce desk with mint-jade and soft-rose price action',
    colorBlindSafe: false,
    highContrast: false,
    bg: '#0e1512',
    chromeBg: '#131d19',
    toolbarBg: '#182520',
    popoverBg: '#1d2c26',
    cardBg: '#0a100d',
    fieldBg: '#121b17',
    border: '#22352c',
    grid: 'rgba(195,235,210,0.05)',
    cross: '#4c665a',
    sessionMark: '#25382f',
    text: '#e8f1eb',
    text2: '#9eb6a8',
    up: '#45d494',
    down: '#f27984',
    accent: '#e0b354',
    drawing: '#72b6f5',
    warn: '#f2c04b',
    line1: '#75b4f7', line2: '#e8b95a', line3: '#6ad997', line4: '#c69df7',
    line5: '#61dbc8', line6: '#f78ca6', line7: '#eb8d5e', line8: '#a4baa9',
  },
  {
    id: 'ember-forge',
    label: 'Ember Forge',
    mode: 'dark',
    description: 'Warm espresso backdrop with amber-gold and cool steel-blue flow',
    colorBlindSafe: true,
    highContrast: false,
    bg: '#171210',
    chromeBg: '#1f1815',
    toolbarBg: '#271f1b',
    popoverBg: '#2f2520',
    cardBg: '#110d0b',
    fieldBg: '#1c1613',
    border: '#382c26',
    grid: 'rgba(245,220,200,0.05)',
    cross: '#6e5c52',
    sessionMark: '#3a2d27',
    text: '#f2ebe3',
    text2: '#baa99b',
    up: '#f2b84b',
    down: '#6c9ef0',
    accent: '#f2b84b',
    drawing: '#85b3f7',
    warn: '#f7cc54',
    line1: '#7db1fa', line2: '#f2c057', line3: '#87d472', line4: '#cc9df7',
    line5: '#66dbd0', line6: '#f78da8', line7: '#f0905b', line8: '#bdb0a6',
  },
  {
    id: 'cobalt-signal',
    label: 'Cobalt Signal',
    mode: 'dark',
    description: 'Colour-blind-safe dark palette pairing sky blue and vermilion',
    colorBlindSafe: true,
    highContrast: false,
    bg: '#10141c',
    chromeBg: '#161b26',
    toolbarBg: '#1c2331',
    popoverBg: '#222a3a',
    cardBg: '#0b0e14',
    fieldBg: '#141923',
    border: '#263144',
    grid: 'rgba(200,215,240,0.05)',
    cross: '#55647c',
    sessionMark: '#283347',
    text: '#edf1f7',
    text2: '#a2afc4',
    up: '#5ec2f7',
    down: '#e86e2c',
    accent: '#5ec2f7',
    drawing: '#96c2ff',
    warn: '#f5cc42',
    line1: '#6db5ff', line2: '#f5c44e', line3: '#73d98e', line4: '#c49eff',
    line5: '#5ee0d4', line6: '#fa8fb3', line7: '#f0864b', line8: '#aeb9cc',
  },
  {
    id: 'obsidian-contrast',
    label: 'Obsidian Contrast',
    mode: 'dark',
    description: 'High-contrast pitch-black canvas with electric cyan and marigold',
    colorBlindSafe: true,
    highContrast: true,
    bg: '#000000',
    chromeBg: '#0b0c0f',
    toolbarBg: '#14171c',
    popoverBg: '#191c22',
    cardBg: '#050608',
    fieldBg: '#0f1116',
    border: '#363c46',
    grid: 'rgba(255,255,255,0.09)',
    cross: '#7b8494',
    sessionMark: '#333944',
    text: '#ffffff',
    text2: '#c8cdd6',
    up: '#5ad4ff',
    down: '#e87e24',
    accent: '#5ad4ff',
    drawing: '#94caff',
    warn: '#ffe14d',
    line1: '#7ec0ff', line2: '#ffd052', line3: '#7ae890', line4: '#d4a6ff',
    line5: '#64f0e2', line6: '#ff94bd', line7: '#ff9b54', line8: '#c6d0df',
  },
  {
    id: 'warm-linen',
    label: 'Warm Linen',
    mode: 'light',
    description: 'Low-glare warm parchment canvas with botanical teal and brick red',
    colorBlindSafe: false,
    highContrast: false,
    bg: '#f8f5ef',
    chromeBg: '#f0ebe1',
    toolbarBg: '#e8e1d4',
    popoverBg: '#fdfbf7',
    cardBg: '#fcfaf5',
    fieldBg: '#f2ede4',
    border: '#d6cfc2',
    grid: '#e9e3d8',
    cross: '#8a8275',
    sessionMark: '#d7cfc1',
    text: '#1f2226',
    text2: '#514d44',
    up: '#0b755f',
    down: '#bf3226',
    accent: '#1d52b8',
    drawing: '#1d52b8',
    warn: '#855700',
    line1: '#1d52b8', line2: '#8a5700', line3: '#2e6e18', line4: '#7034bd',
    line5: '#086d78', line6: '#ad2465', line7: '#a8451e', line8: '#4d5b6e',
  },
  {
    id: 'mist-slate',
    label: 'Mist Slate',
    mode: 'light',
    description: 'Cool mineral-gray workspace with emerald and berry-rose candles',
    colorBlindSafe: false,
    highContrast: false,
    bg: '#f3f6fa',
    chromeBg: '#e9eff6',
    toolbarBg: '#dfe7f0',
    popoverBg: '#ffffff',
    cardBg: '#fbfdff',
    fieldBg: '#edf2f8',
    border: '#ccd6e3',
    grid: '#e3eaf2',
    cross: '#7c8b9e',
    sessionMark: '#cfd9e6',
    text: '#17212e',
    text2: '#465466',
    up: '#0a755d',
    down: '#b8225a',
    accent: '#234ec2',
    drawing: '#234ec2',
    warn: '#855500',
    line1: '#234ec2', line2: '#8a5500', line3: '#2c6e18', line4: '#6e34bd',
    line5: '#086c78', line6: '#ab2260', line7: '#a6441d', line8: '#48576b',
  },
  {
    id: 'clear-horizon',
    label: 'Clear Horizon',
    mode: 'light',
    description: 'Colour-blind-safe daylight theme with royal blue and burnt ochre',
    colorBlindSafe: true,
    highContrast: false,
    bg: '#fcfdff',
    chromeBg: '#f1f4fa',
    toolbarBg: '#e7edf6',
    popoverBg: '#ffffff',
    cardBg: '#ffffff',
    fieldBg: '#f3f6fb',
    border: '#ced6e3',
    grid: '#e8edf5',
    cross: '#7f8a9c',
    sessionMark: '#d4dce8',
    text: '#131820',
    text2: '#495364',
    up: '#004e9e',
    down: '#c44d00',
    accent: '#004e9e',
    drawing: '#004e9e',
    warn: '#8c5900',
    line1: '#0056b3', line2: '#8f5a00', line3: '#2b7316', line4: '#7335c4',
    line5: '#067380', line6: '#b52468', line7: '#b04819', line8: '#4c5b70',
  },
];

export const BUILTIN_THEMES = Object.freeze([
  Object.freeze({
    id: 'dark',
    label: 'Graphite',
    mode: 'dark',
    description: 'Default dark theme with warm copper and silver candles',
    colorBlindSafe: true,
    highContrast: false,
    isDefault: true,
    builtIn: true,
    canvas: DARK_DEFAULT,
    css: DARK_CSS_DEFAULT,
  }),
  Object.freeze({
    id: 'light',
    label: 'Daylight',
    mode: 'light',
    description: 'Default light theme with crisp white canvas and teal/red candles',
    colorBlindSafe: false,
    highContrast: false,
    isDefault: true,
    builtIn: true,
    canvas: LIGHT_DEFAULT,
    css: LIGHT_CSS_DEFAULT,
  }),
  ...EXTRA_SPECS.map(spec => {
    const built = buildThemeTokens(spec);
    return Object.freeze({
      id: spec.id,
      label: spec.label,
      mode: built.mode,
      description: spec.description,
      colorBlindSafe: !!spec.colorBlindSafe,
      highContrast: !!spec.highContrast,
      isDefault: false,
      builtIn: true,
      canvas: Object.freeze(built.canvas),
      css: Object.freeze(built.css),
    });
  }),
]);

export const BUILTIN_BY_ID = Object.freeze(
  Object.fromEntries(BUILTIN_THEMES.map(t => [t.id, t]))
);

// Editable token groups for the Theme Editor (Customize tab).
export const EDITABLE_FIELDS = Object.freeze([
  { key: 'bg', label: 'Chart background', group: 'Canvas & Chrome', source: 'canvas' },
  { key: 'chromeBg', label: 'Panel & toolbar surface', group: 'Canvas & Chrome', source: 'css', cssVar: '--chrome-bg' },
  { key: 'grid', label: 'Grid lines', group: 'Canvas & Chrome', source: 'canvas' },
  { key: 'border', label: 'Borders & axis lines', group: 'Canvas & Chrome', source: 'canvas' },
  { key: 'cross', label: 'Crosshair lines', group: 'Canvas & Chrome', source: 'canvas' },
  { key: 'sessionMark', label: 'Session divider', group: 'Canvas & Chrome', source: 'canvas' },

  { key: 'text', label: 'Primary text', group: 'Text', source: 'canvas' },
  { key: 'text2', label: 'Secondary & axis text', group: 'Text', source: 'canvas' },

  { key: 'up', label: 'Up candles & buys', group: 'Candles & Flow', source: 'canvas' },
  { key: 'down', label: 'Down candles & sells', group: 'Candles & Flow', source: 'canvas' },
  { key: 'accent', label: 'Accent & active highlight', group: 'Candles & Flow', source: 'canvas' },
  { key: 'drawing', label: 'Default drawing colour', group: 'Candles & Flow', source: 'canvas' },

  { key: 'warn', label: 'Warning role', group: 'Indicator Roles', source: 'canvas' },
  { key: 'line1', label: 'Line 1 (Blue)', group: 'Indicator Roles', source: 'canvas' },
  { key: 'line2', label: 'Line 2 (Amber)', group: 'Indicator Roles', source: 'canvas' },
  { key: 'line3', label: 'Line 3 (Green)', group: 'Indicator Roles', source: 'canvas' },
  { key: 'line4', label: 'Line 4 (Purple)', group: 'Indicator Roles', source: 'canvas' },
  { key: 'line5', label: 'Line 5 (Teal)', group: 'Indicator Roles', source: 'canvas' },
  { key: 'line6', label: 'Line 6 (Pink)', group: 'Indicator Roles', source: 'canvas' },
  { key: 'line7', label: 'Line 7 (Orange)', group: 'Indicator Roles', source: 'canvas' },
  { key: 'line8', label: 'Line 8 (Slate)', group: 'Indicator Roles', source: 'canvas' },
]);

export const EDITABLE_KEYS = Object.freeze(EDITABLE_FIELDS.map(f => f.key));

// Per-chart overrideable fields (This Chart tab).
export const PER_CHART_FIELDS = Object.freeze([
  { key: 'bg', label: 'Background' },
  { key: 'grid', label: 'Grid lines' },
  { key: 'border', label: 'Axis & frame border' },
  { key: 'text', label: 'Primary text' },
  { key: 'text2', label: 'Muted & axis text' },
  { key: 'up', label: 'Up candles' },
  { key: 'down', label: 'Down candles' },
  { key: 'accent', label: 'Line / Area / Accent' },
  { key: 'cross', label: 'Crosshair' },
  { key: 'drawing', label: 'Drawings' },
]);

export const PER_CHART_COLOR_KEYS = Object.freeze(PER_CHART_FIELDS.map(f => f.key));

/** Extract the editable base values from a theme definition ({ canvas, css }). */
export function extractEditableValues(def) {
  const out = {};
  for (const f of EDITABLE_FIELDS) {
    const raw = f.source === 'css' ? def.css?.[f.cssVar] : def.canvas?.[f.key];
    out[f.key] = rgbToHex(raw, '#808080');
  }
  return out;
}
