// SUN family. Calculate all setups on five-minute candles, then mark the actual fill.
import { emptyResult, inp, line } from "./lib/common.js";
import { alpha } from "./lib/color.js";
import { nyOffset } from "./lib/session.js";
import { symbolMeta } from "../util.js";

const MIN=60000, FIVE=5*MIN;
const round = n => Math.round(n * 1e8) / 1e8;

function market(symbol) {
  const meta=symbolMeta(symbol) || {};
  const session=meta.session || {};
  const us=(session.tz || meta.tz)==='America/New_York' || /^(?:CME|COMEX)$/.test(meta.exchange)
    || (!meta.tz && /^(?:NQ|MNQ|ES|MES|GC|MGC)[FGHJKMNQUVXZ]?\d*$/.test(symbol || ''));
  function hm(value,fallback) {
    if (!value) return fallback;
    const [h,m]=value.split(':').map(Number);
    return h*60+m;
  }
  const open=hm(session.open,us?1080:555), close=hm(session.close,us?1020:930);
  const duration=(close-open+1440)%1440 || 1440;
  const local=t=>t+(us?nyOffset(t):330*MIN);
  return {
    meta,duration,zone:us?'ET':'IST',
    elapsed:t=>Math.floor((local(t)/MIN-open+1440)%1440),
    clock:t=>new Date(local(t)).toISOString().slice(11,16)
  };
}

// Match the research seed (first sample, not an SMA seed).
function average(xs, period) {
  const out = new Float64Array(xs.length);
  let y = xs[0];
  for (let i = 0; i < xs.length; i++) out[i] = y += 2 * (xs[i] - y) / (period + 1);
  return out;
}

function candles(source, tf, venue) {
  const bars = [];
  for (let i = 0; i < source.length; i++) {
    const x = source[i];
    const elapsed=venue.elapsed(x.t);
    if (elapsed>=venue.duration) continue;
    const t = Math.floor(x.t / FIVE) * FIVE;
    const last = bars.at(-1);
    if (tf === 60 && last?.t === t) {
      last.h = Math.max(last.h, x.h);
      last.l = Math.min(last.l, x.l);
      last.c = x.c;
      last.last = i;
    } else {
      const age=Math.floor(elapsed/5)*5;
      bars.push({ t, session:t-age*MIN, age, left:venue.duration-age, o:x.o, h:x.h, l:x.l, c:x.c, first:i, last:i });
    }
  }
  return bars;
}

function studies(bars) {
  const close = bars.map(x => x.c);
  const fast = average(close, 10), slow = average(close, 20);
  const smooth30 = average(average(close, 30), 2);
  const smooth60 = average(average(close, 60), 2);
  const atr = average(bars.map(({h,l},i) => i ? Math.max(h-l, Math.abs(h-close[i-1]), Math.abs(l-close[i-1])) : h-l),27);
  const F = [], S = [];
  let f, s;
  for (let i = 0; i < bars.length; i++) {
    // Align the higher timeframe to the venue, even when ordinary bars are missing.
    if ((bars[i].age+5)%15===0 || bars[i].left<=5 ||
        (i+1<bars.length && bars[i].session!==bars[i+1].session)) {
      f = f == null ? close[i] : f + 2 * (close[i]-f) / 11;
      s = s == null ? close[i] : s + 2 * (close[i]-s) / 21;
    }
    F.push(f); S.push(s);
  }
  return { fast, slow, smooth30, smooth60, atr, F, S };
}

function breakout(x, prev, i, { smooth30:a, smooth60:b, atr }) {
  const sign = a[i-1] > b[i-1] ? -1 : 1;
  const range = x.h-x.l, body = sign*(x.c-x.o);
  const wick = sign > 0 ? x.h-x.c : x.c-x.l;
  if (range <= 0 || body < 1.5*atr[i-1] || body < .65*range || wick > .2*range) return 0;
  if (sign*(x.o-(a[i-1]+b[i-1])/2) > 0 || sign*(prev.c-b[i-1]) > 0) return 0;
  return sign*(x.c-b[i-1]) > 0 && sign*(x.c-b[i]) > 0 ? sign : 0;
}

