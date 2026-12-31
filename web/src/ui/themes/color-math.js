// Colour science utilities for themes: parsing, compositing, WCAG 2.1 contrast,
// CIE L*a*b* perceptual distance, and Machado (2009) colour-vision deficiency simulation.
import { parseColor } from '../../indicators/lib/color.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const hex2 = n => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');

/** Parse a CSS colour string or [r,g,b(,a)] array into [r, g, b, a] with 0..255 RGB and 0..1 alpha. */
export function toRgba(color) {
  if (Array.isArray(color) && color.length >= 3 && color.slice(0, 3).every(Number.isFinite)) {
    const a = color.length > 3 && Number.isFinite(color[3]) ? clamp(color[3], 0, 1) : 1;
    return [clamp(color[0], 0, 255), clamp(color[1], 0, 255), clamp(color[2], 0, 255), a];
  }
  const parsed = parseColor(color);
  if (!parsed) return null;
  return [clamp(parsed[0], 0, 255), clamp(parsed[1], 0, 255), clamp(parsed[2], 0, 255), clamp(parsed[3], 0, 1)];
}

export function isValidColor(color) {
  return toRgba(color) !== null;
}

/** Convert [r, g, b] or CSS colour string to lowercase #rrggbb. Returns fallback if invalid. */
export function rgbToHex(color, fallback = null) {
  const rgba = toRgba(color);
  return rgba ? '#' + hex2(rgba[0]) + hex2(rgba[1]) + hex2(rgba[2]) : fallback;
}

/** Normalize a strict #rgb or #rrggbb hex string to lowercase #rrggbb, or null if invalid. */
export function normalizeHex(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  return null;
}

/** Format an opaque colour with explicit alpha (0..1) as rgba(r,g,b,a). */
export function withAlpha(color, alpha) {
  const rgba = toRgba(color);
  if (!rgba) return color;
  const a = clamp(alpha, 0, 1);
  return `rgba(${Math.round(rgba[0])},${Math.round(rgba[1])},${Math.round(rgba[2])},${Number(a.toFixed(3))})`;
}

/** Porter-Duff source-over alpha composite of foreground over opaque background. */
export function compositeOver(fg, bg) {
  const f = toRgba(fg), b = toRgba(bg);
  if (!f || !b) return null;
  const a = f[3];
  if (a >= 1) return [f[0], f[1], f[2], 1];
  return [
    f[0] * a + b[0] * (1 - a),
    f[1] * a + b[1] * (1 - a),
    f[2] * a + b[2] * (1 - a),
    1,
  ];
}

/** Linear RGB mix of two colours: t=0 returns a, t=1 returns b. Returns #rrggbb. */
export function mixColor(a, b, t) {
  const ca = toRgba(a), cb = toRgba(b);
  if (!ca || !cb) return rgbToHex(a) || rgbToHex(b) || '#808080';
  const k = clamp(t, 0, 1);
  return rgbToHex([
    ca[0] + (cb[0] - ca[0]) * k,
    ca[1] + (cb[1] - ca[1]) * k,
    ca[2] + (cb[2] - ca[2]) * k,
  ]);
}

// ---------- WCAG 2.1 Relative Luminance & Contrast Ratio (IEC 61966-2-1 sRGB)

