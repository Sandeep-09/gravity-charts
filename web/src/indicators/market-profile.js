// Gravity's time-at-price model. A row is counted once per observed time bracket,
// regardless of volume. Unobserved minutes and prices between gaps add nothing.
import { sessionProfileRange } from '../data/session-profile.js';
import { inp, emptyResult, line } from './lib/common.js';
import { anchoredPeriods, barOpens, barStep, fillWindow, priorPeriods, sessionHistory, periodStart } from './lib/coverage.js';
import { nan } from './lib/math.js';
import { periodId } from './lib/session.js';
import { symbolMeta } from '../util.js';
function rangeAt(t, symbol, rthOnly, cache) {
  const key = periodId(t, 'session', symbol);
  if (!cache.has(key)) {
    const root=/^(GC|NIFTY)(?:[FGHJKMNQUVXZ]\d{1,2})?$/.exec(symbol)?.[1] || symbol;
    cache.set(key,sessionProfileRange(t,{root,...symbolMeta(symbol)},rthOnly));
  }
  return cache.get(key);
}

export function profileValueArea(rows, fraction = .7, method = 'Two rows') {
  if (!rows.length) return null;
  let total = 0, max = -Infinity, poc = 0;
  const middle = (rows[0].price + rows.at(-1).price) / 2;
  rows.forEach((r, i) => {
    total += r.count;
    if (r.count > max || (r.count === max && Math.abs(r.price - middle) < Math.abs(rows[poc].price - middle))) { max = r.count; poc = i; }
  });
  let lo = poc, hi = poc, sum = rows[poc].count;
  while (sum < total * fraction && (lo > 0 || hi < rows.length - 1)) {
    if (method !== 'One row') {
      const down = Math.min(2,lo), up = Math.min(2,rows.length-1-hi);
      let below=0,above=0;
      for(let n=1;n<=down;n++)below+=rows[lo-n].count;
      for(let n=1;n<=up;n++)above+=rows[hi+n].count;
      if(up && (!down || above>=below)){hi+=up;sum+=above;}else{lo-=down;sum+=below;}
      continue;
    }
    const below = lo > 0 ? rows[lo - 1].count : -1, above = hi + 1 < rows.length ? rows[hi + 1].count : -1;
    if (above >= below && hi + 1 < rows.length) sum += rows[++hi].count;
    if (below >= above && lo > 0) sum += rows[--lo].count;
  }
  return { poc: rows[poc].price, val: rows[lo].price, vah: rows[hi].price, total };
}

const minute = 60000;

function sessionsFor(bars, o) {
  const ranges = new Map(), days = new Map();
  const regular = o.hours === 'Regular' || (!o.hours || o.hours === 'Saved') && o.rthOnly;
  for (const b of bars) {
    if (!Number.isFinite(b.t) || !Number.isFinite(b.l) || !Number.isFinite(b.h) || b.h < b.l) continue;
    // The Nifty profile keeps its fixed 09:15 to 15:30 grid; later prices are its closing period.
    const r = o.nifty && !regular && o.hours !== 'Full' ? sessionProfileRange(b.t, {provider:'Dhan',tz:'Asia/Kolkata'}) : rangeAt(b.t, o.symbol, regular, ranges);
    // Custom offsets are elapsed minutes from the exchange open, capped by its calendar.
    const custom = o.hours === 'Custom';
    const start = r.start + (custom ? (o.startOffset || 0) * minute : 0);
    const end = custom ? Math.min(r.end, start + (o.duration || 60) * minute) : r.end;
    const stop = end + (!custom && o.includeClosingSnapshot ? o.bracket * minute : 0);
    if (b.t < start || b.t >= stop) continue;
    if (!days.has(start)) days.set(start, {start, end:stop, close:end, mode:r.mode, bars:[]});
    days.get(start).bars.push(b);
  }
  return [...days.values()].sort((a,b)=>a.start-b.start).map(d=>{
    d.bars.sort((a,b)=>a.t-b.t);
    d.partial = d.bars[0].t !== d.start;
    return d;
  });
}

