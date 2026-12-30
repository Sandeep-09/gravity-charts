// In-app alerts: the saved list, the crossing engine and its feed wiring. Nothing here leaves the browser.
//
// Saved in localStorage as gravity.alerts, apart from gravity.state: several tabs share the alerts, and each tab writes
// its whole layout state. Every change re-reads storage first, so two tabs do not overwrite each other's alerts.
import { Emitter, store } from '../util.js';
import { isStockId } from './watchlist.js';

export const CONDITIONS = { cross: 'Crosses', above: 'Crosses above', below: 'Crosses below' };
export const TONES = { chime: 'Chime', ping: 'Ping', bell: 'Bell', pulse: 'Pulse' };
export const REPEAT_COOLDOWN_MS = 60000; // a repeating alert triggers at most once a minute
export const MAX_ALERTS = 100;
const MAX_LOG = 40;
const MAX_BIG_LOG = 15; // big trades are frequent: they must not push price triggers out of the log
const KEY = 'alerts';
const STATUS = ['on', 'paused', 'done'];

const finite = (v, d = null) => (Number.isFinite(v) ? v : d);
export function cleanLevel(value, decimals = 2) {
  const n = typeof value === 'string' && !value.trim() ? NaN : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  const level = +n.toFixed(decimals);
  return level > 0 ? level : null;
}
function cleanItem(a) {
  if (!a || typeof a.id !== 'string' || typeof a.root !== 'string' || !a.root) return null;
  const decimals = Number.isInteger(a.decimals) && a.decimals >= 0 && a.decimals <= 8 ? a.decimals : 2;
  const level = cleanLevel(a.level, decimals);
  if (level == null) return null;
  return { id: a.id, root: a.root, decimals, level, op: Object.hasOwn(CONDITIONS, a.op) ? a.op : 'cross', repeat: a.repeat === true,
    status: STATUS.includes(a.status) ? a.status : 'paused', createdAt: finite(a.createdAt, 0), lastAt: finite(a.lastAt), count: finite(a.count, 0) };
}
const cleanLog = e => (e && typeof e.key === 'string' && typeof e.root === 'string' && Number.isFinite(e.at) && Number.isFinite(e.price)
  ? { key: e.key, kind: e.kind === 'big' ? 'big' : 'price', root: e.root, at: e.at, price: e.price, dir: e.dir < 0 ? -1 : 1, decimals: finite(e.decimals, 2), level: finite(e.level), size: finite(e.size) } : null);

// legacyBig: the old gravity.state bigAlerts switch, used until the alerts have been saved once
export function normalizeAlerts(raw, legacyBig = false) {
  const d = raw && typeof raw === 'object' ? raw : {}, s = d.sound || {};
  return {
    version: 1,
    big: typeof d.big === 'boolean' ? d.big : !!legacyBig,
    notify: d.notify === true,
    sound: { muted: s.muted === true, volume: Math.min(1, Math.max(0, finite(s.volume, 0.6))), tone: Object.hasOwn(TONES, s.tone || '') ? s.tone : 'chime' },
    items: (Array.isArray(d.items) ? d.items : []).map(cleanItem).filter(Boolean).slice(0, MAX_ALERTS),
    log: (Array.isArray(d.log) ? d.log : []).map(cleanLog).filter(Boolean).slice(0, MAX_LOG),
  };
}

let seq = 0;
const newId = now => now.toString(36) + '-' + (seq++).toString(36) + Math.random().toString(36).slice(2, 6);

