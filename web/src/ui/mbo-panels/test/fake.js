// Synthetic fixtures only. No connection to the app or a real feed.
export class FakeSource {
  watches = new Set();
  capabilities(symbol) {
    const tools = {};
    for (const key of ['queue','liquidity','large','strong','icebergs','sweeps','flow','orders','alerts','depth','stopruns']) {
      let mode = 'exact', reason = 'Displayed orders';
      if (symbol === 'NIFTY_SPOT') { mode = 'unavailable'; reason = 'Price only'; }
      else if (symbol === 'NIFTY') {
        mode = ['queue','strong','depth','orders','stopruns'].includes(key) ? 'unavailable' : 'estimate';
        reason = 'Only sizes per price are available';
      } else if (key === 'stopruns') { mode = 'unavailable'; reason = 'Detection disabled'; }
      tools[key] = { mode, reason };
    }
    return {symbol, tools};
  }
  async get(path, params, signal) {
    signal.throwIfAborted();
    const {symbol, place, min = 0, max = Infinity} = params;
    const now = Date.now(), t = Math.floor(now/1000)*1000;
    const tick = symbol === 'NQ' ? .25 : .1;
    const base = {symbol, tick, t, ready:true, mode:this.capabilities(symbol).tools[path.split('/').at(-1)]?.mode};
    function level(pt) {
      const rows = Array.from({length:8+pt%10}, (_,i) =>
        [String(pt*100+i), 1+(7*i+pt)%17, i ? (30-i)*1500 : null, 48000]);
      return { pt, rows, size:rows.reduce((s,r) => s+r[1],0), orders:rows.length, complete:true };
    }
    const b = Array.from({length:5}, (_,i) => level(84000-i));
    const a = Array.from({length:5}, (_,i) => level(84001+i));
    const book = l => [l.pt,l.size,l.orders,l.rows.map(r => r.slice(0,2))];
    const events = Array.from({length:12}, (_,i) => {
      const state = ['resting','pulled','traded','unknown'][i%4];
      return { k:'large', id:String(i), t:t-i*3000, t2:t, side:i%3 ? 1 : -1, pt:84000+i,
        size:50+i*8, left:state === 'resting' ? 50+i*8 : 0, state, active:state === 'resting' };
    });
    function point(time) {
      const x = time/1000;
      const bid = 280 + 95*Math.sin(x/10) + 22*Math.sin(x);
      const ask = 300 + 75*Math.cos(x/8) + 21*Math.sin(x/2);
      const scale = Math.max(0, Math.min(max,18)-min+1)/19;
      return scale ? [time,bid*scale,ask*scale,(bid-ask)/(bid+ask)] : [time,null,null,null];
    }
    switch (path) {
      case '/api/book': return {ts:now, bids:b.map(book), asks:a.map(book)};
      case '/api/mbo/queue': {
        let result = null;
        if (place) {
          const [side,pt,time] = place.split(',').map(Number);
          const l = (side === 1 ? b : a).find(l => l.pt === pt);
          result = !l || time < t-60000 || time > now ? {ok:false, reason:'Choose a shown price within the last minute.'}
            : {ok:true, ahead:l.size, ordersAhead:l.orders, aheadAtStart:l.size, complete:true};
        }
        return {...base, b, a, place:result};
      }
      case '/api/mbo/liquidity/history':
        return {...base, points:Array.from({length:120}, (_,i) => {
          const at = t-(120-i)*1000;
          return i >= 62 && i < 68 ? [at,null,null,null] : point(at);
        })};
      case '/api/mbo/liquidity': {
        const [,bid,ask,imb] = point(t);
        return {...base, ticks:symbol === 'NIFTY' ? 100 : 20, bid, ask, imb};
      }
      case '/api/mbo/events': return {...base, events};
      case '/api/mbo/large': return {...base, orders:events.filter(e => e.active)};
      case '/api/mbo/strong': return {...base, levels:events.slice(0,4).map((e,i) =>
        ({...e,k:'strong',active:true,oldest:63000+i*8000,orders:22+i,size:120+i,left:100+i}))};
      default: throw Error('Unexpected demo request');
    }
  }
  watch(symbol, options, onFrame) {
    const entry = {symbol, options, onFrame};
    this.watches.add(entry);
    const timer = options.liquidity && setInterval(async () => {
      const data = await this.get('/api/mbo/liquidity', {symbol,...options.liquidity}, new AbortController().signal);
      onFrame({view:'liquidity', data});
    }, 1000);
    return () => { clearInterval(timer); this.watches.delete(entry); };
  }
}
