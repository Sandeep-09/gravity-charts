// Original NSE MP implementation. Time rows use observed OHLC ranges, while
// optional session volume is supplied separately from recorded quote flow.
import { inp, emptyResult } from './lib/common.js';
import { buildTPO, profileInputs, profileResult, profileSourceInputs } from './market-profile.js';

export function niftyMpLetter(index, isOpen=false, isClose=false) {
  if(isOpen)return 'O';if(isClose)return '#';
  if(index>=50)return niftyMpLetter(Math.floor(index/50)-1)+niftyMpLetter(index%50);
  let code=65+index;
  if(code>=79)code++;
  if(code>=91)code+=6;
  if(code>=111)code++;
  return String.fromCharCode(code);
}

export function niftyMpValueArea(rows, percentage=70, step=0) {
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
  return {poc:rows[poc].price,vah:rows[hi].price,val:lo>0?rows[lo-1].price:+(rows[0].price-step).toPrecision(12),total};
}

export function buildNiftyMarketProfile(bars, options={}) {
  const {tick=.1,bracket=15,ibPeriods=2,rowTicks=50,includeClosingSnapshot=true,symbol='NIFTY'}=options;
  return buildTPO(bars,{...options,tick,bracket,rowTicks:rowTicks||50,symbol,includeClosingSnapshot,
    ibMinutes:bracket*ibPeriods,nifty:{letter:niftyMpLetter,area:niftyMpValueArea}});
}

export const niftyMarketProfile={
  id:'marketprofile',title:'Nifty Market Profile',group:'Market Profile',position:'overlay',needs:['bars','sessionBars','sessionVolume'],profileSourceInputs,
  supportsSymbol:symbol=>/^NIFTY(?:[FGHJKMNQUVXZ]\d{1,2})?$/.test(symbol||''),
  description:'Nifty futures MP with independent 15-minute time periods, 50-tick price rows (₹5 at tick ₹0.10), two-period initial balance and 70% value area. Uses the linked MP format, retaining Gravity colours. Closing snapshots appear only when broker price history actually supplies them. Time rows use observed price ranges; session VP uses captured estimated quote flow only. Different broker inputs can produce different POC/VA levels.',
  inputs:[...profileInputs,inp.num('rowTicks','Price row size (ticks)',50,{min:1,max:10000,step:1}),inp.num('bracket','MP period (minutes)',15,{min:1,max:240,step:1}),
    inp.num('ibPeriods','Initial-balance periods',2,{min:1,max:12,step:1}),inp.num('va','Value area %',70,{min:10,max:99,step:1}),
    inp.num('widthPct','Maximum session profile width %',75,{min:10,max:95,step:1}),inp.num('sessions','Sessions shown',5,{min:1,max:10,step:1}),
    inp.select('display','Display','Histogram',['Histogram','Letters only','Split letters']),inp.select('layout','Layout','Session width',['Session width','Compact overlay']),
    inp.bool('showCandles','Show underlying chart / flow overlays',false),inp.bool('showVolumeBars','Show candle volume bars',false),inp.bool('showSessionVolumeProfile','Captured session volume profile',true),
    inp.bool('volumeBeside','Place volume beside letters',false),
    inp.bool('includeClosingSnapshot','Include observed closing snapshot',true),inp.bool('showVA','Value area background',true),inp.bool('showVALines','MP value area lines',false),
    inp.bool('showVALabels','MP value area labels',false),inp.bool('showPoc','MP POC',true),inp.bool('showPocLabel','MP POC label',false),inp.bool('showIB','Initial balance',true),
    inp.bool('showSingles','Single prints',true),inp.bool('showPoor','Poor high / low',true),inp.num('fontSize','Letter size',8,{min:5,max:20,step:1})],
  compute({bars,sessionBars,tick,inputs,symbol,sessionVolumeProfiles={}}){
    const r=emptyResult();r.profiles=[];r.profileOptions=inputs;r.profileComposite=false;
    if(!/^NIFTY(?:[FGHJKMNQUVXZ]\d{1,2})?$/.test(symbol||'')){r.status='Nifty futures MP: select NIFTY';return r;}
    const profiles=buildNiftyMarketProfile(sessionBars||bars,{...inputs,tick,symbol,sessionVolumeProfiles});
    return profileResult(profiles,inputs||{},symbol);
  }
};
