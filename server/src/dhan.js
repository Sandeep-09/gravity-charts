import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { CONFIG, niftyInstrument, saveNiftyInstrument, NIFTY_SPOT_INSTRUMENT } from './config.js';
import { Book } from './book.js';
import { parseDepth, parseQuotes, QuoteTracker, selectNiftyContract, instrumentKey, segmentByte, subscribeChunks, quoteTime, indexQuoteTime } from './dhan-protocol.js';
import { DhanUniverse, MASTER_URL } from './dhan-universe.js';
import { refreshRegistry } from './registry.js';
import { DepthAllocator, HistoryQueue } from './dhan-allocation.js';
import { nseSession, istDate } from './nse-session.js';
import { credentials } from './dhan-credentials.js';

export class DhanInstrumentState {
  constructor(instrument) {
    this.instrument = instrument; this.symbol = instrument.id || instrument.symbol;
    this.tracker = new QuoteTracker({ ...instrument, classification: CONFIG.dhanClassification });
    this.books = new Map(); this.seq = 0; this.resetConnection();
    this.state = { provider: 'Dhan', orderFlow: 'estimated', classification: CONFIG.dhanClassification,
      quantityUnit: instrument.kind === 'EQ' ? 'shares' : 'lots', depthLevels: 5,
      recordedEvents: 0, receivedQuotes: 0, malformed: 0, historyBars: 0,
      dayDelta: 0, cvdCaptured: 0, capturedVolume: 0, gaps: [], errors: [] };
    if (instrument.kind === 'INDEX') Object.assign(this.state, {
      orderFlow: 'unavailable', classification: 'unavailable', quantityUnit: 'unavailable', depthLevels: 0,
      volumeAvailable: false, oiAvailable: false, depthAvailable: false, footprintAvailable: false,
      dayVolume: null, oi: null, dayDelta: null, cvdCaptured: null, capturedVolume: null,
      recordedPriceEvents: 0, timestampSource: 'exchange',
    });
  }
  resetConnection() { this.tracker.reset(); this.session = 'dhan:' + randomUUID(); this.seq = 0; }
  quote(q, now) {
    if (this.instrument.kind === 'INDEX') return this.price(q, now);
    const session = ts => nseSession(ts, undefined, this.instrument.kind === 'EQ' ? 'cash' : 'fo');
    const ns = session(now), previous = this.state.lastQuoteMs;
    if (this.state.date !== ns.date) {
      Object.assign(this.state, { date: ns.date, dayDelta: 0, cvdCaptured: 0, capturedVolume: 0, recordingStartedAt: null });
      this.resetConnection();
    }
    if (previous && now - previous > 60000 && ns.open && session(previous).open && istDate(previous) === ns.date) {
      this.state.gaps.push({ from: previous, to: now }); this.state.gaps = this.state.gaps.slice(-20);
      this.resetConnection();
    }
    Object.assign(this.state, { lastQuoteMs: now, lastPrice: q.price, lastTradeMs: quoteTime(q.rawTs), oi: q.oi,
      dayVolume: q.volume / this.instrument.lotSize });
    if (q.prevClose > 0 && !this.instrument.kind) this.state.prevClose = q.prevClose;
    if (this.instrument.kind && this.referenceDate !== istDate(this.state.lastTradeMs)) this.updatePreviousClose(this.state.lastTradeMs);
    this.state.receivedQuotes++;
    this.setBook(5, q.book, now);
    // Stock pre-open packets must not establish a regular-session volume baseline.
    // The first regular quote establishes it; the first captured opening-minute volume jump is
    // allocated at the supplied auction/open price. The tick classifier itself is unchanged.
    if (!ns.open) { this.tracker.reset(); return null; }
    const wasBaseline = this.tracker.volume == null;
    const auctionQuote = this.instrument.kind === 'EQ' && ns.minute === 555 && q.open > 0 && !wasBaseline && this.state.capturedVolume === 0 ? { ...q, price: q.open } : q;
    const row = this.tracker.push(auctionQuote, now);
    this.state.lastTradeMs = this.tracker.lastTs;
    if (wasBaseline && ns.open) this.state.recordingStartedAt ??= now;
    if (!row) return null;
    const seq = ++this.seq; row[5] = this.session + ':' + seq;
    this.state.recordedEvents++; this.state.capturedVolume += row[2];
    this.state.dayDelta += row[2] * row[3]; this.state.cvdCaptured = this.state.dayDelta;
    return [...row, this.session, seq];
  }
  price(q, now) {
    const clock = indexQuoteTime(q.rawTs, now, this.indexClockOffset), ns = nseSession(clock.ts);
    if (clock.ts < (this.state.lastPriceMs || 0)) return null;
    // Infer once from a fresh in-session sample. A late, closed-market snapshot
    // cannot establish a clock convention for the next live session.
    if (ns.open && Math.abs(now - clock.ts) < 60000) this.indexClockOffset = clock.offset;
    const previous = this.state.lastQuoteMs;
    if (previous && now - previous > 60000 && nseSession(now).open && nseSession(previous).open && istDate(previous) === ns.date) {
      this.state.gaps.push({ from: previous, to: now }); this.state.gaps = this.state.gaps.slice(-20);
    }
    const price = Math.round(q.price / this.instrument.tick) * this.instrument.tick;
    Object.assign(this.state, { date: ns.date, lastQuoteMs: now, lastPriceMs: clock.ts, lastTradeMs: null,
      lastPrice: price, timestampOffsetMs: clock.offset });
    this.state.receivedQuotes++;
    if (this.referenceDate !== ns.date) this.updatePreviousClose(clock.ts);
    if (!ns.open || !nseSession(now).open || now - clock.ts > 60000) return null;
    const minute = Math.floor(clock.ts / 60000) * 60000, second = Math.floor(clock.ts / 1000) * 1000;
    const update = (bar, t) => bar?.t === t
      ? { ...bar, h: Math.max(bar.h, price), l: Math.min(bar.l, price), c: price }
      : { t, o: price, h: price, l: price, c: price, v: null, bv: null, sv: null, n: 0,
        volumeAvailable: false, flowCoverage: 'unavailable' };
    this.minute = update(this.minute, minute); this.second = update(this.second, second);
    this.state.recordedPriceEvents++;
    return { t: clock.ts, price, timestampSource: 'exchange', timestampOffsetMs: clock.offset,
      bar: { ...this.minute }, second: { ...this.second } };
  }
  updatePreviousClose(ts) {
    this.referenceDate = istDate(ts);
    if (this.quotePreviousClose > 0 && (!this.quotePreviousDate || this.quotePreviousDate === this.referenceDate)) {
      this.quotePreviousDate = this.referenceDate; this.state.prevClose = this.quotePreviousClose; this.state.chgReference = 'quote_previous_close'; return;
    }
    const dates = [...(this.historyCloses?.keys() || [])].filter(date => date < this.referenceDate).sort();
    const value = this.historyCloses?.get(dates.at(-1));
    if (value > 0) { this.state.prevClose = value; this.state.chgReference = 'broker_previous_session_close'; }
  }
  setBook(levels, sides, now) {
    if (this.instrument.kind === 'INDEX') return;
    if (!sides) return;
    let entry = this.books.get(levels);
    if (!entry) this.books.set(levels, entry = { book: new Book(this.instrument.tick), seen: {} });
    for (const side of ['bids', 'asks']) if (sides[side]) {
      entry.book[side] = [];
      sides[side].forEach((row, n) => entry.book.setLevel(side === 'bids', n, { price: row.price, size: row.quantity / this.instrument.lotSize, order_count_reported: row.orders }));
      entry.seen[side] = now;
    }
    entry.book.known = !!entry.seen.bids && !!entry.seen.asks;
    entry.book.touch(now);
  }
  depth(packet, levels, now) { this.setBook(levels, { [packet.side === 'bid' ? 'bids' : 'asks']: packet.rows }, now); }
  bestBook(now = Date.now(), maxAge = 15000, deepOnly = false) {
    for (const levels of deepOnly ? [200,20] : [200,20,5]) {
      const e = this.books.get(levels);
      if (e?.book.known && now - Math.min(e.seen.bids,e.seen.asks) <= maxAge) return { ...e, levels };
    }
    return null;
  }
  snapshot(depth, orders, now = Date.now()) { const e = this.bestBook(now); return e ? { ...e.book.snapshot(Math.min(depth,e.levels),orders), depthLevels:e.levels } : null; }
  status(now = Date.now()) {
    const e = this.bestBook(now), s = this.state;
    const eventAt=this.instrument.kind==='INDEX'?s.lastPriceMs:s.lastQuoteMs;
    return { ...s, symbol: this.symbol, securityId: this.instrument.securityId, expiry: this.instrument.expiry,
      depthLevels: this.instrument.kind === 'INDEX' ? 0 : e?.levels || 5, lastEventAgeMs: eventAt ? now-eventAt : null,
      lastQuoteAgeMs: eventAt ? now-eventAt : null,
      lastDepthAgeMs: e && e.levels > 5 ? now-Math.min(e.seen.bids,e.seen.asks) : null, bookKnown: !!e, bookLevels:e?.book.levelCount()||0,
      flowCoverage: !s.capturedVolume ? 'unavailable' : Math.abs(s.capturedVolume-(s.dayVolume||0)) > .001 ? 'partial' : 'estimated' };
  }
  watch(now = Date.now()) {
    const s = this.status(now), i = this.instrument;
    return { id:this.symbol, underlying:i.underlying, name:i.name, kind:i.kind, ltp:s.lastPrice??null,
      chgReference:s.chgReference || 'quote_previous_close', chgPct:s.prevClose>0 && s.lastPrice>0 ? (s.lastPrice/s.prevClose-1)*100 : null,
      dayVolume:s.dayVolume??0, dayDelta:s.dayDelta, cvdCaptured:s.cvdCaptured, oi:i.kind==='FUT'?s.oi??null:null,
      depthLevels:s.depthLevels, lastQuoteAgeMs:s.lastQuoteAgeMs, flowCoverage:s.flowCoverage, recordingStartedAt:s.recordingStartedAt??null };
  }
}