export function srgbChannelToLinear(c8) {
  const v = clamp(c8, 0, 255) / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function linearToSrgbChannel(lin) {
  const c = clamp(lin, 0, 1);
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return clamp(Math.round(s * 255), 0, 255);
}

/** WCAG 2.1 relative luminance in [0, 1]. Composites semi-transparent fg over bg when bg is supplied. */
export function relativeLuminance(color, bg = null) {
  let rgba = toRgba(color);
  if (!rgba) return NaN;
  if (rgba[3] < 1 && bg != null) rgba = compositeOver(rgba, bg);
  if (!rgba) return NaN;
  return (
    0.2126 * srgbChannelToLinear(rgba[0]) +
    0.7152 * srgbChannelToLinear(rgba[1]) +
    0.0722 * srgbChannelToLinear(rgba[2])
  );
}

/** WCAG 2.1 contrast ratio in [1, 21]. Semi-transparent fg is composited over bg first. */
export function contrastRatio(fg, bg) {
  const lBg = relativeLuminance(bg);
  const lFg = relativeLuminance(fg, bg);
  if (!Number.isFinite(lBg) || !Number.isFinite(lFg)) return NaN;
  const hi = Math.max(lFg, lBg);
  const lo = Math.min(lFg, lBg);
  return (hi + 0.05) / (lo + 0.05);
}

export const WCAG_AA_NORMAL = 4.5;
export const WCAG_AA_LARGE = 3.0;

export function meetsWCAG_AA(fg, bg, large = false) {
  const r = contrastRatio(fg, bg);
  return Number.isFinite(r) && r >= (large ? WCAG_AA_LARGE : WCAG_AA_NORMAL);
}

/** Pick dark or light ink with higher WCAG contrast on the given background. */
export function pickContrastingInk(bg, darkInk = '#000000', lightInk = '#ffffff') {
  return contrastRatio(darkInk, bg) >= contrastRatio(lightInk, bg) ? darkInk : lightInk;
}

// ---------- CIE XYZ (D65) & CIE 1976 L*a*b* perceptual distance

export function rgbToLab(color) {
  const rgba = toRgba(color);
  if (!rgba) return null;
  const r = srgbChannelToLinear(rgba[0]);
  const g = srgbChannelToLinear(rgba[1]);
  const b = srgbChannelToLinear(rgba[2]);
  // sRGB -> CIE XYZ (D65, 2-degree observer)
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = (0.2126729 * r + 0.7151522 * g + 0.0721750 * b) / 1.00000;
  const z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883;
  const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** Euclidean CIE 1976 Delta-E (ΔE*76) between two colours. */
export function deltaE76(a, b) {
  const la = rgbToLab(a), lb = rgbToLab(b);
  if (!la || !lb) return NaN;
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
}

/** Absolute CIE L* lightness difference between two colours. */
export function deltaL(a, b) {
  const la = rgbToLab(a), lb = rgbToLab(b);
  if (!la || !lb) return NaN;
  return Math.abs(la[0] - lb[0]);
}

// ---------- Machado, Oliveira & Fernandes (2009) Dichromacy Simulation (severity = 1.0, linear sRGB)

export const CVD_TYPES = Object.freeze(['protanopia', 'deuteranopia', 'tritanopia']);

const CVD_MATRICES = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.011820, 0.042940, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.303900],
  ],
};

/** Simulate full colour-vision deficiency (severity 1.0) on a colour; preserves alpha if present. */
export function simulateCVD(color, type) {
  if (!type || type === 'normal') return color;
  const M = CVD_MATRICES[type];
  if (!M) return color;
  const rgba = toRgba(color);
  if (!rgba) return color;
  const r = srgbChannelToLinear(rgba[0]);
  const g = srgbChannelToLinear(rgba[1]);
  const b = srgbChannelToLinear(rgba[2]);
  const outR = linearToSrgbChannel(M[0][0] * r + M[0][1] * g + M[0][2] * b);
  const outG = linearToSrgbChannel(M[1][0] * r + M[1][1] * g + M[1][2] * b);
  const outB = linearToSrgbChannel(M[2][0] * r + M[2][1] * g + M[2][2] * b);
  if (rgba[3] < 1) return `rgba(${outR},${outG},${outB},${Number(rgba[3].toFixed(3))})`;
  return rgbToHex([outR, outG, outB]);
}

/**
 * Assess whether an up/down candle pair remains distinguishable across normal vision
 * and all three dichromacy types (protanopia, deuteranopia, tritanopia).
 */
export function assessCVD(upColor, downColor, { minDeltaE = 35 } = {}) {
  const normal = deltaE76(upColor, downColor);
  const protanopia = deltaE76(simulateCVD(upColor, 'protanopia'), simulateCVD(downColor, 'protanopia'));
  const deuteranopia = deltaE76(simulateCVD(upColor, 'deuteranopia'), simulateCVD(downColor, 'deuteranopia'));
  const tritanopia = deltaE76(simulateCVD(upColor, 'tritanopia'), simulateCVD(downColor, 'tritanopia'));
  const lightnessDiff = deltaL(upColor, downColor);
  const minSimulated = Math.min(protanopia, deuteranopia, tritanopia);
  return {
    normal,
    protanopia,
    deuteranopia,
    tritanopia,
    minDeltaE: minSimulated,
    deltaL: lightnessDiff,
    distinguishable: Number.isFinite(minSimulated) && minSimulated >= minDeltaE && normal >= minDeltaE,
  };
}

