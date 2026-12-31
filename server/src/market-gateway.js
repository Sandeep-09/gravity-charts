// One chart origin, two independent recorders. This connects only to the local
// Dhan service, never to the broker, and never blocks the Probe ingest path.
import { WebSocket } from 'ws';

export const cashId = id => typeof id === 'string' ? id.toUpperCase().replace(/^FUT:/, 'EQ:') : id;
export const dhanSymbol = id => /^(NIFTY_SPOT|NIFTY|NIFTY[FGHJKMNQUVXZ]\d{1,2}|EQ:[^\s:]+)$/.test(cashId(id) || '');
const cashRows = rows => (Array.isArray(rows) ? rows : []).filter(r => r.id?.startsWith('EQ:') && r.kind !== 'FUT');
const visible = row => row && row.kind !== 'FUT' && ![row.id,row.root,row.symbol].some(id => String(id || '').startsWith('FUT:'));
const fromDhan = row => visible(row) && dhanSymbol(row.root || row.symbol || row.id);
const age = (row, elapsed) => Object.fromEntries(Object.entries(row).map(([k,v]) => [k, k.endsWith('AgeMs') && Number.isFinite(v) ? v + elapsed : v]));

export class MarketGateway {
  constructor({ upstream = '', fetcher = fetch, Socket = WebSocket, now = Date.now } = {}) {
    this.fetcher = fetcher; this.Socket = Socket; this.now = now; this.relays = new Set();
    this.rows = []; this.status = null; this.receivedAt = 0; this.online = false;
    if (upstream) {
      const u = new URL(upstream);
      if (u.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(u.hostname) || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw new Error('Dhan upstream must be a loopback HTTP origin');
      this.upstream = u.origin;
    }
  }
  get enabled() { return !!this.upstream; }
  async json(path, signal) {
    const r = await this.fetcher(this.upstream + path, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000), headers: { accept: 'application/json' } });
    return { code: r.status, body: await r.json(), headers: { 'Cache-Control': r.headers.get('cache-control') || 'no-store', ...(r.headers.get('etag') ? { ETag: r.headers.get('etag') } : {}) } };
  }
  async refresh() {
    if (!this.enabled || this.refreshing) return;
    this.refreshing = true;
    try {
      const [s, st] = await Promise.all([this.json('/api/symbols', AbortSignal.timeout(3500)), this.json('/api/status', AbortSignal.timeout(3500))]);
      if (s.code !== 200 || st.code !== 200 || !Array.isArray(s.body)) throw new Error('Dhan unavailable');
      this.rows = s.body.filter(fromDhan); this.status = st.body; this.receivedAt = this.now(); this.online = true;
    } catch { this.online = false; } finally { this.refreshing = false; }
  }
  async start() { if (!this.enabled) return; await this.refresh(); this.timer = setInterval(() => this.refresh(), 2500); this.timer.unref(); }
  symbols(local) {
    if (!this.enabled) return local;
    const rows = this.rows.filter(fromDhan).map(r => ({ ...r, live: this.online && r.live }));
    return [...local.filter(r => !dhanSymbol(r.root) && visible(r)), ...rows];
  }
  mergedStatus(local) {
    if (!this.enabled) return local;
    const elapsed = Math.max(0, this.now() - this.receivedAt);
    const online = this.online && elapsed < 10000;
    const remote = (Array.isArray(this.status?.symbols) ? this.status.symbols : []).filter(fromDhan).map(r => age(r, elapsed));
    let dhan = this.status?.dhan ? { ...this.status.dhan } : { sockets: [{ kind: 'quote', state: 'connecting' }] };
    if (!online) dhan = { ...dhan, sockets: (dhan.sockets || []).map(s => ({ ...s, state: 'reconnecting' })) };
    return { ...local, symbols: [...local.symbols.filter(r => !dhanSymbol(r.root)), ...remote], dhan,
      providers: { probe: { state: 'local' }, dhan: { state: online ? 'connected' : 'reconnecting', lastStatusAgeMs: this.receivedAt ? elapsed : null } } };
  }
  async api(url, localSymbols, signal) {
    if (!this.enabled) return null;
    const endpoint = url.pathname;
    const routes = new Set(['/api/init','/api/bars','/api/trades','/api/bigtrades','/api/profile','/api/lvn','/api/heatmap','/api/book','/api/options']);
    if (endpoint !== '/api/watchlist' && !((routes.has(endpoint) || endpoint.startsWith('/api/mbo/')) && dhanSymbol(url.searchParams.get('symbol')))) return null;
    const q = new URLSearchParams(url.searchParams);
    if (q.has('symbol')) q.set('symbol', cashId(q.get('symbol')));
    let result;
    try { result = await this.json(endpoint + (q.size ? '?' + q : ''), signal); }
    catch { return { code: 503, body: { error: 'Dhan market service is reconnecting' } }; }
    if (endpoint === '/api/watchlist' && result.code === 200) result.body = cashRows(result.body);
    if (endpoint === '/api/init' && result.code === 200) { result.body.symbols = this.symbols(localSymbols); delete result.headers.ETag; }
    return result;
  }
  attach(send, localSymbols, localStatus) {
    if (!this.enabled) return null;
    const relay = new DhanRelay(this, send, localSymbols, localStatus);
    this.relays.add(relay); return relay;
  }
  close() { clearInterval(this.timer); for (const relay of this.relays) relay.close(); }
}