// emits 'change' after every edit here or in another tab, and 'unsaved' once when storage refuses a write
export class AlertBook extends Emitter {
  constructor({ storage = store, legacyBig = false, now = Date.now } = {}) {
    super();
    this.storage = storage; this.now = now; this.volatile = false;
    const raw = storage.get(KEY, null);
    this.data = normalizeAlerts(raw, legacyBig);
    if (!raw) this.volatile = storage.set(KEY, this.data) === false;
  }
  reload() {
    if (!this.volatile) this.data = normalizeAlerts(this.storage.get(KEY, null), this.data.big);
    this.emit('change');
  }
  update(fn) {
    if (!this.volatile) this.data = normalizeAlerts(this.storage.get(KEY, null) || this.data, this.data.big);
    const result = fn(this.data);
    if (this.storage.set(KEY, this.data) === false) { if (!this.volatile) { this.volatile = true; this.emit('unsaved'); } } else this.volatile = false;
    this.emit('change');
    return result;
  }
  get(id) { return this.data.items.find(a => a.id === id) || null; }
  get armed() { return this.data.items.filter(a => a.status === 'on'); }
  // null: invalid price or the list is full
  add({ root, level, decimals = 2, op = 'cross', repeat = false }) {
    const now = this.now();
    const item = cleanItem({ id: newId(now), root, level, decimals, op, repeat, status: 'on', createdAt: now });
    if (!item) return null;
    return this.update(d => { if (d.items.length >= MAX_ALERTS) return null; d.items.unshift(item); return item; });
  }
  // an edited alert is armed again
  edit(id, patch) {
    return this.update(d => {
      const i = d.items.findIndex(a => a.id === id); if (i < 0) return null;
      const next = cleanItem({ ...d.items[i], ...patch, id, status: 'on', lastAt: null });
      if (next) d.items[i] = next;
      return next;
    });
  }
  setActive(id, on) { this.update(d => { const a = d.items.find(x => x.id === id); if (a) { a.status = on ? 'on' : 'paused'; if (on) a.lastAt = null; } }); }
  remove(id) { this.update(d => { d.items = d.items.filter(a => a.id !== id); }); }
  setBig(on) { this.update(d => { d.big = !!on; }); }
  setNotify(on) { this.update(d => { d.notify = !!on; }); }
  setSound(patch) { this.update(d => { d.sound = normalizeAlerts({ sound: { ...d.sound, ...patch } }).sound; }); }
  clearLog() { this.update(d => { d.log = []; }); }
  // Saves a trigger. False when another tab has already saved it, or the alert was paused or deleted there.
  record(e) {
    return this.update(d => {
      if (d.log.some(x => x.key === e.key)) return false;
      if (e.kind === 'price') {
        const a = d.items.find(x => x.id === e.id);
        if (!a || a.status !== 'on' || (a.repeat && a.lastAt != null && e.at - a.lastAt < REPEAT_COOLDOWN_MS)) return false;
        a.lastAt = e.at; a.count++;
        if (!a.repeat) a.status = 'done';
      }
      d.log.unshift(cleanLog(e));
      let big = 0;
      d.log = d.log.filter(x => x.kind !== 'big' || ++big <= MAX_BIG_LOG).slice(0, MAX_LOG);
      return true;
    });
  }
}