function groupsFor(days, o) {
  const groups = [], calendar = ['Week','Month'].includes(o.period);
  const cuts = new Set(o.splits), merges = new Set(o.merges);
  for (const day of days) {
    const key = calendar ? periodStart(day.start, o.period.toLowerCase(), o.symbol)
      : o.composite || o.period === 'Joined' ? 0 : day.start;
    let part;
    for (const b of day.bars) {
      if (!part || cuts.has(b.t)) {
        const start = part ? b.t : day.start;
        if (part) part.end = start;
        const prev = groups.at(-1);
        if (!prev || cuts.has(start) || (prev.key !== key && !merges.has(start))) {
          groups.push({key, parts:[], partialPeriod:calendar && !groups.length &&
            periodId(day.start,'session',o.symbol) !== periodId(key,'session',o.symbol)});
        }
        part = {...day, start, bars:[], sliced:start !== day.start};
        groups.at(-1).parts.push(part);
      }
      part.bars.push(b);
    }
  }
  return groups;
}

function extent(bars) {
  if (!bars.length) return null;
  let high = -Infinity, low = Infinity;
  for (const b of bars) { high = Math.max(high,b.h); low = Math.min(low,b.l); }
  return {high,low};
}

// Dalton, Jones & Dalton, Mind Over Markets, opening types and day structure.
// These are estimates. Quantify a drive as a directional move from the extreme,
// a test-drive as a brief probe then drive, a rejection-reverse as a failed
// excursion back through the open, and two-way trade as an auction. The 1/3
// probe and 2/3 close thresholds are local heuristics, not published cutoffs.
export function openingType(bars, prior) {
  const open = bars[0]?.o, close = bars.at(-1)?.c;
  if (!Number.isFinite(open) || !Number.isFinite(close) || bars.length < 2) return null;
  const {high,low} = extent(bars), up = close >= open;
  const probe = up ? open-low : high-open, move = up ? high-open : open-low;
  const extreme = bars.findIndex(b=>up ? b.h===high : b.l===low);
  const test = bars.findIndex(b=>up ? b.l===low : b.h===high);
  if (move > 0 && Math.abs(close-open) >= move*2/3) {
    if (!probe) return 'Open drive';
    if (test < extreme && probe <= move/3) return 'Open test drive';
    if (test < extreme && close !== open) return 'Open rejection reverse';
  }
  return prior ? 'Open auction ' + (open>=prior.low && open<=prior.high ? 'in range' : 'out of range') : 'Open auction';
}

// Two-sided IB extension is neutral. No extension is normal. One-sided
// extension is normal variation unless sustained directional trade extends
// at least another IB (trend). Separated distributions have interior singles.
export function marketDayType(ib, range, framing, separated) {
  if (!ib || ib.high === ib.low) return null;
  const up = range.high-ib.high, down = ib.low-range.low;
  if (up>0 && down>0) return 'Neutral';
  if (up<=0 && down<=0) return 'Normal';
  if (Math.max(up,down) >= ib.high-ib.low) {
    if (separated) return 'Double distribution trend';
    if (framing === (up>0?'Up':'Down')) return 'Trend';
  }
  return 'Normal variation';
}

function framingOf(periods) {
  const last = periods.at(-1), prev = periods.at(-2), before = periods.at(-3);
  if (!before || last.index-before.index!==2) return null;
  const up = last.low>prev.low && prev.low>before.low;
  const down = last.high<prev.high && prev.high<before.high;
  return up && down ? 'Inside' : up ? 'Up' : down ? 'Down' : 'None';
}

