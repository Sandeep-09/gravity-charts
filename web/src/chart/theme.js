// Canvas colours (spec/UI-SPEC.md, spec/tokens.json). Keep in sync with the CSS tokens in styles/app.css.
const DARK = {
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
  // footprint (§10.1)
  fpBuy: [217, 119, 87], fpSell: [206, 206, 206],
  fpText: '#e8e6e3', fpBuyImb: '#ff9a72', fpSellImb: '#ffffff',
  fpPoc: '#f8f8f8', fpVA: 'rgba(232,232,240,0.55)',
  // volume profile (§10.2)
  vpBuy: 'rgba(217,119,87,0.55)', vpSell: 'rgba(206,206,206,0.55)',
  vpBuyOut: 'rgba(217,119,87,0.22)', vpSellOut: 'rgba(206,206,206,0.22)',
  vpBuyPoc: 'rgba(217,119,87,0.85)', vpSellPoc: 'rgba(206,206,206,0.85)',
  vpPoc: '#d97757', vpVA: 'rgba(232,230,227,0.35)',
  lvn: '#d6a45c',
  // bubbles (§10.5)
  bubbleBuy: 'rgba(217,119,87,0.28)', bubbleBuyStroke: 'rgba(217,119,87,0.9)',
  bubbleSell: 'rgba(206,206,206,0.28)', bubbleSellStroke: 'rgba(206,206,206,0.9)',
  bubbleText: '#e8e6e3',
  // heatmap best bid/ask (§10.3)
  bestBid: 'rgba(217,119,87,0.8)', bestAsk: 'rgba(206,206,206,0.8)',
  cvdUp: '#cc7c5e', cvdDown: '#cecece', zero: '#2a2a2e',
  drawing: '#5b9cf6', drawingSel: '#ffffff',
  font: '"Inter", -apple-system, "Helvetica Neue", Arial, sans-serif',
};
// Measured reference swatches are sRGB (embedded screenshot ICC converted).
// A theme mutates one shared object so every existing canvas layer sees it immediately.
const LIGHT = {
  ...DARK, bg:'#ffffff', border:'#e2e5e9', grid:'#f1f1f2', text:'#25292e',
  text2:'#575e68', warm:'#30343a', warmSoft:'#626973', axisDim:'#a3a9b0',
  axisMajor:'#444950', timeText:'#30343a', accent:'#2864dc', up:'#119d7d', down:'#e93c32',
  upVol:'rgba(17,157,125,.20)', downVol:'rgba(233,60,50,.20)',
  upVolDim:'rgba(17,157,125,.12)', downVolDim:'rgba(233,60,50,.12)',
  lastUp:'rgba(17,157,125,.35)', lastDown:'rgba(233,60,50,.35)',
  tagUp:'#119d7d', tagDown:'#e93c32', tagText:'#ffffff',
  cross:'#9da6b1', crossLabel:'#20242a', crossLabelText:'#ffffff',
  timeHover:'#f3f5f7', ageText:'#575e68', sessionMark:'#dce1e7',
  fpBuy:[17,157,125], fpSell:[233,60,50], fpText:'#25292e',
  fpBuyImb:'#0000ff', fpSellImb:'#0000ff', fpPoc:'#484e57', fpVA:'rgba(60,68,80,.45)',
  vpBuy:'rgba(17,157,125,.55)', vpSell:'rgba(233,60,50,.55)',
  vpBuyOut:'rgba(17,157,125,.22)', vpSellOut:'rgba(233,60,50,.22)',
  vpBuyPoc:'rgba(17,157,125,.85)', vpSellPoc:'rgba(233,60,50,.85)',
  vpPoc:'#2864dc', vpVA:'rgba(60,68,80,.4)', lvn:'#a86b11',
  bubbleBuy:'rgba(17,157,125,.25)', bubbleBuyStroke:'#119d7d',
  bubbleSell:'rgba(233,60,50,.25)', bubbleSellStroke:'#e93c32', bubbleText:'#25292e',
  bestBid:'#119d7d', bestAsk:'#e93c32', cvdUp:'#119d7d', cvdDown:'#e93c32',
  zero:'#dce1e7', drawing:'#2864dc', drawingSel:'#20242a',
};
// Light footprint colors are the published chart's actual RGBA endpoints.
// Dark uses the same driver/opacity, with fixed light text and saturated endpoints
// chosen for legibility on the existing dark background (not dark-reference parity).
Object.assign(DARK, {blockExtrapolate:false,blockBase:[18,18,20,.1],blockPositive:[16,121,45,1],blockNegative:[186,38,57,1],blockText:'#f2f4f8',blockHighlight:'#a5bcff',profileText:'#ffffff',tooltip:'#17171c',tableLabel:'rgba(18,18,20,.85)',neutralCell:'rgba(255,255,255,.03)',profilePoc:'rgba(245,245,245,.9)',statsBase:[18,18,20,1],statsBlue:[66,80,195,1],statsPositive:[16,121,45,1],statsNegative:[186,38,57,1]});
Object.assign(LIGHT, {blockExtrapolate:true,blockBase:[255,255,255,.1],blockPositive:[5,179,0,1],blockNegative:[244,0,25,1],blockText:'#000000',blockHighlight:'#0000ff',profileText:'#25292e',tooltip:'#ffffff',tableLabel:'rgba(255,255,255,.92)',neutralCell:'#f3f5f7',profilePoc:'#515b68',statsBase:[255,255,255,1],statsBlue:[28,47,253,1],statsPositive:[23,163,18,1],statsNegative:[248,5,29,1]});
// Named roles for indicators (theme-roles.js): a warning tone and eight line hues that stay apart from each
// other and readable (4.5:1 or better) on the chart background of their own theme.
Object.assign(DARK, {name:'dark',warn:'#f2b01e',line1:'#7aa2f7',line2:'#e0af68',line3:'#9ece6a',line4:'#bb9af7',line5:'#73daca',line6:'#f38ba8',line7:'#d97757',line8:'#a3b1c6'});
Object.assign(LIGHT, {name:'light',warn:'#9c6b00',line1:'#2864dc',line2:'#94620a',line3:'#3f7a1e',line4:'#7c3fd0',line5:'#0b7a86',line6:'#c02c74',line7:'#b5522a',line8:'#566579'});
export const T = {...DARK};
export const THEMES = {dark:DARK,light:LIGHT};
export function applyTheme(value, root = globalThis.document?.documentElement) {
  const name = value === 'light' ? 'light' : 'dark';
  Object.assign(T, THEMES[name]);
  if(root) {root.dataset.theme=name;root.style.colorScheme=name;}
  return name;
}
export function isLightTheme() {return T.bg === LIGHT.bg;}
export const font = (px, w = 500) => `${w} ${px}px ${T.font}`;