class DhanRelay {
  constructor(gateway, send, localSymbols, localStatus) {
    Object.assign(this, { gateway, send, localSymbols, localStatus }); this.subs = new Map(); this.focus = null; this.watch = false; this.pins = null; this.backoff = 250; this.connect();
  }
  connect() {
    if (this.closed) return;
    const ws = this.ws = new this.gateway.Socket(this.gateway.upstream.replace('http:', 'ws:') + '/ws', { maxPayload: 32 << 20, handshakeTimeout: 5000 });
    ws.on('error', () => {});
    ws.on('open', () => {
      this.backoff = 250;
      for (const m of this.subs.values()) this.write(m);
      if (this.watch) this.write({ op: 'subscribe', channels: ['watch'] });
      if (this.pins) this.write({ op: 'pin', symbols: this.pins });
      this.write({ op: 'focus', symbol: this.focus });
      if (this.everOpen) this.send({ ch: 'provider_reconnect', provider: 'Dhan' });
      this.everOpen = true;
    });
    ws.on('message', data => {
      let m; try { m = JSON.parse(data); } catch { return; }
      if (!m || typeof m !== 'object' || Array.isArray(m)) return;
      if (m.ch === 'hello') { if (Array.isArray(m.symbols)) this.gateway.rows = m.symbols.filter(fromDhan); return this.send({ ...m, symbols: this.gateway.symbols(this.localSymbols()) }); }
      if (m.ch === 'status') { this.gateway.status = m; this.gateway.receivedAt = this.gateway.now(); this.gateway.online = true; return this.send({ ch: 'status', ...this.gateway.mergedStatus(this.localStatus()) }); }
      if (m.ch === 'ping') return this.write({ op: 'ping' });
      if (m.ch === 'watch') { const frame = { ...m, rows: cashRows(m.rows), removed: (Array.isArray(m.removed) ? m.removed : []).filter(id => id.startsWith('EQ:')) }; if (Array.isArray(m.pins)) frame.pins = [...new Set(m.pins.map(cashId).filter(id => /^EQ:[^\s:]+$/.test(id || '')))]; return this.send(frame); }
      if (m.ch === 'error') return this.send({ ...m, provider: 'Dhan' });
      if (['trades','price','book','heat','mbo','subscribed','unsubscribed'].includes(m.ch) && dhanSymbol(m.symbol) && !String(m.symbol).startsWith('FUT:')) this.send(m);
    });
    ws.on('close', () => { if (!this.closed) { this.timer = setTimeout(() => this.connect(), this.backoff); this.backoff = Math.min(10000, this.backoff * 2); this.timer.unref(); } });
  }
  write(m) { if (this.ws?.readyState === 1) { if (this.ws.bufferedAmount > (1 << 20)) return this.ws.terminate(); this.ws.send(JSON.stringify(m)); } }
  handle(m) {
    if (!m || typeof m !== 'object') return false;
    if (m.op === 'subscribe' && Array.isArray(m.channels) && m.channels.includes('watch')) { this.watch = true; this.write({ op:'subscribe',channels:['watch'] }); if (!m.symbol) return true; }
    if (m.op === 'pin') {
      if (!Array.isArray(m.symbols) || m.symbols.length > 1000 || m.symbols.some(s => !/^EQ:[^\s:]+$/.test(cashId(s) || ''))) throw new Error('invalid cash stock pins');
      this.pins = [...new Set(m.symbols.map(cashId))]; this.write({ op:'pin', symbols:this.pins }); return true;
    }
    if (m.op === 'focus') { this.focus = dhanSymbol(m.symbol) ? cashId(m.symbol) : null; this.write({ op:'focus',symbol:this.focus }); return !!this.focus; }
    if (m.op === 'unsubscribe' && !m.symbol) { this.subs.clear(); this.watch = false; this.write(m); return false; }
    if (!dhanSymbol(m.symbol) || !['subscribe','unsubscribe'].includes(m.op)) return false;
    const symbol = cashId(m.symbol);
    if (m.op === 'subscribe') {
      if (!this.subs.has(symbol) && this.subs.size >= 1000) throw new Error('too many market subscriptions');
      const safe = { op:'subscribe', symbol, channels:Array.isArray(m.channels) ? m.channels.filter(c => ['trades','book','heat','mbo'].includes(c)) : ['trades','book','heat'],depth:Math.max(1,Math.min(1000,Number(m.depth)||200)) };
      if (m.mbo && typeof m.mbo === 'object' && safe.channels.includes('mbo') && JSON.stringify(m.mbo).length <= 2000) safe.mbo = m.mbo; // checked by the upstream server
      this.subs.set(symbol,safe); this.write(safe);
    } else { this.subs.delete(symbol); this.write({ op:'unsubscribe',symbol }); }
    return true;
  }
  close() { this.closed = true; clearTimeout(this.timer); this.ws?.terminate(); this.gateway.relays.delete(this); }
}