// Decides when a price alert triggers. It only ever sees live ticks. After a reset the first batch sets where the price
// stands and triggers nothing, so loads and reconnects cannot look like a crossing.
export class AlertEngine {
  constructor({ items, onFire, now = Date.now }) {
    this.items = items; this.onFire = onFire; this.now = now;
    this.last = new Map(); // root -> { price, ts } of the last live tick
    this.marks = new Map(); // alert id -> { level, side, touching, spent, firedAt }
  }
  isLive(root) { return this.last.has(root); }
  reset(match = () => true) {
    for (const root of [...this.last.keys()]) if (match(root)) this.last.delete(root);
    this.marks.clear();
  }
  // after the list changed: an alert that was paused, finished or deleted starts afresh when it is armed again
  sync() {
    const armed = new Set(this.items().filter(a => a.status === 'on').map(a => a.id));
    for (const id of [...this.marks.keys()]) if (!armed.has(id)) this.marks.delete(id);
  }
  // rows: [[ts, price], ...] oldest first; ts may be null when the source has none
  ticks(root, rows) {
    const known = this.last.get(root);
    let ts = known ? known.ts : 0;
    const live = [];
    for (const [t, price] of rows) {
      if (!Number.isFinite(price) || price <= 0) continue;
      if (Number.isFinite(t)) { if (t < ts) continue; ts = t; }
      live.push([Number.isFinite(t) ? t : null, price]);
    }
    if (!live.length) return;
    this.last.set(root, { price: live[live.length - 1][1], ts });
    if (!known) return;
    for (const a of this.items()) if (a.status === 'on' && a.root === root) this.check(a, known.price, live);
  }
  check(a, before, live) {
    let m = this.marks.get(a.id);
    if (!m || m.level !== a.level) this.marks.set(a.id, m = { level: a.level, side: Math.sign(before - a.level), touching: before === a.level, spent: false, firedAt: null });
    for (const [t, price] of live) {
      if (m.spent) return;
      const dir = this.step(m, price);
      if (!dir || (a.op === 'above' && dir < 0) || (a.op === 'below' && dir > 0)) continue;
      const now = this.now();
      if (a.repeat && now - Math.max(m.firedAt ?? -Infinity, a.lastAt ?? -Infinity) < REPEAT_COOLDOWN_MS) continue;
      m.firedAt = now; if (!a.repeat) m.spent = true;
      this.onFire({ key: a.id + ':' + (t ?? now), kind: 'price', id: a.id, root: a.root, at: now, price, dir, decimals: a.decimals, level: a.level, op: a.op });
    }
  }
  // +1 crossed up, -1 crossed down, 0 neither. Reaching the level counts as the crossing; leaving it again does not.
  step(m, price) {
    if (price === m.level) {
      if (m.touching || !m.side) { m.touching = true; return 0; }
      m.touching = true; m.side = -m.side;
      return m.side;
    }
    const side = price > m.level ? 1 : -1, crossed = !m.touching && m.side && side !== m.side;
    m.side = side; m.touching = false;
    return crossed ? side : 0;
  }
}

// Feeds the engine from the hub's live frames only (never from REST history).
//  - futures and index: trades / price frames; armed alerts keep their symbol subscribed while no chart shows it.
//  - NSE stocks: trades while a chart shows the stock, otherwise the watchlist's once-a-second last price. A stock
//    subscription would take one of the server's limited depth slots, so alerts never open one.
export function connectAlertFeed({ hub, engine, book }) {
  const held = new Set();
  const sync = () => {
    engine.sync();
    const want = new Set(book.armed.map(a => a.root).filter(root => !isStockId(root) && hub.meta(root)));
    for (const root of [...held]) if (!want.has(root)) { held.delete(root); hub.unsubscribe(root); }
    for (const root of want) if (!held.has(root)) { held.add(root); hub.subscribe(root); }
  };
  const rootOf = symbol => hub.byContract(symbol)?.root;
  const offs = [
    hub.feed.on('trades', m => { const root = rootOf(m.symbol); if (root && m.data?.length) engine.ticks(root, m.data); }),
    hub.feed.on('price', m => { const root = rootOf(m.symbol); if (root) engine.ticks(root, [[m.t, m.price]]); }),
    hub.feed.on('watch', m => {
      if (m.full) engine.reset(root => isStockId(root) && !hub.feed.subs.has(root));
      for (const row of m.rows || []) if (isStockId(row.id) && !hub.feed.subs.has(row.id)) engine.ticks(row.id, [[null, row.ltp]]);
    }),
    hub.feed.on('state', state => { if (state !== 'open') engine.reset(); }),
    hub.feed.on('provider_reconnect', () => engine.reset()),
    hub.on('symbols', sync), book.on('change', sync),
  ];
  sync();
  return () => { for (const off of offs) off(); for (const root of held) hub.unsubscribe(root); held.clear(); };
}
