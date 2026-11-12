import { inp, emptyResult, line } from './lib/common.js';
import { periodId } from './lib/session.js';

const captured = b => b.flowCoverage !== 'unavailable' && Number.isFinite(b.bv) && Number.isFinite(b.sv);
export const deltaPercent = {
  id:'deltapercent',title:'Delta / Captured Volume %',group:'Order Flow',position:'pane',needs:['bars'],inputs:[],
  description:'Buy minus sell divided by captured classified volume. Dhan sides are quote-derived estimates; broker-only bars remain empty.',
  compute({bars}) { const r=emptyResult(),v=Float64Array.from(bars,b=>captured(b)&&b.bv+b.sv>0?100*(b.bv-b.sv)/(b.bv+b.sv):NaN);
    r.plots.push({id:'percent',title:'Delta %',type:'histogram',values:v,color:'#d97757',colors:Array.from(v,x=>x>=0?'#d97757':'#cecece')});r.levels.push({value:0,color:'#979aa5'});return r; }
};
export const sessionDelta = {
  id:'sessiondelta',title:'Session Buy / Sell Volume',group:'Order Flow',position:'pane',needs:['bars'],inputs:[],
  description:'Cumulative captured buy and sell volume, reset at each exchange session. NSE flow is estimated. Missing broker-only bars do not add volume.',
  compute({bars,symbol}){const r=emptyResult(),buy=new Float64Array(bars.length).fill(NaN),sell=buy.slice(),breaks=[];let key=null,bv=0,sv=0;
    bars.forEach((b,i)=>{const k=periodId(b.t,'session',symbol);if(k!==key){key=k;bv=sv=0;breaks.push(i);}if(!captured(b))return;buy[i]=bv+=b.bv;sell[i]=sv+=b.sv;});
    r.plots.push(line('buy','Captured buy',buy,'#d97757',1.5,{breaks}),line('sell','Captured sell',sell,'#cecece',1.5,{breaks}));return r;}
};
export const footprintPoc = {
  id:'footprintpoc',title:'Footprint POC',group:'Volume Profile',position:'overlay',needs:['bars','footprint'],inputs:[],
  description:'Highest captured-volume price in each footprint bar; no volume is distributed from OHLCV candles.',
  compute({bars,tick}){const r=emptyResult(),v=new Float64Array(bars.length).fill(NaN);
    bars.forEach((b,i)=>{if(b.flowCoverage==='unavailable')return;let max=0;for(const [price,sell,buy] of b.fp||[]){if(sell+buy>max){max=sell+buy;v[i]=price*tick;}}});
    r.plots.push(line('poc','Bar POC',v,'#d6a45c',2));return r;}
};
export const footprintImbalances = {
  id:'imbalancecount',title:'Footprint Imbalance Count',group:'Order Flow',position:'pane',needs:['bars','footprint'],
  description:'Diagonal buy/sell imbalances across adjacent tick rows. A zero opposing row needs the minimum volume. No OHLCV reconstruction; Dhan sides are estimated.',
  inputs:[inp.num('ratio','Imbalance ratio',3,{min:1.5,max:10,step:.5}),inp.num('minimum','Minimum side volume',2,{min:1,max:100000,step:1})],
  compute({bars,inputs}){const r=emptyResult(),buy=new Float64Array(bars.length).fill(NaN),sell=buy.slice();
    bars.forEach((b,i)=>{if(b.flowCoverage==='unavailable'||!b.fp?.length)return;const map=new Map(b.fp.map(row=>[row[0],row]));buy[i]=sell[i]=0;
      for(const [price,s,a]of b.fp){const below=map.get(price-1),above=map.get(price+1);
        if(below&&a>=inputs.minimum&&a>=inputs.ratio*below[1])buy[i]++;
        if(above&&s>=inputs.minimum&&s>=inputs.ratio*above[2])sell[i]--;}});
    r.plots.push({id:'buy',title:'Buy imbalances',type:'histogram',values:buy,color:'#d97757'},{id:'sell',title:'Sell imbalances',type:'histogram',values:sell,color:'#cecece'});return r;}
};