// Walk the first three subsequent candles in order. If a minute could have
// invalidated the setup before the trigger, its OHLC cannot establish a fill.
function trigger(bars, i, sign, tick, minutes, tf) {
  const x = bars[i];
  const level = round((sign > 0 ? x.h : x.l) + sign*tick);
  const stop = round((sign > 0 ? x.l : x.h) - sign*tick);
  function check(bar) {
    const hit = sign > 0 ? bar.h >= level : bar.l <= level;
    const failed = sign > 0 ? bar.l <= stop : bar.h >= stop;
    const gap = sign*(bar.o-level) >= 0;
    if (failed && !gap) return false;
    if (hit) return gap ? bar.o : level;
    return null;
  }
  for (let k = i+1; k <= i+3 && k < bars.length; k++) {
    const y = bars[k];
    if (y.t !== x.t+(k-i)*FIVE || y.session!==x.session || y.left<=15) break;
    // A minute run is useful only if it starts at the candle open.
    for (let slot=0; slot<5; slot++) {
      const bar = minutes.get(y.t+slot*MIN);
      if (!bar) break;
      const price = check(bar);
      if (price === false) return;
      if (price != null) return { bar:k, i:tf===60 ? bar.index : y.first, price, time:bar.t, exactMinute:true };
    }
    if (tf === 60) {
      if (y.last-y.first < 4) return;
      continue;
    }
    // Older charts sometimes lack minute history. Use only unambiguous 5m
    // touches and never claim minute precision for an intrabar trigger.
    const price = check(y);
    if (price === false) return;
    if (price != null) return { bar:k, i:y.first, price, time:y.t, exactMinute:price===y.o };
  }
}

function guideScanner(bars, {fast:u, slow:v, F, S}) {
  const side = i => F[i] > S[i] ? 1 : -1;
  const aligned = (i,b,p=bars[i].c) => b===side(i) && [u[i],v[i],F[i],S[i]].every(x => b*(p-x)>0);
  const spans = bars.map(({c},i) => 10000 * (Math.max(u[i],v[i],F[i],S[i])-Math.min(u[i],v[i],F[i],S[i]))/c);
  function quality(i,b) {
    const {o,h,l,c} = bars[i], body=b*(c-o), w=h-l;
    const end = b>0 ? c-l : h-c, tail = b>0 ? o-l : h-o;
    return body>0 && w>0 && ((body>=.5*w && end>=.75*w) || (tail>=.45*w && end>=.7*w));
  }
  function crossing(i,b) {
    if (i<3) return false;
    for (let k=i-3;k<i;k++) if (b*(bars[i].c-(b>0 ? bars[k].h : bars[k].l))<=0) return false;
    return true;
  }
  // Preserve the guide's setup priority: a return from the band or a trap
  // cannot be relabelled as a cluster just because those arrows are hidden.
  let pullback, lastCluster=-1, start=0;
  return function scan(i) {
    const x=bars[i], b=side(i);
    if (!i || x.session!==bars[i-1].session) { start=i; pullback=null; lastCluster=-1; }
    if (x.left<=20) return;
    function signal(kind,first) {
      pullback=null;
      const next=bars[i+1];
      if (next.t!==x.t+FIVE || next.session!==x.session || !aligned(i,b,next.o)) return;
      return {kind,first,side:b};
    }
    const touch=x.l<=Math.max(F[i],S[i]) && x.h>=Math.min(F[i],S[i]);
    const weak=b*(x.c-u[i])<0 && b*(x.c-v[i])<0;
    const holds=b*(x.c-S[i])>=0;
    if (pullback && (pullback.b!==b || !holds || i-pullback.i>6)) pullback=null;
    if (i>start && !pullback && aligned(i-1,b) && (weak || touch) && holds) pullback={i,b};
    if (pullback) {
      if (weak && !pullback.hit) pullback.trap=true;
      if (touch) pullback.hit=true;
    }
    if (!aligned(i,b) || !quality(i,b)) return 0;
    if (pullback?.hit && (pullback.trap || b*(F[i]-F[i-6])>0)) return signal(pullback.trap?'Trap':'Retest',pullback.i);
    if (i-start<5 || !crossing(i,b) || b*(u[i]-v[i])<=0 || b*(u[i]-u[i-1])<=0 ||
        b*(v[i]-v[i-1])<=0 || Math.abs(x.o-v[i-1])>.002*bars[i-1].c) return 0;
    for (let j=i-1;j>=Math.max(start+1,i-6);j--) {
      if (Math.max(spans[j-1],spans[j])>12 || 10000*Math.abs(F[j-1]-S[j-1])/bars[j-1].c>8) continue;
      if (b*(u[i]-v[i])<=Math.max(0,b*(u[j]-v[j]))) continue;
      let turn=false, prior=false;
      for (let k=Math.max(1,j-3);k<i;k++) {
        if (b*(u[k]-u[k-1])<=0) turn=true;
        if (k>j && crossing(k,b) && aligned(k,b) && quality(k,b)) prior=true;
      }
      if (!turn || prior) continue;
      if (j-1<=lastCluster) return 0;
      lastCluster=i;
      return signal('Cluster',Math.min(i-3,j-1));
    }
    return 0;
  };
}