// liquidity colour scale (tokens.json heatScale), alpha 0.7; 256 entries of [r,g,b,a]
export const HEAT_STOPS = [
  [0.0, [14, 10, 29]], [0.15, [47, 18, 73]], [0.3, [72, 22, 105]], [0.42, [70, 40, 118]], [0.5, [64, 68, 134]],
  [0.58, [53, 92, 137]], [0.66, [31, 119, 116]], [0.72, [29, 141, 116]], [0.8, [55, 166, 102]], [0.9, [201, 222, 32]], [1.0, [255, 255, 0]],
];
export const HEAT_LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    let k = 0; while (k < HEAT_STOPS.length - 2 && v > HEAT_STOPS[k + 1][0]) k++;
    const [a, ca] = HEAT_STOPS[k], [b, cb] = HEAT_STOPS[k + 1];
    const f = Math.min(1, Math.max(0, (v - a) / (b - a)));
    for (let c = 0; c < 3; c++) lut[i * 4 + c] = ca[c] + (cb[c] - ca[c]) * f;
    lut[i * 4 + 3] = Math.round(0.7 * 255);
  }
  return lut;
})();
export function heatColor(t, alpha = 0.7) {
  const i = Math.max(0, Math.min(255, Math.round(t * 255))) * 4;
  return `rgba(${HEAT_LUT[i]},${HEAT_LUT[i + 1]},${HEAT_LUT[i + 2]},${alpha})`;
}
