// First light/full-block release: exact functions/stops restored from the
// correction backup, verified against the original deploy manifest. These
// tokens stay separate so switching never overwrites either palette.
import { T, isLightTheme } from './theme.js';
const COMMON = {
  blockBuy:[[250,254,250],[214,242,213],[174,231,172],[91,204,78],[0,170,0],[0,142,0],[0,77,0]],
  blockSell:[[255,247,248],[254,229,231],[252,152,162],[249,84,96],[223,32,58],[151,13,37],[82,0,16]],
};
const previousTokens=()=>({...COMMON,blockText:isLightTheme()?'#25292e':'#e8e6e3',blockHighlight:isLightTheme()?'#0000ff':'#9bacff'});
export function previousBlockMaximum(rows) {
  return rows.reduce((max, [,sell,buy]) => Math.max(max, Math.abs(buy-sell)), 0);
}
export function previousBlockColor(sell, buy, maximum) {
  const T=previousTokens();
  const delta=buy-sell;
  if(!Number.isFinite(delta)||!delta||!(maximum>0))return null;
  const strength=Math.min(1,Math.abs(delta)/maximum);
  const stops=delta>0?T.blockBuy:T.blockSell;
  const position=strength*(stops.length-1), i=Math.min(stops.length-2,Math.floor(position)), f=position-i;
  const rgb=stops[i].map((v,k)=>Math.round(v+(stops[i+1][k]-v)*f));
  return `rgb(${rgb.join(',')})`;
}
export function previousBlockTextColor(fill, highlight=false) {
  const T=previousTokens();
  // Deep rows need light text; saturated green still supports the reference blue.
  const rgb=fill?.match(/\d+/g)?.map(Number);
  const luminance=rgb?(.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]):255;
  if(fill && luminance<85)return highlight?'#b5c2ff':'#ffffff';
  if(fill && !isLightTheme())return highlight?'#0000ff':'#18201a';
  return highlight?T.blockHighlight:T.blockText;
}

export function previousStatsColor(row,value,maximum) {
  const k=maximum?Math.min(1,Math.abs(value)/maximum):0;
  if(row.polarity==='diverging')return value>=0?`rgba(217,119,87,${(0.08+0.55*k).toFixed(3)})`:`rgba(206,206,206,${(0.06+0.4*k).toFixed(3)})`;
  if(row.polarity==='magnitude')return row.color?previousHexA(row.color,0.08+0.5*k):`rgba(217,119,87,${(0.06+0.45*k).toFixed(3)})`;
  return T.neutralCell;
}
function previousHexA(c, a) {
  const m = /^#([0-9a-f]{6})$/i.exec(c); if (!m) return c;
  const n = parseInt(m[1], 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a.toFixed(3)})`;
}