function features(rows, step) {
  const runs = [], peaks = [], valleys = [];
  for (const row of rows) {
    const last = runs.at(-1);
    if (last && last.count===row.count && row.price-last.high < step*1.01) last.high=row.price;
    else runs.push({low:row.price,high:row.price,count:row.count});
  }
  for (let i=1;i<runs.length-1;i++) {
    const a=runs[i-1], b=runs[i], c=runs[i+1];
    if (b.low-a.high>step*1.01 || c.low-b.high>step*1.01) continue;
    if (b.count>Math.max(a.count,c.count)) peaks.push(b.low);
    if (b.count<Math.min(a.count,c.count)) valleys.push(b.low);
  }
  const tail = r=>r.count===1 && r.high-r.low>=step*.99 && runs.some(x=>x.count>1) ? r : null;
  return {buyingTail:tail(runs[0]),sellingTail:tail(runs.at(-1)),peaks,valleys};
}

function priceOnly(symbol) {
  const meta = symbolMeta(symbol);
  return meta?.kind==='INDEX' || meta?.volumeAvailable===false;
}

// Adapter for the chart's shared history cache. The requested volume data is
// independent of whether the histogram itself is visible.
export function profileSourceInputs(inputs, symbol) {
  const {hours,vaBasis,showDeveloping,splits}=inputs;
  const rthOnly=hours==='Regular' || ((!hours || hours==='Saved') && !!inputs.rthOnly);
  const volume=!priceOnly(symbol) && (inputs.showSessionVolumeProfile || vaBasis==='Volume');
  const fp=!!volume && (hours==='Custom' || !!splits?.length || (!!showDeveloping && vaBasis==='Volume'));
  return {...inputs,rthOnly,fp,showSessionVolumeProfile:!!volume && hours!=='Custom'};
}

function volumeReason(symbol, o) {
  if (priceOnly(symbol)) return 'Price only · volume unavailable';
  if (o.hours==='Custom') return 'Custom hours require minute footprints';
  return '';
}

function volumeRows(parts, o, bin, bins=new Map()) {
  if (priceOnly(o.symbol)) return [];
  for (const part of parts) {
    const source = o.sessionVolumeProfiles?.[part.start];
    const full = !part.sliced && part.end>=part.close && o.hours!=='Custom';
    const snapshots = full && source?.status==='ready' && source.rows?.length ? [source]
      : part.bars.map(b=>({tick:o.tick,rows:b.fp}));
    for (const s of snapshots) {
      if (!(s.tick>0) || !s.rows?.length) return [];
      for (const [pt,sell,buy] of s.rows) {
        if (!Number.isSafeInteger(pt) || !Number.isFinite(sell+buy) || sell<0 || buy<0) return [];
        if (!sell && !buy) continue;
        const price=bin(pt*s.tick);
        const row=bins.get(price) || {price,count:0,sell:0,buy:0};
        row.sell+=sell; row.buy+=buy; row.count+=sell+buy;
        bins.set(price,row);
      }
    }
  }
  return [...bins.values()].sort((a,b)=>a.price-b.price);
}

