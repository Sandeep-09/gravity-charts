import { periodId } from '../indicators/lib/session.js';
import { sessionStart, symbolMeta } from '../util.js';
import { sessionProfileRange } from './session-profile.js';
import { projectResponse } from './volume-display.js';
import { attachLiveSources } from '../indicators/parity-live.js';

function selectedRanges(bars,symbol,inputs,allowClosing=false) {
  const ranges=new Map(),days=new Map();
  const extension=allowClosing&&inputs.includeClosingSnapshot&&/^NIFTY(?:[FGHJKMNQUVXZ]\d{1,2})?$/.test(symbol)?(inputs.bracket||15)*60000:0;
  for(const b of bars){const day=periodId(b.t,'session',symbol);if(!days.has(day))days.set(day,sessionProfileRange(b.t,symbolMeta(symbol)||{root:symbol},inputs.rthOnly));const range=days.get(day);if(b.t>=range.start&&b.t<range.end+extension)ranges.set(range.start,{...range,extension});}
  return [...ranges.values()].slice(-Math.max(1,Math.min(10,inputs.sessions||5)));
}

// Chart-owned, bounded snapshots. No subscriptions or Dhan WebSockets are added.
export class IndicatorSources {
  constructor(changed, { request = (...args) => fetch(...args), now = Date.now } = {}) {
    this.changed = changed; this.request = request; this.now = now; this.entries = new Map(); this.closed = false;
    // W3: order-book / macro studies share this request cache and redraw callback.
    this._detachLive = attachLiveSources(this);
  }
  get(key, url, ttl, timeout = 15000) {
    let e = this.entries.get(key);
    if (!e) this.entries.set(key, e = { at: -Infinity, status: 'loading', value: null });
    if (!e.pending && this.now() - e.at >= ttl && !this.closed) {
      e.at = this.now(); e.controller = new AbortController();
      const deadline = setTimeout(() => e.controller.abort(),timeout); deadline.unref?.();
      e.pending = Promise.resolve().then(() => this.request(url, {cache:'no-store',signal:e.controller.signal}))
        .then(async response => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json(); })
        .then(value => { e.value = value; e.status = value.status || 'ready'; })
        .catch(() => { e.status = 'unavailable'; })
        .finally(() => { clearTimeout(deadline); e.pending = null; if (!this.closed) this.changed(); });
    }
    // Entries in flight are never evicted; ordinary charts keep at most 12.
    for (const [oldKey, old] of this.entries) if (this.entries.size > 24 && oldKey !== key && !old.pending) this.entries.delete(oldKey);
    return e;
  }
  sessionBars(bars, symbol, inputs = {}) {
    const selected=selectedRanges(bars,symbol,inputs,true);
    const entries = selected.map(r => {
      const end=r.end+r.extension,q = new URLSearchParams({symbol,tf:60,from:r.start,to:Math.min(this.now(),end)-1,limit:1500});
      return this.get(`bars:${symbol}:${r.start}:${r.mode}${r.extension?':closing:'+r.extension:''}`, '/api/bars?'+q, this.now()>end ? 300000 : 10000);
    });
    const values = entries.flatMap(e=>e.status==='ready'?e.value?.bars||[]:[]).sort((a,b)=>a.t-b.t);
    return {bars:values,status:entries.some(e=>e.status==='unavailable')?'Some session history unavailable':entries.some(e=>e.status==='loading')?'Loading 1m session history':'Observed 1m ranges · gaps not filled'};
  }
  sessionVolumeProfiles(bars,symbol,inputs={}) {
    if(inputs.showSessionVolumeProfile===false)return {profiles:{},status:'off'};
    const profiles={},entries=[];
    for(const range of selectedRanges(bars,symbol,inputs)){
      const fraction=(inputs.va||70)/100,q=new URLSearchParams({symbol,from:range.start,to:Math.min(this.now(),range.end)-1,va:fraction});
      const entry=this.get(`profile:${symbol}:${range.start}:${fraction}`,'/api/profile?'+q,this.now()>range.end?300000:10000);entries.push(entry);
      const value=entry.status==='ready'&&entry.value?projectResponse('profile',entry.value):null;
      profiles[range.start]=value?{...value,status:'ready'}:{status:entry.status,rows:[]};
    }
    return {profiles,status:entries.some(e=>e.status==='unavailable')?'Captured VP unavailable':entries.some(e=>e.status==='loading')?'Loading captured VP':'Captured estimated flow only'};
  }
  pivotHistory(symbol, lastBarTime, chartTf, inputs) {
    const anchor = inputs.pivotTimeframe === 'Auto'
      ? (chartTf <= 900 ? 'Daily' : chartTf < 86400 ? 'Weekly' : 'Monthly') : inputs.pivotTimeframe;
    const daysPerPeriod = { Daily: 1, Weekly: 7, Monthly: 31, Quarterly: 92, Yearly: 366 };
    const limit = Math.min(5000, ((inputs.pivotsBack || 15) + 2) * daysPerPeriod[anchor]);
    const day = sessionStart(lastBarTime, symbol);
    // Fetch through the last visible chart bar. The current period only contributes its open.
    const end = Math.min(this.now(), lastBarTime + chartTf * 1000 - 1);
    const q = new URLSearchParams({symbol, tf: 86400, to: end, limit});
    return this.get(`pivot:${symbol}:${day}:${limit}`, '/api/bars?' + q, 300000, 20000);
  }
  // Closed higher-timeframe candles for zone indicators: one /api/bars request per timeframe.
  htfBars(symbol, frames = []) {
    const bars = {}, entries = [];
    for (const tf of frames) {
      const q = new URLSearchParams({ symbol, tf, limit: 5000 });
      const e = this.get(`htf:${symbol}:${tf}`, '/api/bars?' + q, Math.min(60000, tf * 250), 20000);
      entries.push(e);
      if (e.status === 'ready' && Array.isArray(e.value?.bars)) bars[tf] = e.value.bars;
    }
    return { bars, status: entries.some(e => e.status === 'unavailable') ? 'Some higher-timeframe history unavailable' : entries.some(e => e.status === 'loading') ? 'Loading higher-timeframe bars' : 'ready' };
  }
  options(symbol) {
    return this.get(`options:${symbol}`, '/api/options?'+new URLSearchParams({symbol}),60000,45000);
  }
  close() { this.closed = true; this._detachLive?.(); for (const e of this.entries.values()) e.controller?.abort(); this.entries.clear(); }
}