export class DhanConnectionManager {
  constructor(callbacks) {
    Object.assign(this, callbacks);
    this.states = new Map(); this.sockets = new Map(); this.connections = {}; this.timers = new Set(); this.errors=[];
    this.allocator = new DepthAllocator({max:CONFIG.dhanDepth20Max});
    this.historyQueue = new HistoryQueue({rps:CONFIG.dhanHistoryRps});
    this.auth='unknown'; this.lastAuthErrorCode=null; this.stopped=false; this.open=[]; this.pins=callbacks.pins || [];
    this.allocator.update({pins:this.pins});
    this.directory={instruments:[],unmatched:[]}; this.generation=0; this.focusId=null;
  }
  error(message) { this.errors.push({at:Date.now(),message}); this.errors=this.errors.slice(-5); this.onError?.(message); }
  later(fn,ms) { const t=setTimeout(()=>{this.timers.delete(t);if(!this.stopped)fn();},ms);this.timers.add(t);return t; }
  get instrument() { return this.nifty; } // compatibility for existing ingest integration
  get(symbol) { return this.states.get(symbol); }
  addInstrument(i) {
    const id=i.id||i.symbol, old=this.states.get(id);
    if (old && old.instrument.securityId===i.securityId && old.instrument.lotSize===i.lotSize && old.instrument.tick===i.tick) return old;
    const state=new DhanInstrumentState(i); this.states.set(id,state); this.onState?.(state); return state;
  }
  async start() {
    this.starting=true;
    if(CONFIG.dhanSpotEnabled)this.addInstrument(NIFTY_SPOT_INSTRUMENT);
    const nifty=niftyInstrument();
    if(nifty && Date.parse(nifty.expiry+'T15:30:00+05:30')>=Date.now()) this.setNifty(nifty);
    this.universe=new DhanUniverse({file:CONFIG.dhanUniverseFile,limit:CONFIG.dhanUniverseLimit,
      fetchMaster:async()=>{
        const response=await fetch(MASTER_URL,{signal:AbortSignal.timeout(30000)});
        if(!response.ok)throw new Error('Dhan directory unavailable');
        const csv=await response.text(); this.niftyCsv=csv.split(/\r?\n/).filter((line,n)=>!n || line.includes('FUTIDX')&&line.includes('NIFTY-')).join('\n');
        this.setNifty(selectNiftyContract(this.niftyCsv)); return csv;
      },
      onUpdate:data=>{this.directory=data;refreshRegistry(true);if(CONFIG.dhanStocks)this.applyUniverse(data);},
      onError:message=>this.error(message)});
    await this.universe.start();
    this.starting=false; this.rebuild();
    this.interval=setInterval(()=>this.tick(),1000);
    this.resolveInterval=setInterval(()=>{
      if(this.niftyCsv){try{this.setNifty(selectNiftyContract(this.niftyCsv));}catch{this.error('Nifty rollover requires directory refresh');void this.universe.refresh();}}
    },30*60000);
  }
  setNifty(i) {
    const changed=this.nifty?.securityId!==i.securityId;
    if(this.nifty && changed) this.states.delete(this.nifty.symbol);
    this.nifty={...i,segment:'NSE_FNO'};saveNiftyInstrument(i);this.addInstrument(this.nifty);
    this.onInstrument?.(i);
    if(changed && !this.starting)this.rebuild();
  }
  applyUniverse(data) {
    const instruments=data.instruments.filter(i=>!CONFIG.dhanCashOnly || i.kind==='EQ');
    const wanted=new Set(instruments.map(i=>i.id));
    for(const [id,s] of this.states)if(['EQ','FUT'].includes(s.instrument.kind) && !wanted.has(id))this.states.delete(id);
    for(const i of instruments)this.addInstrument(i);
    this.onInstrument?.(this.nifty);
    if(!this.starting)this.rebuild();
  }
  rebuild() {
    this.map=new Map([...this.states.values()].map(s=>[instrumentKey(segmentByte(s.instrument.segment),s.instrument.securityId),s.instrument]));
    if(this.starting||this.stopped)return;
    this.generation++;
    const quote = this.sockets.get('quote');
    if (quote) this.replaceSubscriptions('quote', [...this.states.keys()]);
    this.syncSingleDepth('nifty200', this.nifty?.symbol);
    this.syncDepth20();
    this.ensureSockets();
    // Nifty is always first; the queue deduplicates pending requests.
    const ordered=[...this.states.values()].sort((a,b)=>Number(!!a.instrument.kind)-Number(!!b.instrument.kind));
    for(const s of ordered)this.queueHistory(s,true);
  }
  closeSocket(kind) {
    const c=this.sockets.get(kind);if(!c)return;
    this.sockets.delete(kind); clearInterval(c.watch); c.ws.terminate();this.connections[kind]='off';
    if(kind==='quote')for(const s of this.states.values())s.resetConnection();
    else for(const id of c.ids)this.states.get(id)?.books.delete(kind==='depth20'?20:200);
  }
  ensureSockets() {
    if(this.stopped||!this.budgetAvailable())return;
    this.openSocket('quote',[...this.states.keys()]);
    if(CONFIG.dhanMaxSockets>=2 && this.nifty)this.openSocket('nifty200',[this.nifty.symbol]);
    const pool=this.allocator.pool().filter(id=>this.states.has(id));
    if(CONFIG.dhanMaxSockets>=3 && pool.length)this.openSocket('depth20',pool);
    else this.closeSocket('depth20');
    const focus=this.allocator.focused();
    if(CONFIG.dhanMaxSockets>=4 && focus && this.states.has(focus))this.openSocket('focus200',[focus]);
    else this.closeSocket('focus200');
  }
  openSocket(kind, ids) {
    if((this.retryAt?.[kind]||0)>Date.now()||this.blockedSlots?.has(kind)||!ids.length||this.sockets.has(kind)||this.sockets.size>=CONFIG.dhanMaxSockets)return;
    if(this.auth==='expired' && Date.now()<(this.authRetryAt||0))return;
    let c;try{c=credentials();}catch{this.error('Dhan credentials unavailable');return;}
    const endpoint=kind==='quote'?'wss://api-feed.dhan.co':kind==='depth20'?'wss://depth-api-feed.dhan.co/twentydepth':'wss://full-depth-api.dhan.co/twohundreddepth';
    const url=new URL(endpoint);url.search=new URLSearchParams({...(kind==='quote'?{version:'2'}:{}),token:c.token,clientId:c.id,authType:'2'}).toString();
    let ws;try{ws=new WebSocket(url,{handshakeTimeout:15000});}catch{this.error('Dhan socket connection failed');return;}
    const entry={ws,ids:[...ids],instruments:ids.map(id=>this.states.get(id)?.instrument).filter(Boolean),lastMessage:Date.now(),attempt:this.attempts?.[kind]||0,openedAt:0};
    this.sockets.set(kind,entry);this.connections[kind]='connecting';
    entry.watch=setInterval(()=>{if(Date.now()-entry.lastMessage>45000)ws.terminate();},10000);
    ws.on('ping',()=>{entry.lastMessage=Date.now();});
    ws.on('open',()=>{
      if(this.sockets.get(kind)!==entry||this.stopped)return ws.terminate();
      entry.openedAt=Date.now();entry.lastMessage=Date.now();this.connections[kind]='open';this.budgetStrikes=0;
      if(kind==='quote')for(const s of this.states.values())s.resetConnection();
      this.sendSubscriptions(kind,entry.ids,kind==='quote'?21:23);
    });
    ws.on('message',(data,binary)=>{
      if(this.sockets.get(kind)!==entry||this.stopped)return;
      const now=Date.now();entry.lastMessage=now;
      if(!binary){this.error('Dhan returned a non-market response');ws.terminate();return;}
      try {
        if(kind==='quote')this.quotes(data,now);
        else this.depth(data,kind,now);
        if(kind==='quote')this.auth='valid';
      } catch(e) {
        if(e.code){this.lastDisconnectCode=e.code;if([807,808,809,810].includes(e.code))this.expired(e.code);
          if(e.code===805)this.budgetExceeded();}
        else this.error('Dhan market packet rejected');
        ws.terminate();
      }
    });
    // Errors can contain authenticated URLs: never log or forward the object.
    ws.on('error',()=>{if(this.sockets.get(kind)===entry)this.connections[kind]='error';});
    ws.on('unexpected-response',(_req,res)=>{if(this.sockets.get(kind)===entry && [401,403].includes(res.statusCode))this.expired(res.statusCode);res.resume();ws.terminate();});
    ws.on('close',()=>{
      clearInterval(entry.watch);if(this.sockets.get(kind)!==entry)return;
      this.sockets.delete(kind);this.connections[kind]='disconnected';
      if(kind==='quote')for(const s of this.states.values())s.resetConnection();
      else for(const id of entry.ids)this.states.get(id)?.books.delete(kind==='depth20'?20:200);
      this.attempts||={};this.attempts[kind]=entry.openedAt && Date.now()-entry.openedAt>30000?0:entry.attempt+1;
      this.retryAt||={};this.retryAt[kind]=Date.now()+(this.auth==='expired'?60000:Math.min(60000,2000*2**Math.min(this.attempts[kind],5)));
    });
  }
  sendSubscriptions(kind,ids,code) {
    this.sendInstruments(kind, ids.map(id=>this.states.get(id)?.instrument).filter(Boolean), code);
  }
  sendInstruments(kind,instruments,code) {
    const e=this.sockets.get(kind);if(e?.ws.readyState!==1)return;
    if(kind==='nifty200'||kind==='focus200') {
      for(const i of instruments)e.ws.send(JSON.stringify({RequestCode:code,ExchangeSegment:i.segment,SecurityId:String(i.securityId)}));
    } else {
      // Price-only indexes share the existing socket, but use ticker mode.
      const prices=kind==='quote'?instruments.filter(i=>i.kind==='INDEX'):[];
      const full=kind==='quote'?instruments.filter(i=>i.kind!=='INDEX'):instruments;
      for(const m of subscribeChunks(full,code,kind==='depth20'?50:100))e.ws.send(JSON.stringify(m));
      for(const m of subscribeChunks(prices,code===22?16:15))e.ws.send(JSON.stringify(m));
    }
  }
  replaceSubscriptions(kind,ids) {
    const e=this.sockets.get(kind);if(!e)return;
    const next=ids.map(id=>this.states.get(id)?.instrument).filter(Boolean),old=e.instruments||[];
    const key=i=>instrumentKey(segmentByte(i.segment),i.securityId),before=new Set(old.map(key)),after=new Set(next.map(key));
    this.sendInstruments(kind,old.filter(i=>!after.has(key(i))),kind==='quote'?22:24);
    this.sendInstruments(kind,next.filter(i=>!before.has(key(i))),kind==='quote'?21:23);
    if(kind!=='quote')for(const i of old)if(!after.has(key(i)))this.states.get(i.id||i.symbol)?.books.delete(kind==='depth20'?20:200);
    e.ids=ids; e.instruments=next;
  }
  syncSingleDepth(kind,id) {
    const e=this.sockets.get(kind);if(!e)return;
    if(!id){this.closeSocket(kind);return;}
    this.replaceSubscriptions(kind,[id]);
  }
  // Dhan 805 = too many connections on the account. Back off instead of latching off forever,
  // so the feed recovers once other clients release sockets or the token is renewed.
  budgetExceeded(now=Date.now()) {
    this.budgetStrikes=(this.budgetStrikes||0)+1;
    const waitMs=Math.min(60,5*2**(this.budgetStrikes-1))*60000;
    this.budgetBlocked=true;this.budgetRetryAt=now+waitMs;
    this.error(`Dhan socket budget exceeded (805); retrying in ${Math.round(waitMs/60000)} min`);
    for(const [k] of this.sockets)this.closeSocket(k);
  }
  budgetAvailable(now=Date.now()) {
    if(!this.budgetBlocked)return true;
    if(now<(this.budgetRetryAt||0))return false;
    this.budgetBlocked=false;return true;
  }
  expired(code) { this.auth='expired';this.lastAuthErrorCode=code;this.authRetryAt=Date.now()+60000;this.historyQueue.pause(60000);for(const [kind] of this.sockets)this.closeSocket(kind); }
  quotes(data,now) {
    for(const q of parseQuotes(data,this.map)) {
      const s=this.states.get(q.instrument.id||q.instrument.symbol);if(!s)continue;
      if(q.type==='previous'){s.quotePreviousClose=q.prevClose;s.quotePreviousDate=s.state.lastTradeMs?istDate(s.state.lastTradeMs):null;s.state.prevClose=q.prevClose;s.state.chgReference='quote_previous_close';continue;}
      const previousGap=s.state.gaps.at(-1)?.to; const row=s.quote(q,now);
      if(s.state.gaps.at(-1)?.to!==previousGap)this.onGap?.(s.symbol,s.state.gaps);
      if(row && s.instrument.kind==='INDEX') {
        this.onPrice?.(s.symbol,row);
      } else if(row)this.onTrades?.(s.symbol,[row]);
      this.postBook(s,now);
    }
  }
  depth(data,kind,now) {
    for(const p of parseDepth(data,this.map,kind==='depth20'?20:200)) {
      const id=p.instrument.id||p.instrument.symbol,e=this.sockets.get(kind);
      if(!e?.ids.includes(id))continue;
      const s=this.states.get(id);if(s){s.depth(p,kind==='depth20'?20:200,now);this.postBook(s,now);}
    }
  }
  postBook(s,now) {
    if(s.instrument.kind==='INDEX')return;
    if(s.instrument.kind && !this.open.includes(s.symbol))return;
    if(now-(s.lastBookPost||0)<CONFIG.bookPostMs)return;
    const book=s.snapshot(200,false,now);if(book){s.lastBookPost=now;this.onBook?.(s.symbol,book);}
  }
  setInterest({pins=this.pins,open=this.open,focus=null}={}) {
    const stock=id=>['EQ','FUT'].includes(this.states.get(id)?.instrument.kind);
    this.pins=pins.filter(stock);this.open=open.filter(stock);
    this.allocator.update({pins:this.pins,open:this.open,focus:stock(focus)?focus:null});
    this.syncDepth20();
    for (const id of new Set([...this.pins,...this.open])) { const s=this.states.get(id); if(s)this.queueHistory(s,false); }
  }
  syncDepth20() {
    this.replaceSubscriptions('depth20',this.allocator.pool().filter(id=>this.states.has(id)));
  }
  tick() {
    const now=Date.now();
    let mtime=null;try{mtime=fs.statSync(CONFIG.dhanCredentials).mtimeMs;}catch{}
    if(mtime!==this.tokenFileMtime){this.tokenFileMtime=mtime;this.budgetBlocked=false;this.budgetRetryAt=0;this.budgetStrikes=0;if(this.auth==='expired'){this.authRetryAt=0;this.retryAt={};this.historyQueue.notBefore=0;if(this.historyQueue.timer)this.historyQueue.cancel(this.historyQueue.timer);this.historyQueue.timer=null;this.historyQueue.pump();}}
    const focused=this.allocator.focused(now),e=this.sockets.get('focus200');
    if(e)this.syncSingleDepth('focus200',focused);
    // Backoff applies per slot, including the periodic ensure pass.
    const blocked=new Set(Object.entries(this.retryAt||{}).filter(([,t])=>t>now).map(([k])=>k));
    this.blockedSlots=blocked;this.ensureSockets();this.blockedSlots=null;
    for(const s of this.states.values()) {
      if(s.instrument.expiry && Date.parse(s.instrument.expiry+'T15:30:00+05:30')<now)continue;
      const deep=s.bestBook(now,3000,true);
      if(deep && nseSession(now).open){const col=deep.book.heatColumn(CONFIG.heatRangeTicks);if(col)this.onHeat?.(s.symbol,{t:Math.floor(now/1000)*1000-1000,...col});}
      this.postBook(s,now);
    }
    if(!this.lastRefresh||now-this.lastRefresh>=300000){
      this.lastRefresh=now;
      for(const s of this.states.values())if(!s.instrument.kind||s.instrument.kind==='INDEX'||this.pins.includes(s.symbol)||this.open.includes(s.symbol))this.queueHistory(s,false);
    }
    const ns=nseSession(now,undefined,'fo');
    if(ns.minute>=ns.closeMinute && ns.state!=='Market holiday' && new Date(now+19800000).getUTCDay()%6!==0 && this.closedRefresh!==ns.date){
      this.closedRefresh=ns.date;for(const s of this.states.values())this.queueHistory(s,false);
    }
  }
  queueHistory(s,initial) {
    this.historyQueue.add(s.symbol+':'+s.instrument.securityId,()=>this.history(s,initial),!s.instrument.kind?0:this.pins.includes(s.symbol)?1:this.open.includes(s.symbol)?2:10);
  }
  async history(s,initial) {
    const i=s.instrument,now=Date.now();
    if(this.stopped||this.states.get(s.symbol)!==s)return;
    try {
      const c=credentials(),response=await fetch('https://api.dhan.co/v2/charts/intraday',{
        method:'POST',headers:{'access-token':c.token,'client-id':c.id,'Content-Type':'application/json'},
        body:JSON.stringify({securityId:i.securityId,exchangeSegment:i.segment,instrument:i.kind==='INDEX'?'INDEX':i.kind==='EQ'?'EQUITY':i.kind==='FUT'?'FUTSTK':'FUTIDX',interval:'1',oi:i.kind!=='EQ'&&i.kind!=='INDEX',
          fromDate:istDate(now-(initial?(i.kind?CONFIG.dhanStockHistoryDays:7):1)*86400000)+' 09:15:00',toDate:istDate(now)+(i.kind==='EQ'||i.kind==='INDEX'?' 15:30:00':' 15:45:00')}),signal:AbortSignal.timeout(25000)});
      if([401,403].includes(response.status)){this.expired(response.status);throw new Error('auth');}
      if(response.status===429){this.historyQueue.pause(60000);throw new Error('rate');}
      if(!response.ok)throw new Error('history');
      const data=await response.json();if(!Array.isArray(data.timestamp))throw new Error('history');
      const rows=[];
      for(let n=0;n<data.timestamp.length;n++){
        const t=data.timestamp[n]*1000;if(t>=Math.floor(now/60000)*60000)continue;
        const row=[t,data.open[n],data.high[n],data.low[n],data.close[n],i.kind==='INDEX'?null:data.volume[n]/i.lotSize,i.kind==='INDEX'?null:data.open_interest?.[n]??null];
        if(!row.slice(0,i.kind==='INDEX'?5:6).every(Number.isFinite))throw new Error('history');rows.push(row);
      }
      if(this.stopped||this.states.get(s.symbol)!==s)return;
      if(i.kind) {
        s.historyCloses = new Map();
        for(const row of [...rows].sort((a,b)=>a[0]-b[0])) s.historyCloses.set(istDate(row[0]),row[4]);
        s.updatePreviousClose(s.state.lastTradeMs || now);
      }
      this.onCandles?.(s.symbol,rows);Object.assign(s.state,{historyBars:rows.length,historyUpdatedAt:now,historyError:null});
    }catch{s.state.historyError='Dhan historical candles unavailable';}
  }
  snapshot(depth,orders,symbol=this.nifty?.symbol) { return this.states.get(symbol)?.snapshot(depth,orders)||null; }
  status(symbol=this.nifty?.symbol) {
    const s=this.states.get(symbol);return s?{...s.status(),connections:{...this.connections,...(!s.instrument.kind ? {depth:this.connections.nifty200} : {})},errors:this.errors}:{};
  }
  watchlist() { const now=Date.now();return [...this.states.values()].filter(s=>['EQ','FUT'].includes(s.instrument.kind)).map(s=>s.watch(now)); }
  diagnostics() {
    const now=Date.now(),stocks=[...this.states.values()].map(s=>s.status(now));
    const stale=stocks.filter(s=>s.lastQuoteAgeMs==null||s.lastQuoteAgeMs>60000);
    return { auth:this.auth,lastAuthErrorCode:this.lastAuthErrorCode,lastDisconnectCode:this.lastDisconnectCode??null,budgetBlocked:!!this.budgetBlocked,
      sockets:['quote','nifty200','depth20','focus200'].map(kind=>({kind,state:this.connections[kind]||'off',instrumentCount:this.sockets.get(kind)?.ids.length||0})),
      budget:{used:this.sockets.size,max:CONFIG.dhanMaxSockets},universeSize:this.directory.instruments.length/2,
      unmatchedUnderlyings:this.directory.unmatched,excludedTestUnderlyings:this.directory.excludedTests || [],historyQueueDepth:this.historyQueue.depth,
      quotes:{fresh:stocks.length-stale.length,stale:stale.length,stalest:[...stocks].sort((a,b)=>(b.lastQuoteAgeMs??Infinity)-(a.lastQuoteAgeMs??Infinity)).slice(0,10).map(s=>({symbol:s.symbol,ageMs:s.lastQuoteAgeMs}))},
      gaps:stocks.filter(s=>s.gaps.length || s.lastQuoteAgeMs>60000 && nseSession(now).open).map(s=>({symbol:s.symbol,recorded:s.gaps,openFrom:s.lastQuoteAgeMs>60000&&nseSession(now).open?now-s.lastQuoteAgeMs:null})),
      tokenFileMtime:this.tokenFileMtime??null,market:{...nseSession(now),fo:nseSession(now,undefined,'fo')},pins:this.pins,errors:this.errors };
  }
  stop() {this.stopped=true;this.universe?.stop();this.historyQueue.stop();clearInterval(this.interval);clearInterval(this.resolveInterval);for(const t of this.timers)clearTimeout(t);for(const [kind] of this.sockets)this.closeSocket(kind);}
}
// Keep the integration name while exposing the connection manager and instrument state explicitly.
export { DhanConnectionManager as DhanFeed };
