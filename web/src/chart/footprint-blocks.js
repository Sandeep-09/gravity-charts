import { isPreviousColors } from './color-presets.js';
import { previousBlockColor,previousBlockTextColor } from './previous-colors.js';
import { T } from './theme.js';
// Full grouped candle, independent of visible rows/bars. The public reference
// uses zero as a running-minimum sentinel; keep the price-sorted order stable.
export function blockRange(rows) {
  let minBuy=0,minSell=0,maxBuy=0,maxSell=0;
  for(const [,sell,buy] of rows) {
    if(!Number.isFinite(sell)||!Number.isFinite(buy))continue;
    if(minBuy===0)minBuy=buy;
    if(minSell===0)minSell=sell;
    minBuy=Math.min(minBuy,buy);minSell=Math.min(minSell,sell);
    maxBuy=Math.max(maxBuy,buy);maxSell=Math.max(maxSell,sell);
  }
  return {minBuy,minSell,maxBuy,maxSell};
}
export function blockStrength(sell,buy,range) {
  if(!range||![sell,buy].every(Number.isFinite)||sell<0||buy<0)return 0;
  const span=buy>sell?Math.abs(range.maxSell-range.minBuy):Math.abs(range.maxBuy-range.minSell);
  return span>0?Math.abs(buy-sell)/span:0;
}
const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
// RGB and alpha interpolate separately. Extrapolation is intentional: unlike a
// max-delta scale, no row is forced to the endpoint. CSS clips serialized RGB/A.
export function rgbaBetween(start,end,strength) {
  const t=Number.isFinite(strength)?strength:0;
  const rgb=start.slice(0,3).map((v,i)=>clamp(Math.round(v+(end[i]-v)*t),0,255));
  const alpha=clamp(start[3]+(end[3]-start[3])*t,0,1);
  return `rgba(${rgb.join(',')},${Number(alpha.toFixed(6))})`;
}
export function blockColor(sell,buy,range,maximumDelta=0) {
  if(isPreviousColors())return previousBlockColor(sell,buy,maximumDelta);
  if(![sell,buy].every(Number.isFinite)||sell<0||buy<0||buy===sell)return null;
  const strength=blockStrength(sell,buy,range);
  // Dark endpoints cap their luminance for fixed light text; light preserves
  // the observed reference extrapolation. Both use the same candle metric.
  return rgbaBetween(T.blockBase,buy>sell?T.blockPositive:T.blockNegative,T.blockExtrapolate?strength:Math.min(1,strength));
}
// Footprint text follows explicit theme tokens, never the fill luminance.
export function blockTextColor(fill,highlight=false) {return isPreviousColors()?previousBlockTextColor(fill,highlight):highlight?T.blockHighlight:T.blockText;}
export const snapEdge=(value,dpr=1)=>Math.round(value*dpr)/dpr;
