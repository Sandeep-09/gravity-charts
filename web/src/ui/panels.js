import { TapePanel } from './tape/index.js';
import { Ladder } from './dom/ladder.js';
import { ObjectsPanel } from './objects-panel.js';
import { WatchlistPanel } from './watchlist.js';
import { AlertsPanel } from './alerts.js';
import { HolidaysPanel } from './holidays.js';
// Right-side panels (spec §11): Orderbook (Book + DOM ladder from the L3 book), Tape (time & sales), Big Trades.
import { icon } from '../icons.js';
import { hub } from '../data/hub.js';
import { fmtPrice, fmtPriceComma, fmtPriceFixed, fmtVol, fmtHMS, store, escapeHTML } from '../util.js';
import { T, isLightTheme } from '../chart/theme.js';

// To add a dock panel:
//   1. an entry here
//   2. its class in CLASSES below: constructor(dock), el, root, setRoot(root), render(), schedule(), destroy()
//   3. a menu item in App.openPanelsMenu (main.js) calling togglePanel(id)
export const PANEL_DEFS = {
  objects: { title: 'Objects', ic: 'layers' },
  watchlist: { title: 'F&O Watchlist', ic: 'list' },
  book: { title: 'Orderbook', ic: 'book-open' },
  tape: { title: 'Tape', ic: 'scroll-text' },
  big: { title: 'Big Trades', ic: 'zap' },
  alerts: { title: 'Alerts', ic: 'bell' },
  holidays: { title: 'Trading holidays', ic: 'clock' },
};

