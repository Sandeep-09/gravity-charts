// Original NSE MP implementation. Time rows use observed OHLC ranges, while
// optional session volume is supplied separately from recorded quote flow.
import { inp, emptyResult } from './lib/common.js';
import { sessionProfileRange } from '../data/session-profile.js';

export function niftyMpLetter(index, isOpen=false, isClose=false) {
  if(isOpen)return 'O';if(isClose)return '#';
  let code=65+index;
  if(code>=79)code++;
  if(code>=91)code+=6;
  if(code>=111)code++;
  return String.fromCharCode(code);
}

export function niftyMpValueArea(rows, percentage=70) {
  if(!rows.length)return null;
  const counts=rows.map(r=>r.count),total=counts.reduce((sum,n)=>sum+n,0),max=Math.max(...counts);
  const middle=Math.min(rows.length-1,Math.round(rows.length/2));
  let poc=middle;
  for(let radius=0;radius<rows.length;radius++){
    const candidates=radius===0?[middle]:[middle-radius,middle+radius];
    const found=candidates.find(i=>i>=0&&i<rows.length&&counts[i]===max);
    if(found!==undefined){poc=found;break;}
  }
  let lo=poc,hi=poc,sum=counts[poc];const target=Math.ceil(total*percentage/100);
  while(sum<target&&(lo>0||hi<rows.length-1)){
    const down=lo>0?counts[lo-1]:-1,up=hi<rows.length-1?counts[hi+1]:-1;
    const lowerDistance=poc-lo+1,upperDistance=hi-poc+1;
    if(down>up||down===up&&lowerDistance<=upperDistance)sum+=counts[--lo];else sum+=counts[++hi];
  }
  // This MP format reports row upper bounds; VAL is the preceding row edge.
  return {poc:rows[poc].price,vah:rows[hi].price,val:rows[Math.max(0,lo-1)].price,total};
}

export function buildNiftyMarketProfile(bars,{tick=.1,rowTicks=50,bracket=15,ibPeriods=2,va=70,sessions=5,includeClosingSnapshot=true,sessionVolumeProfiles={}}={}) {
  if(!(tick>0)||!Array.isArray(bars))return [];
  const periodMs=bracket*60000,precision=Math.min(8,(String(tick).split('.')[1]||'').length),scale=10**precision;
  const stepUnits=Math.max(1,Math.round((rowTicks||50)*tick*scale)),step=stepUnits/scale,groups=new Map();
  for(const b of bars){
    if(!Number.isFinite(b.t)||!Number.isFinite(b.h)||!Number.isFinite(b.l)||b.h<b.l)continue;
    const range=sessionProfileRange(b.t,{provider:'Dhan',tz:'Asia/Kolkata'}),closeEnd=range.end+(includeClosingSnapshot?periodMs:0);
    if(b.t<range.start||b.t>=closeEnd)continue;
    let group=groups.get(range.start);
    if(!group)groups.set(range.start,group={...range,periods:new Map(),firstObserved:b.t,lastObserved:b.t});
    group.firstObserved=Math.min(group.firstObserved,b.t);group.lastObserved=Math.max(group.lastObserved,b.t);
    const index=Math.floor((b.t-range.start)/periodMs),previous=group.periods.get(index);
    if(!previous)group.periods.set(index,{index,t:b.t,o:Number.isFinite(b.o)?b.o:b.l,c:Number.isFinite(b.c)?b.c:b.h,h:b.h,l:b.l,last:b.t});
    else{previous.h=Math.max(previous.h,b.h);previous.l=Math.min(previous.l,b.l);if(b.t<previous.t){previous.t=b.t;previous.o=b.o??b.l;}if(b.t>=previous.last){previous.last=b.t;previous.c=b.c??b.h;}}
  }
  return [...groups.values()].sort((a,b)=>a.start-b.start).slice(-Math.max(1,sessions)).map(group=>{
    const periods=[...group.periods.values()].sort((a,b)=>a.index-b.index),cells=new Map();
    let ibHigh=-Infinity,ibLow=Infinity;
    const firstIndex=periods[0].index,lastIndex=periods.at(-1).index;
    for(const b of periods){
      const high=Math.round(b.h*scale),low=Math.round(b.l*scale),firstUpper=Math.ceil(high/stepUnits)*stepUnits;
      if(b.index<ibPeriods){ibHigh=Math.max(ibHigh,b.h);ibLow=Math.min(ibLow,b.l);}
      for(let upper=firstUpper;;upper-=stepUnits){
        let cell=cells.get(upper);if(!cell)cells.set(upper,cell={price:upper/scale,count:0,letters:[],texts:[]});
        const lower=upper-stepUnits,open=Math.round(b.o*scale),close=Math.round(b.c*scale);
        cell.letters.push(b.index);cell.texts.push(niftyMpLetter(b.index,b.index===firstIndex&&open<=upper&&open>lower,b.index===lastIndex&&close<=upper&&close>lower));cell.count++;
        if(lower<low)break;
      }
    }
    // An opening with its first minutes missing is not an initial balance.
    if(group.firstObserved>group.start){ibHigh=-Infinity;ibLow=Infinity;}
    const rows=[...cells.values()].sort((a,b)=>a.price-b.price),firstMulti=rows.findIndex(r=>r.count>1),lastMulti=rows.findLastIndex(r=>r.count>1);
    return {start:group.start,end:group.end+(includeClosingSnapshot?periodMs:0),mode:'NSE',renderMode:'nifty-mp',rowAnchor:'upper',rows,step,rowTicks:Math.round(step/tick),
      ...niftyMpValueArea(rows,va),brackets:periods.length,periodCount:lastIndex+1,bracketMinutes:bracket,lastPeriodTime:group.start+lastIndex*periodMs,
      ibHigh:Number.isFinite(ibHigh)?ibHigh:null,ibLow:Number.isFinite(ibLow)?ibLow:null,firstObserved:group.firstObserved,lastObserved:group.lastObserved,partial:group.firstObserved>group.start,
      closingSnapshot:periods.some(b=>b.t>=group.end),poorLow:rows[0]?.count>1,poorHigh:rows.at(-1)?.count>1,
      singlePrints:rows.filter((r,i)=>r.count===1&&i>firstMulti&&i<lastMulti).map(r=>r.price),
      volumeProfile:sessionVolumeProfiles[group.start]?.status==='ready'?sessionVolumeProfiles[group.start]:null};
  });
}