function calculate(parts, o, prior) {
  const first=parts[0], last=parts.at(-1), bars=parts.flatMap(d=>d.bars);
  const {high,low}=extent(bars), upper=!!o.nifty;
  const ticksFor = (lo,hi)=>Math.max(1, o.rowMode==='Fitted'
    ? Math.ceil((hi-lo)/o.tick/Math.max(1,(o.fitRows||40)-1)) : Math.round(o.rowTicks||30),
    Math.ceil((hi-lo)/o.tick/2048));
  const ticks=ticksFor(low,high), step=+(ticks*o.tick).toPrecision(12);
  const indexOf = (v,size)=>upper ? Math.ceil(v/size-1e-7) : Math.floor(v/size+1e-7);
  const priceAt = (i,size)=>+(i*size).toPrecision(12);
  const bin=v=>priceAt(indexOf(v,step),step);
  const cells=new Map(), periods=[], developing=[];
  const area = (rows, rowStep=step)=>o.nifty ? o.nifty.area(rows,o.va,rowStep) : profileValueArea(rows,o.va/100,o.vaMethod);
  const sorted = ()=>[...cells.values()].sort((a,b)=>a.price-b.price);
  const ms=o.bracket*minute;
  let base=0;
  for (const part of parts) {
    for (const b of part.bars) {
      const index=base+Math.floor((b.t-part.start)/ms);
      if (periods.at(-1)?.index!==index) periods.push({index,t:b.t,low:b.l,high:b.h,bars:[]});
      const period=periods.at(-1);
      period.bars.push(b); period.high=Math.max(period.high,b.h); period.low=Math.min(period.low,b.l);
    }
    base+=Math.ceil((part.end-part.start)/ms);
  }
  function addPeriod(period,size) {
    for (const b of period.bars) {
      const end=indexOf(b.h,size);
      for (let i=indexOf(b.l,size);i<=end;i++) {
        if (!cells.has(i)) cells.set(i,{price:priceAt(i,size),count:0,letters:[]});
        const row=cells.get(i);
        if (row.letters.at(-1)!==period.index) { row.letters.push(period.index); row.count++; }
      }
    }
  }
  // Refit only the prefix known at each bracket. A later extreme must never
  // move an earlier developing level. Never backfill from a session snapshot.
  let prefixLow=Infinity, prefixHigh=-Infinity, size=step;
  const byVolume=o.vaBasis==='Volume', bins=new Map();
  let footprints=o.showDeveloping && byVolume && !priceOnly(o.symbol);
  for (const [i,period] of periods.entries()) {
    prefixLow=Math.min(prefixLow,period.low);
    prefixHigh=Math.max(prefixHigh,period.high);
    const next=o.showDeveloping ? +(ticksFor(prefixLow,prefixHigh)*o.tick).toPrecision(12) : step;
    if (next!==size) {
      size=next;
      cells.clear(); bins.clear();
      for (let j=0;j<i;j++) addPeriod(periods[j],size);
    }
    addPeriod(period,size);
    if (!o.showDeveloping) continue;
    let levels;
    if (!byVolume) levels=area(sorted(),size);
    else if (footprints) {
      const prefix=bins.size ? period.bars : periods.slice(0,i+1).flatMap(b=>b.bars);
      const values=volumeRows([{bars:prefix,sliced:true}],o,v=>priceAt(indexOf(v,size),size),bins);
      footprints=values.length>0;
      if (footprints) levels=area(values,size);
    }
    if (levels) developing.push({t:period.bars.at(-1).t,...levels});
  }
  const rows=sorted(), volume=o.showSessionVolumeProfile===false && !byVolume ? [] : volumeRows(parts,o,bin);
  const va=area(o.vaBasis==='Volume'?volume:rows,step);
  const firstMulti=rows.findIndex(r=>r.count>1), lastMulti=rows.findLastIndex(r=>r.count>1);
  const singles=rows.filter((r,i)=>r.count===1 && i>firstMulti && i<lastMulti);
  const ibEnd=first.start+(o.ibMinutes||60)*minute;
  const ib=first.partial ? null : extent(first.bars.filter(b=>b.t<ibEnd));
  const opening=first.bars.filter(b=>b.t<Math.min(first.close,first.start+(o.rangeMinutes||5)*minute));
  const closing=last.bars.filter(b=>b.t>=last.close-(o.rangeMinutes||5)*minute && b.t<last.close);
  const framing=framingOf(periods);
  const p={start:first.start,end:last.end,mode:first.mode,rows,step,rowTicks:ticks,brackets:periods.length,
    ...va, total:rows.reduce((n,r)=>n+r.count,0), volume, developing, prior, high, low,
    ibHigh:ib ? upper?ib.high:bin(ib.high) : null, ibLow:ib ? upper?ib.low:bin(ib.low) : null,
    ib, opening:extent(opening), closing:extent(closing), framing, ...features(rows,step),
    firstObserved:bars[0].t,lastObserved:bars.at(-1).t,partial:parts.some(d=>d.partial),
    singlePrints:(upper?singles:rows.slice(1,-1).filter(r=>r.count===1)).map(r=>r.price),
    poorLow:rows[0].count>1,poorHigh:rows.at(-1).count>1,
    expanded:o.expanded?.includes(first.start), sessionCount:parts.length,
    splits:periods.slice(1).map(b=>b.t), naked:[]};
  if (!first.partial && parts.length===1 && !first.sliced && first.end>=first.close) {
    p.openType=openingType(opening,prior);
    if (p.lastObserved>=ibEnd && ib) {
      p.extension={up:high-ib.high,down:ib.low-low};
      p.dayType=marketDayType(ib,p,framing,singles.length>0);
    }
  }
  if (upper) {
    const final=periods.at(-1).index, source=o.sessionVolumeProfiles?.[first.start];
    const captured=parts.length===1 && !first.sliced && o.hours!=='Custom' && source?.status==='ready' ? source : null;
    for (const row of rows) row.texts=row.letters.map(i=>o.nifty.letter(i,
      i===0 && row.price===bin(bars[0].o),i===final && row.price===bin(bars.at(-1).c)));
    Object.assign(p,{renderMode:'nifty-mp',rowAnchor:'upper',periodCount:final+1,bracketMinutes:o.bracket,
      lastPeriodTime:last.start+Math.floor((p.lastObserved-last.start)/ms)*ms,
      closingSnapshot:p.lastObserved>=last.close,volumeProfile:captured ? captured : volume.length ?
        {tick:step,rows:volume.map(r=>[Math.round(r.price/step),r.sell,r.buy])}:null});
  }
  return p;
}