/**
 * Audit a theme's text, tag, indicator line, and candle contrast against WCAG 2.1 AA thresholds.
 * `strictTags` enforces >= 4.5 on price tags (defaults to false for legacy light parity, true for new themes).
 */
export function auditThemeContrast(theme, cssVars = null, { strictTags = false } = {}) {
  const checks = [];
  const check = (id, label, fg, bg, min, category) => {
    const ratio = contrastRatio(fg, bg);
    checks.push({ id, label, fg, bg, ratio, min, pass: Number.isFinite(ratio) && ratio >= min, category });
  };

  // Canvas text roles on chart background (>= 4.5 WCAG AA normal text)
  for (const [key, label] of [
    ['text', 'Primary text'],
    ['text2', 'Secondary text'],
    ['warm', 'Warm label text'],
    ['warmSoft', 'Soft warm text'],
    ['axisMajor', 'Price axis labels'],
    ['timeText', 'Time axis labels'],
    ['ageText', 'Countdown text'],
    ['fpText', 'Footprint text'],
    ['bubbleText', 'Bubble text'],
    ['profileText', 'Profile text'],
  ]) {
    if (theme[key]) check(`canvas.${key}`, label, theme[key], theme.bg, WCAG_AA_NORMAL, 'text');
  }

  // Crosshair label & price tags
  if (theme.crossLabelText && theme.crossLabel) {
    check('canvas.crossLabel', 'Crosshair label', theme.crossLabelText, theme.crossLabel, WCAG_AA_NORMAL, 'text');
  }
  const tagMin = strictTags ? WCAG_AA_NORMAL : WCAG_AA_LARGE;
  if (theme.tagText && theme.tagUp) check('canvas.tagUp', 'Up price tag', theme.tagText, theme.tagUp, tagMin, 'tag');
  if (theme.tagText && theme.tagDown) check('canvas.tagDown', 'Down price tag', theme.tagText, theme.tagDown, tagMin, 'tag');

  // Indicator line roles & warning on chart background (>= 4.5)
  for (let i = 1; i <= 8; i++) {
    const k = 'line' + i;
    if (theme[k]) check(`role.${k}`, `Indicator line ${i}`, theme[k], theme.bg, WCAG_AA_NORMAL, 'line');
  }
  if (theme.warn) check('role.warn', 'Warning role', theme.warn, theme.bg, WCAG_AA_NORMAL, 'line');

  // Candle visibility on chart background (>= 3.0 WCAG 2.1 non-text UI graphics)
  if (theme.up) check('candle.up', 'Up candle on background', theme.up, theme.bg, WCAG_AA_LARGE, 'candle');
  if (theme.down) check('candle.down', 'Down candle on background', theme.down, theme.bg, WCAG_AA_LARGE, 'candle');

  // Optional CSS chrome surfaces
  if (cssVars) {
    const surfaces = [
      ['--bg', 'Page canvas'],
      ['--chrome-bg', 'Chrome surface'],
      ['--chrome-toolbar', 'Toolbar surface'],
      ['--popover', 'Popover surface'],
      ['--card', 'Dialog card'],
      ['--field', 'Form field'],
    ];
    for (const [sVar, sLabel] of surfaces) {
      if (!cssVars[sVar]) continue;
      if (cssVars['--text']) check(`css.text@${sVar}`, `UI text on ${sLabel}`, cssVars['--text'], cssVars[sVar], WCAG_AA_NORMAL, 'chrome');
      if (cssVars['--text-muted']) check(`css.muted@${sVar}`, `Muted text on ${sLabel}`, cssVars['--text-muted'], cssVars[sVar], WCAG_AA_NORMAL, 'chrome');
    }
  }

  const failures = checks.filter(c => !c.pass);
  const textChecks = checks.filter(c => c.category === 'text' || c.category === 'chrome');
  const lineChecks = checks.filter(c => c.category === 'line');
  return {
    pass: failures.length === 0,
    checks,
    failures,
    minTextRatio: textChecks.length ? Math.min(...textChecks.map(c => c.ratio)) : NaN,
    minLineRatio: lineChecks.length ? Math.min(...lineChecks.map(c => c.ratio)) : NaN,
  };
}
