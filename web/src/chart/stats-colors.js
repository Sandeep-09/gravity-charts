import { T, isLightTheme } from './theme.js';
import { rgbaBetween } from './footprint-blocks.js';
import { sessionStart } from '../util.js';
const clamp=v=>Math.max(0,Math.min(1,v));
const rgba=color=>{
  const hex=/^#([0-9a-f]{6})$/i.exec(color||'');
  if(hex){const n=parseInt(hex[1],16);return [n>>16,(n>>8)&255,n&255,1];}
  const components=color?.match(/[\d.]+/g)?.map(Number);
  return components?.length>=3?[...components.slice(0,3),components[3]??1]:null;
};
// Respect existing grading choices. Visible range is explicitly viewport-relative;
// Daily/Weekly/Whole chart include loaded off-screen bars. Rolling is causal.
export function statsRanges(row,bars,{grading='Rolling',root='NQ',a=0,b=bars.length-1,lookback=20}={}) {
  const offset=bars.length-row.values.length,groups=new Map();
  const key=i=>grading==='Daily'?sessionStart(bars[i].t,root):grading==='Weekly'?Math.floor((sessionStart(bars[i].t,root)+3*86400000)/604800000):0;
  const add=(range,v)=>{if(Number.isFinite(v)){range.min=Math.min(range.min,v);range.max=Math.max(range.max,v);}return range;};
  const empty=()=>({min:Infinity,max:-Infinity});
  if(grading!=='Rolling')for(let i=grading==='Visible range'?a:0;i<=(grading==='Visible range'?b:bars.length-1);i++){
    if(!bars[i])continue;const k=key(i),range=groups.get(k)||empty();groups.set(k,add(range,row.values[i-offset]));
  }
  return i=>{
    if(grading!=='Rolling')return groups.get(key(i))||empty();
    const range=empty();for(let j=Math.max(0,i-Math.max(1,lookback)+1);j<=i;j++)add(range,row.values[j-offset]);return range;
  };
}
const THEMES={
 'Teal / Rose':[[38,156,139,1],[212,71,111,1]],
 'Viridis':[[68,1,84,1],[33,145,140,1],[253,231,37,1]],
 'Inferno':[[0,0,4,1],[188,55,84,1],[252,255,164,1]],
};
export function statsColor(row,value,range,theme='Candle colors') {
  if(!Number.isFinite(value))return null;
  const signed=row.polarity==='diverging';
  // Signed quantities grade each side against zero; magnitudes use min..max.
  const strength=clamp(signed?(value>0?(range.max>0?value/range.max:0):(range.min<0?value/range.min:0)):(range.max>range.min?(value-range.min)/(range.max-range.min):0));
  const override=rgba(row.color);
  if(override)return rgbaBetween(T.statsBase,override,strength);
  const reference=theme==='Blue / Red'||theme==='Reference';
  if(reference)return rgbaBetween(T.statsBase,signed?(value>=0?T.statsPositive:T.statsNegative):T.statsBlue,strength);
  if(theme==='Monochrome')return rgbaBetween(T.statsBase,isLightTheme()?[80,85,95,1]:[150,158,174,1],strength);
  const palette=THEMES[theme];
  if(palette?.length===3){const t=strength*2,k=Math.min(1,Math.floor(t));return rgbaBetween(palette[k],palette[k+1],t-k);}
  if(palette)return rgbaBetween(T.statsBase,palette[signed&&value<0?1:0],strength);
  // Legacy Candle colors now actually follows the selected chart theme.
  return rgbaBetween(T.statsBase,rgba(value<0&&signed?T.down:T.up),strength);
}
export function statsTextColor(fill) {
  const rgb=rgba(fill);if(!rgb)return T.text;
  // Table text contrasts with the solid cell, as in the reference renderer.
  return .299*rgb[0]+.587*rgb[1]+.114*rgb[2]>150?'#000000':'#ffffff';
}