export function buildTPO(bars, options={}) {
  const o={tick:.25,bracket:30,sessions:5,va:70,symbol:'',...options};
  if (!Array.isArray(bars) || !Number.isFinite(o.tick) || !(o.tick>0) || !Number.isFinite(o.bracket) || !(o.bracket>0)) return [];
  const days=sessionsFor(bars,o);
  const selected=o.period==='Joined' ? days.slice(-Math.max(1,o.sessions)) : days;
  const groups=groupsFor(selected,o), out=[];
  let naked=[], prior=null;
  for (const {parts,partialPeriod} of groups) {
    const p=calculate(parts,o,prior);
    p.partialPeriod=partialPeriod;
    const observed=parts.flatMap(d=>d.bars);
    naked=naked.filter(v=>!observed.some(b=>b.l<=v && v<=b.h));
    p.naked=naked.slice(0,o.nakedLimit??3);
    if (p.partial) naked=[];
    else if (!partialPeriod && Number.isFinite(p.poc)) naked.unshift(p.poc);
    const last=parts.at(-1);
    const prev=parts.length===1 ? p : calculate([last],{...o,showDeveloping:false});
    prior=last.partial || last.sliced || last.end<last.close ? null :
      {high:prev.high,low:prev.low,poc:prev.poc,vah:prev.vah,val:prev.val};
    out.push(p);
  }
  return out.slice(-Math.max(1,o.sessions));
}

export const profileInputs = [
  inp.select('period','Profile period','Session',['Session','Week','Month','Joined']),
  inp.select('hours','Trading hours','Saved',['Saved','Regular','Full','Custom']),
  inp.num('startOffset','Custom start · minutes after session open',0,{min:0,max:1439,step:1}),
  inp.num('duration','Custom duration · minutes',60,{min:1,max:1440,step:1}),
  inp.select('rowMode','Row size','Fixed',['Fixed','Fitted']),
  inp.num('fitRows','Fitted rows',40,{min:2,max:500,step:1}),
  inp.select('vaBasis','Value area by','Letters',['Letters','Volume']),
  inp.num('rangeMinutes','Opening and closing minutes',5,{min:1,max:60,step:1}),
  inp.num('nakedLimit','Maximum untouched POCs',3,{min:1,max:20,step:1}),
  ...Object.entries({showTails:'Buying and selling tails',showNodes:'Peaks and valleys',showPrior:'Prior session levels',
    showDeveloping:'Developing POC and value area',showExtensions:'1× and 2× initial balance',
    showRanges:'Opening and closing ranges',showFraming:'One-time framing',showExtension:'Range extension',
    showTypes:'Day and open types · estimate',showStats:'Statistics',showNaked:'Untouched POCs'})
    .map(([key,label])=>inp.bool(key,label,false))
];