export const niftyMarketProfile={
  id:'marketprofile',title:'Nifty Market Profile',group:'Market Profile',position:'overlay',needs:['bars','sessionBars','sessionVolume'],
  supportsSymbol:symbol=>/^NIFTY(?:[FGHJKMNQUVXZ]\d{1,2})?$/.test(symbol||''),
  description:'Nifty futures MP with independent 15-minute time periods, 50-tick price rows (₹5 at tick ₹0.10), two-period initial balance and 70% value area. Uses the linked MP format, retaining Gravity colours. Closing snapshots appear only when broker price history actually supplies them. Time rows use observed price ranges; session VP uses captured estimated quote flow only. Different broker inputs can produce different POC/VA levels.',
  inputs:[inp.num('rowTicks','Price row size (ticks)',50,{min:1,max:10000,step:1}),inp.num('bracket','MP period (minutes)',15,{min:1,max:240,step:1}),
    inp.num('ibPeriods','Initial-balance periods',2,{min:1,max:12,step:1}),inp.num('va','Value area %',70,{min:10,max:99,step:1}),
    inp.num('widthPct','Maximum session profile width %',75,{min:10,max:95,step:1}),inp.num('sessions','Sessions shown',5,{min:1,max:10,step:1}),
    inp.select('display','Display','Histogram',['Histogram','Letters only','Split letters']),inp.select('layout','Layout','Session width',['Session width','Compact overlay']),
    inp.bool('showCandles','Show underlying chart / flow overlays',false),inp.bool('showVolumeBars','Show candle volume bars',false),inp.bool('showSessionVolumeProfile','Captured session volume profile',true),
    inp.bool('includeClosingSnapshot','Include observed 15:30 closing snapshot',true),inp.bool('showVA','Value area background',true),inp.bool('showVALines','MP value area lines',false),
    inp.bool('showVALabels','MP value area labels',false),inp.bool('showPoc','MP POC',true),inp.bool('showPocLabel','MP POC label',false),inp.bool('showIB','Initial balance',true),
    inp.bool('showSingles','Single prints',true),inp.bool('showPoor','Poor high / low',true),inp.num('fontSize','Letter size',8,{min:5,max:20,step:1})],
  compute({bars,sessionBars,tick,inputs,symbol,sessionVolumeProfiles={}}){
    const r=emptyResult();r.profiles=[];r.profileOptions=inputs;r.profileComposite=false;
    if(!/^NIFTY(?:[FGHJKMNQUVXZ]\d{1,2})?$/.test(symbol||'')){r.status='Nifty futures MP: select NIFTY';return r;}
    r.profiles=buildNiftyMarketProfile(sessionBars||bars,{...inputs,tick,sessionVolumeProfiles});
    r.sourceNote='MP: observed price ranges · VP: captured estimated quote flow only';r.status=r.sourceNote;return r;
  }
};
