import {buildTPO, tpo, profileSourceInputs, openingType, marketDayType} from '../market-profile.js';
import {buildNiftyMarketProfile} from '../nifty-market-profile.js';

const start=Date.parse('2026-07-31T09:15:00+05:30');
const bar=(m,l,h=l,day=0)=>({t:start+(day*1440+m)*60000,l,h,o:l,c:h});
const build=(bars,opts={})=>buildTPO(bars,{tick:1,rowTicks:1,symbol:'NIFTY',...opts});
const days=[bar(0,10),bar(0,20,20,3),bar(0,30,30,4)];
export const cases={
  'Calendar grouping uses exchange weeks and months' (eq) {
    for (const period of ['Week','Month']) eq(build(days,{period}).map(p=>p.sessionCount),[1,2]);
    eq(build(days,{period:'Joined'})[0].rows.map(r=>r.letters),[[0],[13],[26]]);
  },
  'Custom hours exclude the end, reanchor letters and opening range' (eq) {
    const [p]=build([bar(0,1),bar(10,8),bar(14,9),bar(15,12),bar(40,99)],
      {hours:'Custom',startOffset:10,duration:30,ibMinutes:5});
    eq([p.low,p.high,p.ibLow,p.ibHigh,p.opening.high,p.start],[8,12,8,9,9,start+600000]);
  },
  'Regular CME hours exclude overnight bars' (eq) {
    const t=Date.parse('2026-10-30T13:30:00Z');
    const bars=[{...bar(0,5),t:t-60000},{...bar(0,7),t}];
    eq(build(bars,{symbol:'NQ',hours:'Regular'})[0].low,7);
    eq(build(bars,{symbol:'NQ',hours:'Full'})[0].low,5);
  },
  'Fitted rows use whole ticks' (eq) {
    const [p]=build([bar(0,100,110)],{rowMode:'Fitted',fitRows:5});
    eq([p.rowTicks,p.rows.length],[3,4]);
  },
  'Developing VA uses bracket prefixes and counts a repeated minute once' (eq) {
    const [p]=build([bar(0,1,3),bar(1,1),bar(30,3),bar(60,3)],{showDeveloping:true});
    eq(p.developing.map(r=>[r.poc,r.val,r.vah,r.total]),[[2,1,3,3],[3,1,3,4],[3,1,3,5]]);
  },
  'Captured volume determines VA independently of letters' (eq) {
    const opts={vaBasis:'Volume',sessionVolumeProfiles:{[start]:{status:'ready',tick:.5,rows:[[20,1,0],[22,1,1],[24,6,1]]}}};
    const bars=[bar(0,10,12),bar(30,10)];
    const [p]=build(bars,opts);
    eq([p.poc,p.val,p.vah,p.total],[12,12,12,4]);
    eq(build(bars,{...opts,symbol:'NIFTY_SPOT'})[0].volume,[]);
    eq(build(bars,{vaBasis:'Volume'})[0].poc,undefined);
  },
  'Fitted developing POC preserves the earlier grid' (eq) {
    const [p]=build([bar(0,10,12),bar(30,22)],{rowMode:'Fitted',fitRows:3,showDeveloping:true});
    eq(p.developing.map(d=>d.poc),[11,12]);
  },
  'Minute footprints build developing volume without using future snapshots' (eq) {
    const bars=[{...bar(0,10),fp:[[10,2,2]]},{...bar(30,15),fp:[[15,1,8]]}];
    const opts={vaBasis:'Volume',showDeveloping:true};
    eq(build(bars,opts)[0].developing.map(d=>[d.poc,d.total]),[[10,4],[15,13]]);
    eq(build([bar(0,10)],{...opts,sessionVolumeProfiles:{[start]:{status:'ready',tick:1,rows:[[10,1,1]]}}})[0].developing,[]);
  },
  'History flags respect hours, volume basis and price-only indexes' (eq) {
    const opts={hours:'Regular',vaBasis:'Volume',showSessionVolumeProfile:false,showDeveloping:true};
    const r=profileSourceInputs(opts,'NQ');
    eq([r.rthOnly,r.showSessionVolumeProfile,r.fp],[true,true,true]);
    const index=profileSourceInputs(opts,'NIFTY_SPOT');
    eq([index.showSessionVolumeProfile,index.fp],[false,false]);
  },
  'Tails and interior extrema remain distinct' (eq) {
    const [p]=build([bar(0,1,7),bar(30,3),bar(30,5)]);
    eq([p.buyingTail.low,p.buyingTail.high,p.sellingTail.low,p.sellingTail.high,p.peaks,p.valleys],[1,2,6,7,[3,5],[4]]);
  },
  'IB, closing range, framing and extension use observed prices' (eq) {
    const [p]=build([bar(0,10,11),bar(30,11,12),bar(60,12,15),bar(374,14,15)]);
    eq([p.ib,p.extension,p.closing,p.framing],[{high:12,low:10},{up:3,down:0},{high:15,low:14},null]);
    eq(build([bar(0,10,11),bar(30,11,12),bar(60,12,15)])[0].framing,'Up');
  },
  'Opening tests and IB extensions classify direction' (eq) {
    eq(openingType([bar(0,10,11),bar(1,11,14)]),'Open drive');
    eq(openingType([{...bar(0,9,11),o:10},bar(1,11,14)]),'Open test drive');
    const ib={low:10,high:12};
    eq(marketDayType(ib,{low:9,high:13}),'Neutral');
    eq(marketDayType(ib,{low:10,high:14},'Up'),'Trend');
  },
  'Prior session and naked POCs respect touches, gaps and limits' (eq) {
    const p=build([...days,bar(0,19,21,5)],{nakedLimit:1});
    eq([p[2].prior.poc,p[2].naked,p[3].naked],[20,[20],[30]]);
    eq(build([...days,bar(0,19,21,5)])[3].naked,[30,10]);
  },
  'Merge, split and expand use observed timestamps' (eq) {
    const p=build(days,{merges:[days[1].t],expanded:[start]});
    eq([p.length,p[0].expanded,p[0].sessionCount],[2,true,2]);
    const cut=bar(30,20);
    eq(build([days[0],cut],{splits:[cut.t]}).map(d=>[d.high,d.low]),[[10,10],[20,20]]);
  },
  'A missing opening stays visible, marked partial, without an initial balance' (eq) {
    const r=tpo.compute({bars:[bar(1,9)],symbol:'NIFTY',inputs:{}});
    eq(r.profiles.map(p=>[p.partial,p.ibHigh,p.ibLow]),[[true,null,null]]);
    eq(/Missing session open/.test(r.status),true);
    eq(build([]),[]);
  },
  'Nifty upper edges retain open and close without bridging gaps' (eq) {
    const [p]=buildNiftyMarketProfile([bar(0,10),bar(1,25),bar(15,25)],{tick:1,rowTicks:5});
    eq(p.rows.map(r=>[r.price,r.texts]),[[10,['O']],[25,['A','#']]]);
  }
};
