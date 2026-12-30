import { inp, emptyResult, line } from './lib/common.js';
import { anchoredPeriods, barStep } from './lib/coverage.js';
import { nan } from './lib/math.js';
import { colorList } from './tone.js';
import { flowMissing, needing } from './availability.js';
import { rowImbalance, IMB_RATIO, IMB_MIN } from '../chart/footprint-imbalance.js';
import { groupPriceRows } from '../chart/footprint-grid.js';
import { studyDefaults } from '../chart/studies.js';

const captured = b => b.flowCoverage !== 'unavailable' && Number.isFinite(b.bv) && Number.isFinite(b.sv);
export const deltaPercent = {
  id:'deltapercent',title:'Delta / Captured Volume %',group:'Order Flow',position:'pane',needs:['bars'],inputs:[colorList(['theme:up', 'Buy'], ['theme:down', 'Sell'])],
  description:'Buy minus sell divided by captured classified volume. Dhan sides are quote-derived estimates; broker-only bars remain empty.',
  compute: needing(flowMissing, ({bars,inputs}) => { const r=emptyResult(),v=Float64Array.from(bars,b=>captured(b)&&b.bv+b.sv>0?100*(b.bv-b.sv)/(b.bv+b.sv):NaN);
    r.plots.push({id:'percent',title:'Delta %',type:'histogram',values:v,color:inputs.colors[0],colors:Array.from(v,x=>inputs.colors[x>=0?0:1])});r.levels.push({value:0,color:'theme:muted/70'});return r; })
};
export const sessionDelta = {
  id:'sessiondelta',title:'Session Buy / Sell Volume',group:'Order Flow',position:'pane',needs:['bars'],inputs:[colorList(['theme:up', 'Buy'], ['theme:down', 'Sell'])],
  description:'Cumulative captured buy and sell volume, reset at each exchange session and blank until the session open is loaded. NSE flow is estimated. Missing broker-only bars do not add volume.',
  compute: needing(flowMissing, ({bars,inputs,symbol,chartTf}) => {const r=emptyResult(),buy=nan(bars.length),sell=nan(bars.length);
    const sessions=anchoredPeriods(bars,'session',symbol,barStep(bars,chartTf)),breaks=sessions.map(p=>p.first);
    for(const p of sessions){if(!p.startKnown)continue;let bv=0,sv=0;
      for(let i=p.first;i<=p.last;i++){const b=bars[i];if(i===p.mixedAt||!captured(b))continue;buy[i]=bv+=b.bv;sell[i]=sv+=b.sv;}}
    if(sessions.length&&!sessions.at(-1).startKnown)r.status='Session open not loaded · scroll back to load it';
    r.plots.push(line('buy','Captured buy',buy,inputs.colors[0],1.5,{breaks}),line('sell','Captured sell',sell,inputs.colors[1],1.5,{breaks}));return r;})
};
export const footprintPoc = {
  id:'footprintpoc',title:'Footprint POC',group:'Volume Profile',position:'overlay',needs:['bars','footprint'],inputs:[colorList(['theme:line2', 'Bar POC'])],
  description:'Highest captured-volume price in each footprint bar; no volume is distributed from OHLCV candles.',
  compute({bars,inputs,tick}){const r=emptyResult(),v=new Float64Array(bars.length).fill(NaN);
    bars.forEach((b,i)=>{if(b.flowCoverage==='unavailable')return;let max=0;for(const [price,sell,buy] of b.fp||[]){if(sell+buy>max){max=sell+buy;v[i]=price*tick;}}});
    r.plots.push(line('poc','Bar POC',v,inputs.colors[0],2));return r;}
};
/** Row height in ticks: the indicator's own setting, then the chart's footprint setting, then the symbol default. */
function imbalanceRowTicks(own, chartRowTicks, symbol) {
  const root = /^NIFTY(?:[FGHJKMNQUVXZ]\d{1,2})?$/.test(symbol || '') ? 'NIFTY' : symbol;
  for (const v of [own, chartRowTicks, studyDefaults('footprint', root).rowTicks]) if (Number.isFinite(+v) && +v >= 1) return Math.round(+v);
  return 1;
}
// The host replaces a bar's footprint array when its rows change, so closed bars are counted once per setting.
const counts = new WeakMap();
function barImbalances(fp, step, ratio, minimum) {
  const hit = counts.get(fp);
  if (hit && hit.step === step && hit.ratio === ratio && hit.minimum === minimum) return hit.result;
  const rows = new Map(groupPriceRows(fp, step).map(([key, s, a]) => [key, [s, a]]));
  let buys = 0, sells = 0;
  for (const key of rows.keys()) { const at = rowImbalance(rows, key, step, ratio, minimum); if (at.buy) buys++; if (at.sell) sells--; }
  const result = [buys, sells];
  counts.set(fp, { step, ratio, minimum, result });
  return result;
}
export const footprintImbalances = {
  id:'imbalancecount',title:'Footprint Imbalance Count',group:'Order Flow',position:'pane',needs:['bars','footprint'],
  description:'Counts the diagonal buy and sell imbalances the footprint marks in each bar, by the same rule: an opposing price with no trades counts as 1. Use the same ratio, minimum volume and price row size as the footprint. No OHLCV reconstruction; Dhan sides are estimated.',
  inputs:[inp.num('ratio','Imbalance ratio',IMB_RATIO,{min:1.5,max:10,step:.5}),inp.num('minimum','Minimum side volume',IMB_MIN,{min:1,max:100000,step:1}),
    inp.num('rowTicks','Price row size (ticks, 0 = auto)',0,{min:0,max:1000,step:1}),colorList(['theme:up', 'Buy'], ['theme:down', 'Sell'])],
  compute({bars,inputs,symbol,footprintRowTicks}){const r=emptyResult(),buy=new Float64Array(bars.length).fill(NaN),sell=buy.slice();
    const step=imbalanceRowTicks(inputs.rowTicks,footprintRowTicks,symbol);
    bars.forEach((b,i)=>{if(b.flowCoverage==='unavailable'||!b.fp?.length)return;
      [buy[i],sell[i]]=barImbalances(b.fp,step,inputs.ratio,inputs.minimum);});
    r.plots.push({id:'buy',title:'Buy imbalances',type:'histogram',values:buy,color:inputs.colors[0]},{id:'sell',title:'Sell imbalances',type:'histogram',values:sell,color:inputs.colors[1]});return r;}
};