export function profileResult(profiles, inputs, symbol) {
  const r=emptyResult();
  r.profiles=profiles;
  r.profileOptions=inputs;
  for (const p of r.profiles) p.sideEstimate=symbolMeta(symbol)?.provider==='Dhan';
  r.profileComposite=false;
  const notes=['Observed 1m ranges · gaps not filled'];
  if (profiles.some(p=>p.partial)) notes.push('Missing session open');
  if (profiles.some(p=>p.partialPeriod)) notes.push('Partial calendar history');
  if (inputs.showSessionVolumeProfile || inputs.vaBasis==='Volume') {
    if (!profiles.length || profiles.some(p=>!p.volume.length))
      notes.push(volumeReason(symbol,inputs)||'Captured volume unavailable');
    if (profiles.some(p=>p.volume.length)) notes.push(symbolMeta(symbol)?.provider==='Dhan'
      ? 'Captured volume · trade side estimate' : 'Captured volume');
  }
  if (inputs.showDeveloping && inputs.vaBasis==='Volume' && profiles.some(p=>p.developing.length<p.brackets))
    notes.push('Developing volume requires minute footprints');
  r.volumeReason=volumeReason(symbol,inputs);
  if (profiles.some(p=>p.volume.length)) r.volumeReason='';
  else if (inputs.showSessionVolumeProfile || inputs.vaBasis==='Volume') r.volumeReason ||= 'Captured volume unavailable';
  r.status=r.sourceNote=notes.join(' · ');
  return r;
}

const tpoInputs = [...profileInputs, inp.num('ibMinutes','Initial balance minutes',60,{min:1,max:240,step:1}),
  inp.bool('showSessionVolumeProfile','Captured volume beside TPO',false),inp.num('rowTicks', 'Row size (ticks; 0 = 30)', 30, {min:0,max:10000,step:1}),
  inp.num('bracket', 'Time bracket (minutes)', 30, {min:5,max:240,step:5}), inp.num('va', 'Value area %', 70, {min:10,max:99,step:1}),
  inp.select('vaMethod','Value area expansion','Two rows',['Two rows','One row']),
  inp.select('display', 'Display', 'Blocks + letters', ['Blocks + letters','Letters only','Blocks','Split letters']),
  inp.select('layout','Layout','Session width',['Session width','Compact overlay']), inp.bool('showCandles','Show underlying chart / flow overlays',false),
  inp.num('widthPct', 'Compact overlay width %', 24, {min:8,max:45,step:1}),
  inp.num('sessions', 'Sessions shown', 5, {min:1,max:10,step:1}), inp.bool('rthOnly', 'Regular session only', false),
  inp.bool('showIB', 'Initial balance', true), inp.bool('showSingles', 'Single prints', false), inp.bool('showVA', 'POC / VAH / VAL', true), inp.bool('showPoor','Poor high / low (multiple TPOs)',false)];

function tpoDefinition(id, title, composite) {
  return { id, title, group:'Market Profile', position:'overlay', needs:['bars','sessionBars','sessionVolume'], profileSourceInputs, inputs:tpoInputs,
    description: 'Time at price across observed sessions, weeks or months. Defaults to 30 ticks per row and 30 minutes per letter. Custom hours count minutes from the exchange session open. Volume needs captured price rows. Right-click to merge, split or expand a profile.',
    compute({bars, sessionBars, tick=.25, inputs={}, symbol, sessionVolumeProfiles}) {
      const profiles=buildTPO(sessionBars || bars, {...inputs,tick,symbol,composite,sessionVolumeProfiles});
      return profileResult(profiles,inputs,symbol);
    } };
}
export const tpo = tpoDefinition('tpo', 'TPO (Market Profile)', false);
export const sessionTpo = tpoDefinition('sessiontpo', 'Session TPO', false);

