// Hand-worked tests for WCAG 2.1 luminance/contrast, alpha compositing, CIE Lab ΔE,
// and Machado (2009) colour-vision deficiency simulation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  srgbChannelToLinear,
  linearToSrgbChannel,
  relativeLuminance,
  contrastRatio,
  meetsWCAG_AA,
  compositeOver,
  mixColor,
  rgbToHex,
  normalizeHex,
  rgbToLab,
  deltaE76,
  simulateCVD,
  assessCVD,
  pickContrastingInk,
} from '../color-math.js';

const approx = (actual, expected, tol, msg) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg || ''}: expected ${expected} ± ${tol}, got ${actual}`);

test('WCAG 2.1 sRGB linearization matches hand-worked IEC 61966-2-1 values', () => {
  // Hand-worked:
  // c = 0 -> 0
  // c = 10 -> v = 10/255 = 0.039215686 <= 0.04045 -> v / 12.92 = 0.0030352698
  // c = 18 -> v = 18/255 = 0.070588235 > 0.04045 -> ((0.070588235 + 0.055)/1.055)^2.4 = 0.006048833
  // c = 118 (#76) -> v = 118/255 = 0.462745098 -> ((0.462745098 + 0.055)/1.055)^2.4 = 0.181164244
  // c = 255 -> 1.0
  assert.equal(srgbChannelToLinear(0), 0);
  assert.equal(srgbChannelToLinear(255), 1);
  approx(srgbChannelToLinear(10), 0.00303527, 1e-6, 'c=10');
  approx(srgbChannelToLinear(18), 0.00604883, 1e-6, 'c=18');
  approx(srgbChannelToLinear(118), 0.18116424, 1e-6, 'c=118');
  // Round-trip back to 8-bit sRGB
  for (const c of [0, 10, 18, 87, 118, 200, 255]) {
    assert.equal(linearToSrgbChannel(srgbChannelToLinear(c)), c);
  }
});

test('WCAG 2.1 relative luminance and contrast ratio match hand-worked values', () => {
  // Pure black vs pure white: (1 + 0.05) / (0 + 0.05) = 21.0
  assert.equal(relativeLuminance('#000000'), 0);
  assert.equal(relativeLuminance('#ffffff'), 1);
  approx(contrastRatio('#ffffff', '#000000'), 21.0, 1e-9, 'white on black');
  approx(contrastRatio('#000000', '#ffffff'), 21.0, 1e-9, 'symmetry');

  // WCAG AA boundary gray #767676 (118, 118, 118) on #ffffff:
  // L(#767676) = 0.181164244 -> (1.05) / (0.181164244 + 0.05) = 4.542224
  approx(relativeLuminance('#767676'), 0.18116424, 1e-6, 'L(#767676)');
  approx(contrastRatio('#767676', '#ffffff'), 4.5422, 1e-3, '#767676 on white');
  assert.equal(meetsWCAG_AA('#767676', '#ffffff'), true);
  // One step lighter: #777777 (119, 119, 119): L = 0.18447499 -> 1.05 / 0.234475 = 4.4781 < 4.5
  approx(contrastRatio('#777777', '#ffffff'), 4.4781, 1e-3, '#777777 on white');
  assert.equal(meetsWCAG_AA('#777777', '#ffffff'), false);
  assert.equal(meetsWCAG_AA('#777777', '#ffffff', true), true, 'large text passes >= 3.0');

  // Default Gravity Dark primary text #e6e7ec (230,231,236) on #121214 (18,18,20):
  // R=230->0.791298, G=231->0.799103, B=236->0.838799 => L = 0.2126*0.791298 + 0.7152*0.799103 + 0.0722*0.838799 = 0.800310
  // R=18->0.006049, G=18->0.006049, B=20->0.006995 => L = 0.006117
  // Ratio = (0.800310 + 0.05) / (0.006117 + 0.05) = 15.152
  approx(relativeLuminance('#121214'), 0.006117, 1e-5, 'L(dark bg)');
  approx(relativeLuminance('#e6e7ec'), 0.800310, 1e-5, 'L(dark text)');
  approx(contrastRatio('#e6e7ec', '#121214'), 15.152, 0.01, 'dark text on dark bg');

  // Pure red #ff0000: L = 0.2126, ratio on black = 0.2626 / 0.05 = 5.252, on white = 1.05 / 0.2626 = 3.9985
  approx(relativeLuminance('#ff0000'), 0.2126, 1e-6, 'L(red)');
  approx(contrastRatio('#ff0000', '#000000'), 5.252, 1e-3, 'red on black');
  approx(contrastRatio('#ff0000', '#ffffff'), 3.9985, 1e-3, 'red on white');
});

test('semi-transparent foreground composites over background before contrast', () => {
  // rgba(255,255,255,0.5) over #000000 -> [127.5, 127.5, 127.5]
  const comp = compositeOver('rgba(255, 255, 255, 0.5)', '#000000');
  assert.deepEqual(comp, [127.5, 127.5, 127.5, 1]);
  // L(127.5) = ((0.5 + 0.055) / 1.055)^2.4 = 0.214041 -> ratio on black = 0.264041 / 0.05 = 5.2808
  approx(contrastRatio('rgba(255,255,255,0.5)', '#000000'), 5.2808, 1e-3, '50% white on black');
});

test('CIE L*a*b* and ΔE*76 match hand-worked D65 reference values', () => {
  // Black -> L*=0, a*=0, b*=0; White -> L*=100, a*=0, b*=0; ΔE = 100
  const black = rgbToLab('#000000');
  const white = rgbToLab('#ffffff');
  approx(black[0], 0, 1e-4, 'black L*');
  approx(white[0], 100, 1e-3, 'white L*');
  approx(white[1], 0, 1e-2, 'white a*');
  approx(white[2], 0, 1e-2, 'white b*');
  approx(deltaE76('#000000', '#ffffff'), 100, 1e-2, 'black-white ΔE');
  assert.equal(deltaE76('#336699', '#336699'), 0);

  // Pure sRGB red #ff0000: X/Xn = 0.4124564/0.95047 = 0.433950, Y/Yn = 0.2126729, Z/Zn = 0.0193339/1.08883 = 0.0177566
  // f(X)=0.757088, f(Y)=0.596897, f(Z)=0.260887 => L*=53.24, a*=80.09, b*=67.20
  const red = rgbToLab('#ff0000');
  approx(red[0], 53.24, 0.05, 'red L*');
  approx(red[1], 80.09, 0.05, 'red a*');
  approx(red[2], 67.20, 0.05, 'red b*');
});

test('Machado 2009 CVD simulation preserves neutrals and collapses red/green while keeping blue/orange distinct', () => {
  // Row sums equal 1.0 -> pure white, black, and neutral gray are invariant across all 3 CVD types
  for (const type of ['protanopia', 'deuteranopia', 'tritanopia']) {
    assert.equal(simulateCVD('#ffffff', type), '#ffffff', `${type} white`);
    assert.equal(simulateCVD('#000000', type), '#000000', `${type} black`);
    assert.equal(simulateCVD('#808080', type), '#808080', `${type} mid-gray`);
  }

  // Hand-worked protanopia on pure red #ff0000 (linear [1, 0, 0]):
  // linOut = [0.152286, 0.114503, -0.003882 -> 0]
  // sRGB: R = round((1.055 * 0.152286^(1/2.4) - 0.055)*255) = round(0.42748*255) = 109 (0x6d)
  //       G = round((1.055 * 0.114503^(1/2.4) - 0.055)*255) = round(0.37299*255) = 95 (0x5f)
  //       B = 0 (0x00) => '#6d5f00'
  assert.equal(simulateCVD('#ff0000', 'protanopia'), '#6d5f00');

  // Hand-worked deuteranopia on pure green #00ff00 (linear [0, 1, 0]):
  // linOut = [0.860646, 0.672501, 0.042940]
  // sRGB: R = round((1.055*0.860646^(1/2.4)-0.055)*255) = 239 (0xef)
  //       G = round((1.055*0.672501^(1/2.4)-0.055)*255) = 214 (0xd6)
  //       B = round((1.055*0.042940^(1/2.4)-0.055)*255) = 58 (0x3a) => '#efd63a'
  assert.equal(simulateCVD('#00ff00', 'deuteranopia'), '#efd63a');

  // Red-green pair fails deuteranopia distinguishability; blue-vermilion passes all 3
  const redGreen = assessCVD('#42d191', '#f27782');
  assert.ok(redGreen.deuteranopia < 15, `red-green should collapse under deuteranopia, got ${redGreen.deuteranopia}`);
  assert.equal(redGreen.distinguishable, false);

  const blueOrange = assessCVD('#5ec2f7', '#e86e2c');
  assert.equal(blueOrange.distinguishable, true);
  assert.ok(blueOrange.protanopia >= 70);
  assert.ok(blueOrange.deuteranopia >= 80);
  assert.ok(blueOrange.tritanopia >= 90);
});

test('hex normalization, mixing, and contrasting ink helpers work cleanly', () => {
  assert.equal(normalizeHex('#ABC'), '#aabbcc');
  assert.equal(normalizeHex('  #1234EF '), '#1234ef');
  assert.equal(normalizeHex('not-a-color'), null);
  assert.equal(normalizeHex('#12345'), null);
  assert.equal(rgbToHex([0, 128, 255]), '#0080ff');
  assert.equal(mixColor('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(pickContrastingInk('#121214'), '#ffffff');
  assert.equal(pickContrastingInk('#ffffff'), '#000000');
});