// The original model requires a higher low / lower high relative to the
// preceding swing. Keep the comparison window fixed throughout a cloud visit.
function mainScanner(bars,{smooth30:f,smooth60:s,atr}) {
  const dir=i=>f[i]>s[i]?1:-1;
  const outside=i=>bars[i].l>Math.max(f[i],s[i])?1:bars[i].h<Math.min(f[i],s[i])?-1:0;
  const edge=(i,b)=>b>0?bars[i].h:-bars[i].l;
  const base=(i,b)=>b>0?bars[i].l:-bars[i].h;
  let flip=1,previous=-1,visit=null;
  return function scan(i) {
    if (!i) return;
    const x=bars[i],prev=bars[i-1],b=dir(i);
    if (dir(i-1)!==b) flip=i;
    if (outside(i)!==0 || flip===i || x.session!==prev.session) visit=null;
    if (!outside(i) && outside(i-1)===b) {
      const start=previous>=flip?previous:Math.max(0,flip-30);
      let top=start,ref=base(start,b);
      for (let k=start+1;k<i;k++) if (edge(k,b)>edge(top,b)) top=k;
      for (let k=start+1;k<=top;k++) ref=Math.min(ref,base(k,b));
      visit={ref,extreme:Infinity,ready:true};
      previous=i;
    }
    const width=x.h-x.l,body=b*(x.c-x.o),held=b*(x.c-s[i]);
    if (held<0) visit=null;
    if (visit) {
      visit.extreme=Math.min(visit.extreme,base(i,b));
      if (body<0) visit.ready=true;
    }
    if (x.left<=15) return;
    const finish=b>0?x.c-x.l:x.h-x.c, tail=b>0?x.o-x.l:x.h-x.o;
    const quality=width>0 && body>0 && (x.session!==prev.session || b*(x.c-prev.c)>0) &&
      ((tail>=.4*width && finish>=.6*width) || (body>=.45*width && finish>=.62*width));
    const slope=i>=30 && b*((f[i]+s[i])-(f[i-30]+s[i-30]))>=2*atr[i];
    let signal;
    if (visit?.ready && slope && quality) {
      visit.ready=false;
      if (visit.extreme>visit.ref) signal={kind:'Retest',side:b};
    }
    const momentum=x.age===0?0:breakout(x,prev,i,{smooth30:f,smooth60:s,atr});
    if (momentum) signal={kind:'Breakout',side:momentum};
    if (!outside(i) && dir(i-1)===b && b*(prev.c-s[i-1])<0 && held>0 &&
        slope && quality && body>=.45*atr[i-1]) signal={kind:'Reclaim',side:b};
    return signal;
  };
}

function boundary(bars,first,last,b,tick) {
  let value=Infinity;
  for (let i=first;i<=last;i++) value=Math.min(value,b>0?bars[i].l:-bars[i].h);
  return round(b*(value-tick));
}

// Only earlier entries matter to the one-position rule. Exit calculations are
// used for availability, never displayed in advance on an entry candle.
function exitTime(bars,minutes,e,tick,trail) {
  const b=e.side, start=bars[e.bar];
  let stop=e.stop, best=0;
  const crossed=x=>b*((b>0?x.l:x.h)-stop)<=0 || b*((b>0?x.h:x.l)-e.target)>=0;
  for (let j=e.bar;j<bars.length;j++) {
    const x=bars[j];
    if (x.session!==start.session || x.left<=15) return x.t-MIN;
    const begin=Math.max(e.time,x.t);
    let t=begin;
    for (;t<x.t+FIVE;t+=MIN) {
      const m=minutes.get(t);
      if (!m) break;
      if (crossed(m)) return t;
      best=Math.max(best,b*((b>0?m.h:m.l)-e.price));
    }
    if (t<x.t+FIVE) {
      if (crossed(x)) return x.t+4*MIN;
      best=Math.max(best,b*((b>0?x.h:x.l)-e.price));
    }
    if (trail>0 && best>=trail)
      stop=b*Math.max(b*stop,b*e.price,b*boundary(bars,Math.max(e.bar,j-1),j,b,tick));
  }
  return Infinity;
}

