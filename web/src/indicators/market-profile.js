// Gravity's time-at-price model. A row is counted once per observed time bracket,
// regardless of volume. Unobserved minutes and prices between gaps add nothing.
import { sessionProfileRange } from '../data/session-profile.js';
import { inp, emptyResult, line } from './lib/common.js';
import { anchoredPeriods, barOpens, barStep, fillWindow, priorPeriods, sessionHistory } from './lib/coverage.js';
import { nan } from './lib/math.js';
import { periodId } from './lib/session.js';
import { symbolMeta } from '../util.js';
function rangeAt(t, symbol, rthOnly, cache) {
  const key = periodId(t, 'session', symbol);
  if (!cache.has(key)) cache.set(key, sessionProfileRange(t, symbolMeta(symbol) || {root:/^GC(?:[FGHJKMNQUVXZ]\d{1,2})?$/.test(symbol)?'GC':symbol}, rthOnly));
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

export function buildTPO(bars, { tick = .25, rowTicks = 30, bracket = 30, va = 70, vaMethod = 'Two rows', symbol = '', rthOnly = false, composite = false, sessions = 5 } = {}) {
  const valid = bars.filter(b => Number.isFinite(b.t) && Number.isFinite(b.l) && Number.isFinite(b.h) && b.h >= b.l);
  if (!valid.length || !(tick > 0)) return [];
  const groups = new Map(), ranges = new Map();
  for (const b of valid) {
    const range = rangeAt(b.t, symbol, rthOnly, ranges);
    if (b.t < range.start || b.t >= range.end) continue;
    const key = composite ? 'composite' : range.start;
    let g = groups.get(key);
    if (!g) groups.set(key, g = { start: range.start, end: range.end, bars: [], mode: range.mode });
    g.end = Math.max(g.end, range.end); g.bars.push({ b, start: range.start, duration: range.end - range.start });
  }
  return [...groups.values()].slice(-Math.max(1, sessions)).map(g => {
    let low = Infinity, high = -Infinity;
    for (const { b } of g.bars) { low = Math.min(low, b.l); high = Math.max(high, b.h); }
    // TPO has a stable tick grid. The footprint's price-percentage row rule does
    // not apply to time profiles. Zero in early saved layouts resolves to 30.
    const auto = 30;
    const ticks = Math.max(1, Math.round(rowTicks || auto), Math.ceil((high - low) / tick / 2048));
    const step = tick * ticks, cells = new Map(), brackets = new Map(), bases = new Map();
    let nextBase = 0;
    let ibHigh = -Infinity, ibLow = Infinity;
    for (const { b, start, duration } of g.bars) {
      const k = `${start}:${Math.floor((b.t - start) / (bracket * 60000))}`;
      if (!bases.has(start)) { bases.set(start, nextBase); nextBase += Math.ceil(duration / (bracket * 60000)); }
      if (!brackets.has(k)) brackets.set(k, bases.get(start) + Math.floor((b.t - start) / (bracket * 60000)));
      const index = brackets.get(k);
      // Do not bridge one minute's range to another minute across a missing interval.
      const a = Math.floor((b.l + step * 1e-7) / step), z = Math.floor((b.h + step * 1e-7) / step);
      for (let row = a; row <= z; row++) { if (!cells.has(row)) cells.set(row, new Set()); cells.get(row).add(index); }
      if ((!composite || start === g.start) && b.t < start + 3600000) { ibHigh = Math.max(ibHigh, Math.floor((b.h+step*1e-7)/step)*step); ibLow = Math.min(ibLow, Math.floor((b.l+step*1e-7)/step)*step); }
    }
    const rows = [...cells].sort((a,b) => a[0] - b[0]).map(([row, letters]) => ({ price: +(row * step).toPrecision(12), count: letters.size, letters: [...letters] }));
    // An opening hour with its first minutes missing is not an initial balance.
    if (g.bars[0].b.t > g.start) { ibHigh = -Infinity; ibLow = Infinity; }
    return { start: g.start, end: g.end, mode: g.mode, rows, step, rowTicks: ticks, brackets: brackets.size,
      ...profileValueArea(rows, va / 100, vaMethod), ibHigh: isFinite(ibHigh) ? ibHigh : null, ibLow: isFinite(ibLow) ? ibLow : null,
      firstObserved: g.bars[0].b.t, lastObserved: g.bars.at(-1).b.t, partial: g.bars[0].b.t > g.start,
      singlePrints: rows.filter((r,i) => r.count === 1 && i > 0 && i < rows.length - 1).map(r => r.price),
      poorLow: (rows[0]?.count || 0) > 1, poorHigh: (rows.at(-1)?.count || 0) > 1 };
  });
}

const tpoInputs = [inp.num('rowTicks', 'Row size (ticks; 0 = 30)', 30, {min:0,max:10000,step:1}),
  inp.num('bracket', 'Time bracket (minutes)', 30, {min:5,max:240,step:5}), inp.num('va', 'Value area %', 70, {min:10,max:99,step:1}),
  inp.select('vaMethod','Value area expansion','Two rows',['Two rows','One row']),
  inp.select('display', 'Display', 'Blocks + letters', ['Blocks + letters','Letters only','Blocks','Split letters']),
  inp.select('layout','Layout','Session width',['Session width','Compact overlay']), inp.bool('showCandles','Show underlying chart / flow overlays',false),
  inp.num('widthPct', 'Compact overlay width %', 24, {min:8,max:45,step:1}),
  inp.num('sessions', 'Sessions shown', 5, {min:1,max:10,step:1}), inp.bool('rthOnly', 'Regular session only', false),
  inp.bool('showIB', 'Initial balance (first 60 minutes)', true), inp.bool('showSingles', 'Single prints', false), inp.bool('showVA', 'POC / VAH / VAL', true), inp.bool('showPoor','Poor high / low (multiple TPOs)',false)];

function tpoDefinition(id, title, composite) {
  return { id, title, group:'Market Profile', position:'overlay', needs:['bars','sessionBars'], inputs:tpoInputs,
    description: 'Daily time-at-price profiles on a stable 30-tick grid, with 30-minute blocks and two-row value-area expansion by default. Each row counts once per observed bracket; missing minutes stay missing. Includes POC, value area, initial balance and optional single prints. The profile-only surface hides underlying candles and flow overlays while preserving their settings; enable Show underlying chart to combine them. Pane indicators stay visible. This is a time profile, not execution volume.',
    compute({bars, sessionBars, tick, inputs, symbol}) {
      const r = emptyResult();
      r.profiles = buildTPO(sessionBars || bars, {...inputs, tick, symbol, composite});
      r.profileOptions = inputs; r.profileComposite = composite;
      r.status = 'Observed 1m ranges · gaps not filled';
      return r;
    } };
}
export const tpo = tpoDefinition('tpo', 'TPO (Market Profile)', false);
export const sessionTpo = tpoDefinition('sessiontpo', 'Session TPO', false);

export const initialBalance = {
  id:'initialbalance', title:'Initial Balance', group:'Market Profile', position:'overlay', needs:['bars','entryMinutes'],
  description:'High and low of the opening 60 minutes, from 1-minute history when chart bars do not line up with that window. Developing values use no future bars. Left blank when the opening is not recorded. NSE 09:15, CME session or regular-session anchor.',
  entryMinutes:sessionHistory({minutes:true}),
  inputs:[inp.num('minutes','Opening minutes',60,{min:5,max:240,step:5}),inp.bool('rthOnly','Regular session only',false),inp.bool('extensions','1× range extensions',true)],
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
    plots.forEach(([k,values],i)=>r.plots.push(line(k,`IB ${k}`,values,i<2?'#d6a45c':'#7aa2f7',1,{breaks})));
    if (!known) r.status=history?.loading?'Loading 1-minute history':'Opening minutes not available';
    return r;
  }
};

export const previousSession = {
  id:'previoussession',title:'Previous Session OHLC',group:'Market Profile',position:'overlay',needs:['bars','entryMinutes'],inputs:[],
  description:'Previous observed trading session high, low, open and close. Breaks at session boundaries; never substitutes the current session, and stays blank unless the whole previous session is known.',
  entryMinutes:sessionHistory({hours:true}),
  compute({bars,symbol,chartTf,entryMinutes:history}){
    const r=emptyResult(), sessions=anchoredPeriods(bars,'session',symbol,barStep(bars,chartTf)), prior=priorPeriods(sessions,'session',symbol,history?.hours);
    const breaks=sessions.map(p=>p.first);
    ['h','l','o','c'].forEach((k,j)=>{
      const values=nan(bars.length);
      sessions.forEach((p,i)=>{if(prior[i])values.fill(prior[i][k],p.first,p.last+1);});
      r.plots.push(line(k,`Previous ${k.toUpperCase()}`,values,['#d6a45c','#7aa2f7','#979aa5','#bb9af7'][j],1,{breaks}));
    });
    if(sessions.length&&!prior.at(-1))r.status=history?.loading?'Loading previous session':'Previous session not fully loaded';
    return r;
  }
};