// Resolve shared theme tokens at paint time, including already-open canvas panels.
const DARK_PANEL = {bg:'#121214', num:'#eeeef1', muted:'#888b95', hdr:'#888b95',ask:'#cecece',bid:'#d97757',askTick:'#724234',bidTick:'#bc684d',ask3:[206,206,206],bid3:[217,119,87],line:'rgba(255,255,255,.05)',mid:'#161618',sub:'#c2c0bd'};
const PANEL_KEYS={bg:'bg',num:'text',muted:'text2',hdr:'text2',ask:'down',bid:'up',askTick:'down',bidTick:'up',ask3:'fpSell',bid3:'fpBuy',line:'border',mid:'timeHover',sub:'text2'};
const C = new Proxy(DARK_PANEL,{get:(target,key)=>isLightTheme()?T[PANEL_KEYS[key]]:target[key]});
const F = (px, w = 400) => `${w} ${px}px "Inter", -apple-system, sans-serif`;
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`;

class CanvasBox {
  constructor(host, draw) {
    this.c = document.createElement('canvas'); host.append(this.c);
    this.ctx = this.c.getContext('2d'); this.draw = draw; this.W = 0; this.H = 0;
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host); this.host = host;
  }
  resize() {
    const r = this.host.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    this.W = Math.floor(r.width); this.H = Math.floor(r.height); this.dpr = d;
    this.c.width = Math.max(1, this.W * d); this.c.height = Math.max(1, this.H * d);
    this.c.style.width = this.W + 'px'; this.c.style.height = this.H + 'px';
    this.paint();
  }
  paint() { if (!this.W) return; const x = this.ctx; x.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); x.fillStyle = C.bg; x.fillRect(0, 0, this.W, this.H); x.textBaseline = 'middle'; this.draw(x, this.W, this.H); }
  destroy() { this.ro.disconnect(); this.c.remove(); }
}

class Panel {
  constructor(dock, id) {
    this.dock = dock; this.app = dock.app; this.id = id;
    this.el = document.createElement('section'); this.el.className = 'panel panel-' + id;
    this.el.setAttribute('aria-label', PANEL_DEFS[id].title);
    this.el.innerHTML = `<div class="panel-head"><span class="panel-title">${PANEL_DEFS[id].title}</span><span class="sp"></span>
      <button data-act="split" data-tip="Add a panel below" aria-label="Add a panel below">${icon('rows-3', 14, 1.6)}</button>
      <button data-act="close" data-tip="Close panel" aria-label="Close panel">${icon('x', 14, 1.8)}</button></div>`;
    this.el.querySelector('[data-act=close]').onclick = () => this.app.togglePanel(id, false);
    this.el.querySelector('[data-act=split]').onclick = e => this.app.openPanelsMenu(e.currentTarget);
    this.raf = 0; this.offs = [];
  }
  schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }
  symChip() { const r = this.root; return `<span class="sym-chip"><i>${escapeHTML(r)}</i>${escapeHTML(this.sym.meta.symbol || r)}</span>`; }
  setRoot(root) {
    for (const f of this.offs) f(); this.offs = [];
    this.root = root; this.sym = this.app.replay?.symFor?.(root) || hub.sym(root);
    this.bind(); this.schedule();
  }
  destroy() { for (const f of this.offs) f(); cancelAnimationFrame(this.raf); this.box && this.box.destroy(); this.el.remove(); }
}

// ------------------------------------------------------------------ Orderbook: Book + DOM tabs
class BookPanel extends Panel {
  constructor(dock) {
    super(dock, 'book');
    this.mode = store.get('bookMode', 'book');
    this.sub = document.createElement('div'); this.sub.className = 'panel-sub';
    this.el.append(this.sub);
    this.body = document.createElement('div'); this.body.className = 'panel-body'; this.el.append(this.body);
    this.renderSub();
    this.box = new CanvasBox(this.body, (x, W, H) => this.paint(x, W, H));
  }
  setMode(m) {
    if (m === this.mode) return;
    this.mode = m;
    store.set('bookMode', m);
    this.renderSub();
    this.render();
  }
  renderSub() {
    this.sub.innerHTML = ['book', 'dom'].map(m => `<button class="tabbtn${this.mode === m ? ' active' : ''}" data-m="${m}">${m === 'book' ? 'Book' : 'DOM'}</button>`).join('')
      + `<span class="sp"></span>${this.sym?.meta.provider === 'Dhan' ? '<span class="book-source"></span>' : ''}${this.sym ? this.symChip() : ''}`;
    this.sub.querySelectorAll('[data-m]').forEach(b => b.onclick = () => this.setMode(b.dataset.m));
    this.ladder?.destroy();
    const replay = !!this.app.replay?.symFor?.(this.root);
    if (replay) {
      const dom = this.sub.querySelector('[data-m=dom]');
      dom.disabled = true;
      dom.title = 'Only recorded book snapshots are available during replay';
      dom.classList.remove('active');
      this.sub.querySelector('[data-m=book]').classList.add('active');
    }
    this.ladder = this.sym && this.mode === 'dom' && !replay ? new Ladder(this) : null;
  }
  destroy() { this.ladder?.destroy(); super.destroy(); }
  bind() {
    this.renderSub();
    this.offs.push(this.sym.on('book', () => { if (!this.ladder || this.ladder.active) this.schedule(); }));
    this.offs.push(this.sym.on('price', () => { if (this.ladder) this.schedule(); }));
    this.offs.push(this.sym.on('trades', d => {
      this.lastDir = d.length > 1 ? Math.sign(d[d.length - 1][1] - d[0][1]) || this.lastDir : this.lastDir;
      this.ladder?.trades(d);
    }));
  }
  render() { const badge = this.sub.querySelector('.book-source'); if (badge) { const depth = this.sym.book?.depthLevels || hub.watchlist.get(this.root)?.depthLevels || (this.root === 'NIFTY' ? 200 : 5); badge.textContent = `MBP · Depth ${depth}${depth === 5 ? ' (quote)' : ''}`; } this.box && this.box.paint(); }
  paint(x, W, H) {
    if (this.ladder) return this.ladder.paint(x, W, H);
    const bk = this.sym && this.sym.book;
    if (!bk || !bk.bids || !bk.bids.length) {
      x.fillStyle = C.muted; x.font = F(12, 500); x.textAlign = 'center'; x.fillText(this.sym ? 'Waiting for the book…' : '', W / 2, 40); return;
    }
    const meta = this.sym.meta;
    this.paintBook(x, W, H, bk, meta.tick, meta.decimals);
  }
  header(x, W, cols) {
    x.font = F(9, 600); x.fillStyle = C.hdr;
    for (const [label, px, align] of cols) { x.textAlign = align; x.fillText(spaced(label), px, 13); }
    x.fillStyle = C.line; x.fillRect(0, 26, W, 1);
  }
  paintBook(x, W, H, bk, tick, dec) {
    const rh = 22, head = 27, mid = 56;
    const amtR = Math.min(W - 72, 340 * W / 417), totR = W - 5;
    this.header(x, W, [['Price', 15, 'left'], ['Amount', amtR, 'right'], ['Total', totR, 'right']]);
    const n = Math.max(1, Math.floor((H - head - mid) / 2 / rh));
    const asks = bk.asks.slice(0, n), bids = bk.bids.slice(0, n);
    let maxS = 1; for (const l of asks) maxS = Math.max(maxS, l[1]); for (const l of bids) maxS = Math.max(maxS, l[1]);
    const cumA = cum(asks), cumB = cum(bids);
    const maxC = Math.max(cumA[cumA.length - 1] || 1, cumB[cumB.length - 1] || 1);
    const amtMax = amtR - 70, totMax = W * 0.5;
    const top = head + (H - head - mid - 2 * n * rh) / 2;
    const row = (y, l, c, side) => {
      const k = l[1] / maxS;
      const col = side > 0 ? C.bid3 : C.ask3;
      const tw = c / maxC * totMax;
      x.fillStyle = rgba(col, 0.25 * 0.5); x.fillRect(W - tw, y, tw, rh);
      const aw = Math.max(1, k * amtMax);
      x.fillStyle = rgba(col, 0.35 + 0.4 * k); x.fillRect(amtR + 4 - aw, y + 1, aw, rh - 2);
      x.fillStyle = side > 0 ? C.bidTick : C.askTick; x.globalAlpha = 0.5 + 0.5 * k; x.fillRect(0, y + 1, 3, rh - 2); x.globalAlpha = 1;
      x.font = F(13); x.textAlign = 'left'; x.fillStyle = side > 0 ? C.bid : C.ask;
      x.fillText(fmtPrice(l[0] * tick, dec), 15, y + rh / 2 + 0.5);
      x.textAlign = 'right'; x.fillStyle = C.num;
      x.fillText(String(l[1]), amtR, y + rh / 2 + 0.5);
      x.fillText(fmtVol(c), totR, y + rh / 2 + 0.5);
      return W - tw;
    };
    // depth silhouette outline
    const outline = (pts, col) => { x.strokeStyle = rgba(col, 0.45); x.lineWidth = 1; x.beginPath(); pts.forEach(([xx, y0, y1], j) => { if (!j) x.moveTo(xx + 0.5, y0); else x.lineTo(xx + 0.5, y0); x.lineTo(xx + 0.5, y1); }); x.stroke(); };
    const pa = [], pb = [];
    for (let i = 0; i < asks.length; i++) { const y = top + (n - 1 - i) * rh; pa.push([row(y, asks[i], cumA[i], -1), y + rh, y]); }
    const my = top + n * rh;
    for (let i = 0; i < bids.length; i++) { const y = my + mid + i * rh; pb.push([row(y, bids[i], cumB[i], 1), y, y + rh]); }
    outline(pa, C.ask3); outline(pb, C.bid3);
    // mid block
    x.fillStyle = C.mid; x.fillRect(0, my, W, mid);
    const last = this.sym.lastPrice;
    const dir = this.lastDir || 1;
    x.textAlign = 'center'; x.font = F(24, 700); x.fillStyle = dir >= 0 ? C.bid : C.ask;
    const lt = last != null ? fmtPriceComma(last, dec) : '—';
    const lw = x.measureText(lt).width;
    x.fillText(lt, W / 2 - 8, my + 22);
    x.font = F(13, 700); x.fillText(dir >= 0 ? '▲' : '▼', W / 2 + lw / 2 + 4, my + 23);
    const bb = bk.bids[0][0], ba = bk.asks.length ? bk.asks[0][0] : bb + 1;
    const spread = (ba - bb) * tick, midP = (bb + ba) / 2 * tick;
    x.font = F(12, 500); x.fillStyle = C.sub;
    x.fillText(`Spread ${fmtPrice(spread, dec)} · ${(spread / midP * 100).toFixed(3)}%`, W / 2, my + 44);
  }
}
const cum = ls => { const o = []; let s = 0; for (const l of ls) { s += l[1]; o.push(s); } return o; };
const spaced = s => s.toUpperCase();

// ------------------------------------------------------------------ Big Trades
class BigPanel extends Panel {
  constructor(dock) {
    super(dock, 'big');
    this.sub = document.createElement('div'); this.sub.className = 'panel-sub';
    this.el.append(this.sub);
    const cols = document.createElement('div'); cols.className = 'panel-cols'; cols.style.gridTemplateColumns = '1fr 54px 40px 60px';
    cols.innerHTML = '<span>Price</span><span style="text-align:right">Size</span><span style="text-align:right">Fills</span><span style="text-align:right">Time</span>';
    this.el.append(cols);
    this.body = document.createElement('div'); this.body.className = 'panel-body';
    this.rows = document.createElement('div'); this.rows.className = 'big-rows';
    this.body.append(this.rows); this.el.append(this.body);
    this.rows.addEventListener('click', e => { const r = e.target.closest('[data-t]'); if (r) this.app.focusTime(+r.dataset.t, +r.dataset.p); });
  }
  bind() {
    this.sub.innerHTML = `${this.symChip()}<span class="sp"></span><span class="meta" data-tip="MotiveWave AggregateFilter rules: same aggressor id, then same side/price within 100 ms">min <input type="number" min="1" step="1" value="${this.app.chartBigMin(this.root)}" aria-label="Minimum big trade size"></span>`;
    const inp = this.sub.querySelector('input');
    inp.onchange = () => { const v = Math.max(1, +inp.value || 1); this.app.setBigMin(this.root, v); };
    this.offs.push(this.sym.on('bigtrade', () => this.schedule()));
    this.offs.push(this.sym.on('bigreset', () => { inp.value = this.app.chartBigMin(this.root); this.schedule(); }));
    if (this.sym.bigLoadedFrom === Infinity) this.sym.loadBig(Date.now() - 12 * 3600000);
  }
  render() {
    const big = this.sym.big, tz = this.app.tz, dec = this.sym.meta.decimals;
    const out = [],minimum=this.app.chartBigMin(this.root);
    const input=this.sub.querySelector('input');if(input)input.value=minimum;
    let mx = 1; for (let i = Math.max(0, big.length - 300); i < big.length; i++) mx = Math.max(mx, big[i][2]);
    for (let i = big.length - 1; i >= 0 && out.length < 300; i--) {
      const [ts, price, size, side, fills] = big[i];
      if(size<minimum)continue;
      const a = 0.06 + 0.22 * Math.min(1, size / mx);
      const bg = side > 0 ? rgba(C.bid3,a) : rgba(C.ask3,a*.8);
      out.push(`<div class="trow ${side > 0 ? 'buy' : 'sell'} big" data-t="${ts}" data-p="${price}" style="grid-template-columns:1fr 54px 40px 60px;background:${bg}" title="Show on the chart"><span class="p">${fmtPriceFixed(+price, dec)}</span><span class="r sz">${Math.round(size)}</span><span class="r">${fills || 1}</span><span class="r">${fmtHMS(ts, tz)}</span></div>`);
    }
    this.rows.innerHTML = out.length ? out.join('') : `<div class="empty">${this.sym.bigLoadedFrom === Infinity ? 'Loading…' : `No trades of ${minimum}+ contracts yet.`}</div>`;
  }
}

const CLASSES = { objects: ObjectsPanel, watchlist: WatchlistPanel, book: BookPanel, tape: TapePanel, big: BigPanel, alerts: AlertsPanel, holidays: HolidaysPanel };

export class Dock {
  constructor(app, el) {
    this.app = app; this.el = el; this.panels = new Map();
    this.width = store.get('dockWidth', 420);
    const h = document.createElement('div'); h.className = 'dock-resize'; h.setAttribute('aria-hidden', 'true'); el.append(h);
    h.addEventListener('pointerdown', e => {
      h.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = this.width;
      const mv = ev => { this.width = Math.max(300, Math.min(window.innerWidth * 0.5, w0 - (ev.clientX - x0))); el.style.width = this.width + 'px'; };
      const up = () => { h.removeEventListener('pointermove', mv); h.removeEventListener('pointerup', up); store.set('dockWidth', this.width); };
      h.addEventListener('pointermove', mv); h.addEventListener('pointerup', up);
    });
    el.style.width = this.width + 'px';
  }
  get(id) { return this.panels.get(id); }
  sync(ids, root) {
    ids = ids.filter(id => CLASSES[id]); // a layout saved by a newer build may name a panel this one lacks
    for (const [id, p] of this.panels) if (!ids.includes(id)) { p.destroy(); this.panels.delete(id); }
    for (const id of ids) {
      let p = this.panels.get(id);
      if (!p) { p = new CLASSES[id](this); this.panels.set(id, p); }
      this.el.append(p.el);
      if (p.root !== root) p.setRoot(root);
    }
    this.el.classList.toggle('hidden', ids.length === 0);
  }
}