function calculate(source,tf,tick,minuteBars,venue,version,oneAtTime,trail) {
  const bars=candles(source,tf,venue),entries=[],state=studies(bars);
  const guide=guideScanner(bars,state),main=mainScanner(bars,state);
  const minutes=new Map();
  if (tf===60) source.forEach((x,index)=>minutes.set(x.t,{...x,index}));
  else for (const bar of minuteBars) minutes.set(bar.t,bar);
  let busy=-Infinity;
  for (let i=0;i+1<bars.length;i++) {
    const x=bars[i], next=bars[i+1];
    if (!i || x.session!==bars[i-1].session) busy=-Infinity;
    const g=version==='main'?null:guide(i);
    const m=version==='main'?main(i):null;
    if (i<59 || next.t!==x.t+FIVE || x.session!==next.session || next.left<=15) continue;
    if (tf===60 && (source[x.first].t!==x.t || x.last-x.first!==4 || source[next.first].t!==next.t)) continue;
    if (oneAtTime && (version==='guide'?next.t<=busy:x.t<busy)) continue;
    if (g && (version==='guide' || g.kind==='Cluster')) {
      const stop=boundary(bars,g.first,i,g.side,tick);
      const risk=round(g.side*(next.o-stop));
      if (risk>0) {
        const e={kind:g.kind,side:g.side,signal:x.t,bar:i+1,i:next.first,time:next.t,
          price:next.o,exactMinute:true,stop,target:round(next.o+3*g.side*risk)};
        entries.push(e);
        if (oneAtTime) busy=exitTime(bars,minutes,e,tick,trail);
      }
    }
    const sign=version==='main'?m?.side:version==='sun' && x.age>0?breakout(x,bars[i-1],i,state):0;
    if (!sign) continue;
    const fill=trigger(bars,i,sign,tick,minutes,tf);
    if (!fill) continue;
    const stop=boundary(bars,i,i,sign,tick);
    const e={kind:m?.kind || 'Breakout',side:sign,signal:x.t,...fill,stop,
      target:round(fill.price+3*(fill.price-stop))};
    entries.push(e);
    if (oneAtTime) busy=exitTime(bars,minutes,e,tick,0);
  }
  return {entries,bars,state};
}

export function sunEntries(source,tf,tick=.05,minuteBars=[],version='sun',symbol='NIFTY_SPOT') {
  return calculate(source,tf,tick,minuteBars,market(symbol),version,version!=='sun',90).entries;
}

// Reuse Gravity's cached bar snapshots. Older pages are bounded and fetched
// only for the visible area. No broker connections or subscriptions.
function entryMinutes(sources, bars, tf, symbol, a, b) {
  if (tf!==300 || !bars.length) return [];
  const pages=[];
  let loading=false;
  const end=Math.min(bars.length-1,Math.max(0,b));
  // Hidden tabs can have a negative plot width until their first paint.
  const start=Math.max(0,Math.min(a,end)-3);
  const base=Math.max(0,bars.length-1-Math.max(0,Math.floor((bars.length-1-end)/900))*900);
  for (let i=base;i>=0 && i>=start && pages.length<4;i-=900) {
    const newest=i===bars.length-1;
    const to=bars[i].t+FIVE-1;
    const query=new URLSearchParams({symbol,tf:60,limit:5000});
    if (!newest) query.set('to',to);
    const key=newest ? 'htf:'+symbol+':60' : 'entry:'+symbol+':'+to;
    const data=sources.get(key,'/api/bars?'+query,newest?15000:3600000,20000);
    if (data.value?.bars) pages.push(data.value.bars);
    else if (data.status==='loading') loading=true;
  }
  // Avoid printing a provisional five-minute price while the first minute
  // request is in flight. Older uncovered bars use the labelled fallback.
  return loading?null:pages.reverse().flat();
}

// On 1m charts show the last closed 5m values until its successor closes.
function cloud(r,study,n,tf,guide,inputs) {
  const {state,bars}=study;
  const project=values=>{
    const out=new Float64Array(n).fill(NaN);
    bars.forEach((x,i)=>{
      for(let j=x.first;j<=x.last;j++)
        out[j]=values[tf===60 && j-x.first<4?i-1:i];
    });
    return out;
  };
  const fast=project(guide?state.F:state.smooth30);
  const slow=project(guide?state.S:state.smooth60);
  const colors=Array.from(fast,(v,i)=>v>slow[i]?inputs.buy:inputs.sell);
  const band=guide?'15m EMA ':'Smoothed EMA ';
  const style={colors,priceLabel:false};
  r.plots.push(line('bandFast',band+(guide?10:30),fast,inputs.buy,1,style),
    line('bandSlow',band+(guide?20:60),slow,inputs.sell,1,style));
  const up=alpha(inputs.buy,16),down=alpha(inputs.sell,16);
  r.fills.push({from:'bandFast',to:'bandSlow',color:up,colors:colors.map(c=>c===inputs.buy?up:down)});
  if (guide) {
    r.plots.push(line('fast','5m EMA 10',project(state.fast),'theme:line1',1,{priceLabel:false}),
      line('slow','5m EMA 20',project(state.slow),'theme:line2',1,{priceLabel:false}));
  }
}