export const initialBalance = {
  id:'initialbalance', title:'Initial Balance', group:'Market Profile', position:'overlay', needs:['bars','entryMinutes'],
  description:'High and low of the opening 60 minutes, from 1-minute history when chart bars do not line up with that window. Developing values use no future bars. Left blank when the opening is not recorded. NSE 09:15, CME session or regular-session anchor.',
  entryMinutes:sessionHistory({minutes:true}),
  inputs:[inp.num('minutes','Opening minutes',60,{min:5,max:240,step:5}),inp.bool('rthOnly','Regular session only',false),inp.bool('extensions','1× range extensions',true),inp.color('rangeColor','theme:line2','High and low'),inp.color('extensionColor','theme:line1','Extensions')],
  compute({bars,inputs,symbol,chartTf,entryMinutes:history}) {
    const r=emptyResult(), n=bars.length, high=nan(n), low=nan(n), upper=nan(n), lower=nan(n);
    const step=barStep(bars,chartTf), layout=barOpens(bars,step,symbol), sessions=anchoredPeriods(bars,'session',symbol,step,layout), ranges=new Map();
    let known=true;
    for (const period of sessions) {
      const range=rangeAt(period.t,symbol,inputs.rthOnly,ranges), stop=range.start+inputs.minutes*60000;
      const found=fillWindow({bars,layout,step,period,from:range.start,to:stop,minutes:history?.minutes?.get(range.sessionStart),high,low});
      known=found.range || bars[period.last].t+step<=range.start;
      for (let i=period.first;i<=period.last;i++) {
        if (layout.opens[i]>=range.end) high[i]=low[i]=NaN;
        upper[i]=high[i]+(high[i]-low[i]); lower[i]=low[i]-(high[i]-low[i]);
      }
    }
    const breaks=sessions.map(p=>p.first), plots=[['high',high],['low',low],...(inputs.extensions?[['upper',upper],['lower',lower]]:[])];
    plots.forEach(([k,values],i)=>r.plots.push(line(k,`IB ${k}`,values,(i<2?inputs.rangeColor:inputs.extensionColor)||(i<2?'theme:line2':'theme:line1'),1,{breaks})));
    if (!known) r.status=history?.loading?'Loading 1-minute history':'Opening minutes not available';
    return r;
  }
};

export const previousSession = {
  id:'previoussession',title:'Previous Session OHLC',group:'Market Profile',position:'overlay',needs:['bars','entryMinutes'],
  inputs:[inp.color('highColor','theme:line2','High'),inp.color('lowColor','theme:line1','Low'),inp.color('openColor','theme:muted','Open'),inp.color('closeColor','theme:line4','Close')],
  description:'Previous observed trading session high, low, open and close. Breaks at session boundaries; never substitutes the current session, and stays blank unless the whole previous session is known.',
  entryMinutes:sessionHistory({hours:true}),
  compute({bars,inputs={},symbol,chartTf,entryMinutes:history}){
    const r=emptyResult(), sessions=anchoredPeriods(bars,'session',symbol,barStep(bars,chartTf)), prior=priorPeriods(sessions,'session',symbol,history?.hours);
    const breaks=sessions.map(p=>p.first);
    ['h','l','o','c'].forEach((k,j)=>{
      const values=nan(bars.length);
      sessions.forEach((p,i)=>{if(prior[i])values.fill(prior[i][k],p.first,p.last+1);});
      r.plots.push(line(k,`Previous ${k.toUpperCase()}`,values,[inputs.highColor||'theme:line2',inputs.lowColor||'theme:line1',inputs.openColor||'theme:muted',inputs.closeColor||'theme:line4'][j],1,{breaks}));
    });
    if(sessions.length&&!prior.at(-1))r.status=history?.loading?'Loading previous session':'Previous session not fully loaded';
    return r;
  }
};