const labels={Breakout:'B',Retest:'R',Reclaim:'RC',Cluster:'C',Trap:'T'};
const switches={Breakout:'breakouts',Retest:'retests',Reclaim:'reclaims',Cluster:'clusters',Trap:'traps'};
function define(version,title,kinds,description) {
  const full=version!=='sun',guide=version==='guide';
  return {
    id:full?'sun'+version:'sun',title,group:'Trend',position:'overlay',needs:['bars','entryMinutes'],
    description:description+' · 5m signals on 1m or 5m charts. Hover the dot for entry details.',
    entryMinutes,
    inputs:[
      ...kinds.map(k=>inp.bool(switches[k],k+' ('+labels[k]+')',true,'Show entries')),
      ...(full?[inp.bool('oneAtTime','One open trade at a time',true,'Strategy'),
        inp.bool('showCloud','Show strategy cloud',true,'Display')]:[]),
      ...(guide?[inp.num('trail','Start trailing after (price points, 0 disables)',90,
        {min:0,max:100000,step:.01,group:'Strategy'})]:[]),
      inp.bool('showPrice','Show setup and entry price',true,'Display'),
      inp.color('buy','theme:up','Buy','Display'),
      inp.color('sell','theme:down','Sell','Display'),
    ],
    compute({bars,inputs,chartTf,entryMinutes=[],symbol,tick}) {
      const r=emptyResult(),venue=market(symbol);
      if (![60,300].includes(chartTf)) {r.status=title+' · Use a 1m or 5m chart';return r;}
      const step=Number(venue.meta.tick || (symbol && tick) || .05);
      const places=venue.meta.decimals ?? Math.max(2,String(step).split('.')[1]?.length || 0);
      const study=calculate(bars,chartTf,step,entryMinutes || [],venue,version,full && inputs.oneAtTime,inputs.trail);
      if (full && inputs.showCloud) cloud(r,study,bars.length,chartTf,guide,inputs);
      if (entryMinutes===null) {r.status=title+' · Checking 1m entry prices';return r;}
      if (!kinds.some(k=>inputs[switches[k]])) {r.status=title+' · All entries hidden';return r;}
      const entries=study.entries.filter(e=>inputs[switches[e.kind]]).sort((a,b)=>a.i-b.i);
      for (const [j,e] of entries.entries()) {
        const buy=e.side>0, color=buy?inputs.buy:inputs.sell, price=e.price.toFixed(places);
        const timing=(e.exactMinute?'':'5m bar ')+venue.clock(e.time)+' '+venue.zone+
          (e.exactMinute?'':' · minute unavailable');
        const tooltip=title+' · '+e.kind+' · '+(buy?'Buy':'Sell')+' '+price+' · '+timing+
          ' · setup '+venue.clock(e.signal)+(full?' · SL '+e.stop.toFixed(places)+' · 3R '+e.target.toFixed(places):'');
        const position=buy?'below':'above';
        r.shapes.push({kind:'circle',i:e.i,price:e.price,size:7,stroke:'theme:text',strokeWidth:1.25,color,tooltip});
        const edge=buy?bars[e.i].l:bars[e.i].h;
        if (inputs.showPrice) {
          const nearestBars=Math.min(e.i-(entries[j-1]?.i ?? -Infinity),(entries[j+1]?.i ?? Infinity)-e.i);
          const compactText=(buy?'↑ ':'↓ ')+labels[e.kind];
          r.shapes.push({kind:'label',i:e.i,compactText,nearestBars,price:edge,position,background:color,
            textColor:'theme:bg',textSize:11,text:compactText+' '+price,tooltip});
        } else {
          r.shapes.push({kind:buy?'triangle-up':'triangle-down',i:e.i,price:edge,position,size:10,color,tooltip});
        }
      }
      if (!r.shapes.length) r.status=title+(study.bars.length<61?' · Load at least 61 five-minute candles':' · No confirmed entries in loaded bars');
      return r;
    },
  };
}

export const sun=define('sun','SUN',['Breakout','Cluster'],'B momentum breakout · C cluster');
export const sunMain=define('main','SUN MAIN',['Retest','Reclaim','Breakout'],'Original cloud · R retest · RC reclaim · B breakout');
export const sunGuide=define('guide','SUN GUIDE',['Retest','Trap','Cluster'],'5m and 15m EMA alignment · R retest · T trap · C cluster');
