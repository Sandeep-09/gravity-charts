// In-app alerts: saved list, multi-type crossing & closed-bar engine, and feed wiring. Nothing here leaves the browser.
//
// Saved in localStorage as gravity.alerts, apart from gravity.state: several tabs share the alerts, and each tab writes
// its whole layout state. Every change re-reads storage first, so two tabs do not overwrite each other's alerts.
import { Emitter, store, tfLabel } from '../util.js';
import { isStockId } from './watchlist.js';
import {
  DRAWING_LINE_OPS, DRAWING_ZONE_OPS, cleanDrawingRef, drawingOpsFor, drawingSummary,
  evaluateDrawingAt, isZoneDrawing, stepZone,
} from './alerts/drawing-eval.js';
import {
  cleanOperand, evaluateIndicatorAt, indicatorAlertSummary, indicatorPlotsFor,
  listAlertableIndicators, PRIMARY_PERIOD_INPUT,
} from './alerts/indicator-eval.js';
import { computeSuggestedLevels, computeValueAreaFromRows, profileFromBarFootprints } from './alerts/levels.js';
import { parsePlainAlert, formatDraftSummary } from './alerts/parser.js';
import { normalizeLevel3 } from './alerts/level3.js';

export {
  DRAWING_LINE_OPS, DRAWING_ZONE_OPS, cleanDrawingRef, drawingOpsFor, drawingSummary,
  evaluateDrawingAt, isZoneDrawing, stepZone,
  cleanOperand, evaluateIndicatorAt, indicatorAlertSummary, indicatorPlotsFor,
  listAlertableIndicators, PRIMARY_PERIOD_INPUT,
  computeSuggestedLevels, computeValueAreaFromRows, profileFromBarFootprints,
  parsePlainAlert, formatDraftSummary,
};
export { isAlertableDrawing } from './alerts/drawing-eval.js';

export const CONDITIONS = { cross: 'Crosses', above: 'Crosses above', below: 'Crosses below' };
export const PCT_CONDITIONS = { above: 'Moves up', below: 'Moves down', cross: 'Moves either way' };
export const ALERT_KINDS = { price: 'Price', indicator: 'Indicator', drawing: 'Drawing', pct: '% Move' };
export const CHECK_MODES = { touch: 'On touch', close: 'On bar close' };
export const ALERT_TFS = [60, 180, 300, 900, 1800, 3600, 14400, 86400];
export const TONES = {
  chime: 'Chime',
  ping: 'Ping',
  bell: 'Bell',
  pulse: 'Pulse',
  sonar: 'Sonar',
  chord: 'Chord',
  beacon: 'Beacon',
  soft: 'Soft',
};
export const EXPIRY_PRESETS = [
  { id: 'never', label: 'Open-ended', ms: 0 },
  { id: '1h', label: '1 hour', ms: 3600000 },
  { id: '4h', label: '4 hours', ms: 4 * 3600000 },
  { id: '1d', label: '24 hours', ms: 86400000 },
  { id: '7d', label: '7 days', ms: 7 * 86400000 },
  { id: 'custom', label: 'Custom date & time', ms: null },
];

export const REPEAT_COOLDOWN_MS = 60000; // a repeating touch alert triggers at most once a minute
export const MAX_ALERTS = 100;
const MAX_LOG = 200;
const MAX_BIG_LOG = 15; // big trades are frequent: they must not push alert triggers out of the log
const KEY = 'alerts';
const STATUS = ['on', 'paused', 'done', 'expired'];
const KINDS = ['price', 'indicator', 'drawing', 'pct'];
const LOG_KINDS = ['price', 'indicator', 'drawing', 'pct', 'big', 'level3'];
const FEED_LOG_MAX = { big: MAX_BIG_LOG, level3: 40 };
const IND_TOUCH_THROTTLE_MS = 250;

const finite = (v, d = null) => (Number.isFinite(v) ? v : d);
const posInt = (v, min, max, d = null) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : d;
};

export function cleanLevel(value, decimals = 2) {
  const n = typeof value === 'string' && !value.trim() ? NaN : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  const level = +n.toFixed(decimals);
  return level > 0 ? level : null;
}

function cleanTf(tf, required = false) {
  const n = Number(tf);
  if (Number.isFinite(n) && n > 0 && n <= 86400 * 7) return Math.round(n);
  return required ? 300 : null;
}

function cleanTone(tone) {
  if (tone === 'silent') return 'silent';
  return typeof tone === 'string' && Object.hasOwn(TONES, tone) ? tone : null;
}

function cleanItem(a) {
  if (!a || typeof a !== 'object' || typeof a.id !== 'string' || typeof a.root !== 'string' || !a.root) return null;
  const kind = KINDS.includes(a.kind) ? a.kind : 'price';
  const decimals = Number.isInteger(a.decimals) && a.decimals >= 0 && a.decimals <= 8 ? a.decimals : 2;
  const check = a.check === 'close' ? 'close' : 'touch';
  const status = STATUS.includes(a.status) ? a.status : 'paused';
  const expiresAt = Number.isFinite(a.expiresAt) && a.expiresAt > 0 ? a.expiresAt : null;
  const base = {
    id: a.id,
    kind,
    root: a.root,
    decimals,
    check,
    repeat: a.repeat === true,
    status,
    showLine: a.showLine !== false,
    expiresAt,
    tone: cleanTone(a.tone),
    note: typeof a.note === 'string' ? a.note.trim().slice(0, 160) : '',
    sourceLabel: typeof a.sourceLabel === 'string' ? a.sourceLabel.trim().slice(0, 40) : '',
    createdAt: finite(a.createdAt, 0),
    lastAt: finite(a.lastAt),
    lastClosedT: finite(a.lastClosedT),
    count: Math.max(0, Math.floor(finite(a.count, 0))),
  };

  if (kind === 'price') {
    const level = cleanLevel(a.level, decimals);
    if (level == null) return null;
    return {
      ...base,
      level,
      op: Object.hasOwn(CONDITIONS, a.op) ? a.op : 'cross',
      tf: cleanTf(a.tf, check === 'close'),
    };
  }

  if (kind === 'pct') {
    const rawPct = typeof a.pct === 'string' && !a.pct.trim() ? NaN : Number(a.pct);
    if (!Number.isFinite(rawPct) || rawPct <= 0 || rawPct > 1000) return null;
    const bars = posInt(a.bars, 1, 500, null);
    if (bars == null) return null;
    return {
      ...base,
      op: Object.hasOwn(CONDITIONS, a.op) ? a.op : 'cross',
      pct: +rawPct.toFixed(4),
      bars,
      tf: cleanTf(a.tf, true),
    };
  }

  if (kind === 'indicator') {
    const lhs = cleanOperand(a.lhs, 'lhs');
    const rhs = cleanOperand(a.rhs, 'rhs');
    if (!lhs || !rhs) return null;
    if (lhs.source !== 'indicator' && rhs.source !== 'indicator') return null;
    return {
      ...base,
      op: Object.hasOwn(CONDITIONS, a.op) ? a.op : 'cross',
      lhs,
      rhs,
      tf: cleanTf(a.tf, true),
    };
  }

  if (kind === 'drawing') {
    const drawing = cleanDrawingRef(a.drawing);
    if (!drawing) return null;
    const validOps = drawingOpsFor(drawing);
    const fallback = isZoneDrawing(drawing) ? 'enter' : 'cross';
    return {
      ...base,
      op: Object.hasOwn(validOps, a.op) ? a.op : fallback,
      drawing,
      tf: cleanTf(a.tf, check === 'close'),
    };
  }

  return null;
}

const cleanLog = e => (e && typeof e.key === 'string' && typeof e.root === 'string' && Number.isFinite(e.at) && Number.isFinite(e.price)
  ? {
      key: e.key,
      kind: LOG_KINDS.includes(e.kind) ? e.kind : 'price',
      alertId: typeof e.alertId === 'string' ? e.alertId : (typeof e.id === 'string' ? e.id : null),
      root: e.root,
      at: e.at,
      barT: finite(e.barT),
      price: e.price,
      value: finite(e.value),
      dir: e.dir < 0 ? -1 : 1,
      decimals: finite(e.decimals, 2),
      level: finite(e.level),
      size: finite(e.size),
      check: e.check === 'close' ? 'close' : 'touch',
      summary: typeof e.summary === 'string' ? e.summary.slice(0, 180) : '',
    }
  : null);

// legacyBig: the old gravity.state bigAlerts switch, used until the alerts have been saved once
export function normalizeAlerts(raw, legacyBig = false) {
  const d = raw && typeof raw === 'object' ? raw : {}, s = d.sound || {};
  return {
    version: 2,
    big: typeof d.big === 'boolean' ? d.big : !!legacyBig,
    notify: d.notify === true,
    level3: normalizeLevel3(d.level3),
    showLines: typeof d.showLines === 'boolean' ? d.showLines : true,
    sound: {
      muted: s.muted === true,
      volume: Math.min(1, Math.max(0, finite(s.volume, 0.6))),
      tone: Object.hasOwn(TONES, s.tone || '') ? s.tone : 'chime',
    },
    items: (Array.isArray(d.items) ? d.items : []).map(cleanItem).filter(Boolean).slice(0, MAX_ALERTS),
    log: (Array.isArray(d.log) ? d.log : []).map(cleanLog).filter(Boolean).slice(0, MAX_LOG),
  };
}

/**
 * Pure percent change over `lookback` bars ending at `endIndex`:
 *   pct = ((bars[endIndex].c - bars[endIndex - lookback].c) / bars[endIndex - lookback].c) * 100
 * Returns null if history is insufficient or reference price is non-positive / non-finite.
 */
export function percentMoveOverBars(bars, endIndex, lookback) {
  if (!Array.isArray(bars) || !Number.isInteger(endIndex) || !Number.isInteger(lookback) || lookback < 1) return null;
  const refIdx = endIndex - lookback;
  if (refIdx < 0 || endIndex >= bars.length) return null;
  const ref = bars[refIdx]?.c, cur = bars[endIndex]?.c;
  if (!Number.isFinite(ref) || ref <= 0 || !Number.isFinite(cur)) return null;
  return { ref, cur, pct: ((cur - ref) / ref) * 100 };
}

/** Human-readable condition summary for any alert item. */
export function alertSummary(a, registry = {}) {
  if (!a) return '';
  if (a.kind === 'pct') {
    const verb = PCT_CONDITIONS[a.op] || PCT_CONDITIONS.cross;
    return `${verb} ${a.pct}% / ${a.bars} ${a.bars === 1 ? 'bar' : 'bars'} (${tfLabel(a.tf || 300)})`;
  }
  if (a.kind === 'indicator') {
    return `${indicatorAlertSummary(a, CONDITIONS[a.op] || CONDITIONS.cross, registry)} (${tfLabel(a.tf || 300)})`;
  }
  if (a.kind === 'drawing') {
    return drawingSummary(a.drawing, a.op);
  }
  const px = Number.isFinite(a.level) ? a.level.toLocaleString('en-US', { minimumFractionDigits: a.decimals ?? 2, maximumFractionDigits: a.decimals ?? 2 }) : '—';
  const src = a.sourceLabel ? ` · ${a.sourceLabel}` : '';
  return `${CONDITIONS[a.op] || CONDITIONS.cross} ${px}${src}`;
}

/** Pure search & filter helper for alert lists. */
export function filterAlerts(items, { query = '', status = 'all', root = null, kind = 'all' } = {}, registry = {}) {
  const q = String(query || '').trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  return (items || []).filter(a => {
    if (root && a.root !== root) return false;
    if (kind && kind !== 'all' && a.kind !== kind) return false;
    if (status === 'on' && a.status !== 'on') return false;
    if (status === 'paused' && a.status !== 'paused') return false;
    if (status === 'done' && a.status !== 'done' && a.status !== 'expired') return false;
    if (status === 'expired' && a.status !== 'expired') return false;
    if (!tokens.length) return true;
    const hay = [
      a.root,
      a.root === 'NIFTY_SPOT' ? 'nifty index' : a.root.replace(/^EQ:/, ''),
      a.kind,
      ALERT_KINDS[a.kind] || '',
      a.status,
      a.check === 'close' ? 'bar close closed' : 'touch live',
      a.tf ? tfLabel(a.tf) : '',
      alertSummary(a, registry),
      a.sourceLabel || '',
      a.note || '',
      a.drawing?.name || '',
      a.lhs?.indId || '',
      a.rhs?.indId || '',
    ].join(' ').toLowerCase();
    return tokens.every(tok => hay.includes(tok));
  });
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
  get armed() {
    const now = this.now();
    return this.data.items.filter(a => a.status === 'on' && !(a.expiresAt != null && now >= a.expiresAt));
  }
  // null: invalid alert definition or list full
  add(input) {
    const now = this.now();
    const item = cleanItem({ ...input, id: newId(now), status: 'on', createdAt: now, lastAt: null, lastClosedT: null, count: 0 });
    if (!item) return null;
    if (item.expiresAt != null && item.expiresAt <= now) return null;
    return this.update(d => {
      if (d.items.length >= MAX_ALERTS) return null;
      d.items.unshift(item);
      return item;
    });
  }
  // an edited alert is armed again
  edit(id, patch) {
    const now = this.now();
    return this.update(d => {
      const i = d.items.findIndex(a => a.id === id); if (i < 0) return null;
      const merged = { ...d.items[i], ...patch, id, status: 'on', lastAt: null, lastClosedT: null };
      if (merged.expiresAt != null && merged.expiresAt <= now) merged.expiresAt = null;
      const next = cleanItem(merged);
      if (next) d.items[i] = next;
      return next;
    });
  }
  setActive(id, on) {
    const now = this.now();
    this.update(d => {
      const a = d.items.find(x => x.id === id);
      if (!a) return;
      a.status = on ? 'on' : 'paused';
      if (on) {
        a.lastAt = null;
        a.lastClosedT = null;
        if (a.expiresAt != null && a.expiresAt <= now) a.expiresAt = null;
      }
    });
  }
  setActiveMany(ids, on) {
    const set = ids ? new Set(ids) : null;
    const now = this.now();
    return this.update(d => {
      let changed = 0;
      for (const a of d.items) {
        if (set && !set.has(a.id)) continue;
        if (on) {
          if (a.status === 'paused' && !(a.expiresAt != null && a.expiresAt <= now)) {
            a.status = 'on'; a.lastAt = null; a.lastClosedT = null; changed++;
          }
        } else if (a.status === 'on') {
          a.status = 'paused'; changed++;
        }
      }
      return changed;
    });
  }
  pauseAll(ids = null) { return this.setActiveMany(ids, false); }
  resumeAll(ids = null) { return this.setActiveMany(ids, true); }
  remove(id) { this.update(d => { d.items = d.items.filter(a => a.id !== id); }); }
  removeMany(ids) {
    const set = new Set(ids || []);
    if (!set.size) return 0;
    return this.update(d => {
      const before = d.items.length;
      d.items = d.items.filter(a => !set.has(a.id));
      return before - d.items.length;
    });
  }
  removeByStatus(statuses) {
    const set = new Set(statuses || []);
    if (!set.size) return 0;
    return this.update(d => {
      const before = d.items.length;
      d.items = d.items.filter(a => !set.has(a.status));
      return before - d.items.length;
    });
  }
  setLineVisible(id, visible) {
    this.update(d => { const a = d.items.find(x => x.id === id); if (a) a.showLine = !!visible; });
  }
  setLinesVisible(ids, visible) {
    const set = ids ? new Set(ids) : null;
    return this.update(d => {
      let n = 0;
      for (const a of d.items) {
        if (set && !set.has(a.id)) continue;
        if (a.showLine !== !!visible) { a.showLine = !!visible; n++; }
      }
      return n;
    });
  }
  setShowLines(visible) { this.update(d => { d.showLines = !!visible; }); }
  expireDue() {
    const now = this.now();
    const hasDue = this.data.items.some(a => a.status === 'on' && a.expiresAt != null && now >= a.expiresAt);
    if (!hasDue) return 0;
    return this.update(d => {
      let n = 0;
      for (const a of d.items) {
        if (a.status === 'on' && a.expiresAt != null && now >= a.expiresAt) { a.status = 'expired'; n++; }
      }
      return n;
    });
  }
  updateDrawingGeometry(drawingId, root, drawing) {
    if (drawingId == null) return 0;
    const cleaned = cleanDrawingRef({ ...drawing, id: drawingId });
    if (!cleaned) return 0;
    const match = this.data.items.some(a => a.kind === 'drawing' && a.root === root && a.drawing?.id === drawingId);
    if (!match) return 0;
    return this.update(d => {
      let n = 0;
      for (const a of d.items) {
        if (a.kind !== 'drawing' || a.root !== root || a.drawing?.id !== drawingId) continue;
        const prev = JSON.stringify(a.drawing.pts);
        const nextPts = JSON.stringify(cleaned.pts);
        if (prev !== nextPts || a.drawing.name !== cleaned.name || a.drawing.extendLeft !== cleaned.extendLeft || a.drawing.extendRight !== cleaned.extendRight) {
          a.drawing = { ...a.drawing, pts: cleaned.pts, name: cleaned.name, extendLeft: cleaned.extendLeft, extendRight: cleaned.extendRight };
          n++;
        }
      }
      return n;
    });
  }
  setBig(on) { this.update(d => { d.big = !!on; }); }
  setLevel3(patch) { this.update(d => { d.level3 = normalizeLevel3({ ...d.level3, ...patch }); }); }
  setNotify(on) { this.update(d => { d.notify = !!on; }); }
  setSound(patch) { this.update(d => { d.sound = normalizeAlerts({ sound: { ...d.sound, ...patch } }).sound; }); }
  clearLog() { this.update(d => { d.log = []; }); }
  // Saves a trigger. False when another tab has already saved it, or the alert was paused/expired/deleted there.
  record(e) {
    return this.update(d => {
      if (d.log.some(x => x.key === e.key)) return false;
      if (!Object.hasOwn(FEED_LOG_MAX, e.kind)) {
        const a = d.items.find(x => x.id === e.id);
        if (!a || a.status !== 'on') return false;
        if (a.expiresAt != null && e.at >= a.expiresAt) { a.status = 'expired'; return false; }
        if (e.check === 'close' && Number.isFinite(e.barT)) {
          if (a.lastClosedT != null && e.barT <= a.lastClosedT) return false;
          a.lastClosedT = e.barT;
        } else if (a.repeat && a.lastAt != null && e.at - a.lastAt < REPEAT_COOLDOWN_MS) {
          return false;
        }
        a.lastAt = e.at;
        a.count++;
        if (!a.repeat) a.status = 'done';
      }
      const entry = cleanLog(e);
      if (entry) d.log.unshift(entry);
      const count = {};
      d.log = d.log.filter(x => !Object.hasOwn(FEED_LOG_MAX, x.kind) || (count[x.kind] = (count[x.kind] || 0) + 1) <= FEED_LOG_MAX[x.kind]).slice(0, MAX_LOG);
      return true;
    });
  }
}

// Signed-difference crossing step: diff = lhs - rhs.
// +1 crossed up, -1 crossed down, 0 neither. Reaching diff === 0 counts as the crossing; leaving it does not.
function stepDiff(m, diff) {
  if (diff === 0) {
    if (m.touching || !m.side) { m.touching = true; return 0; }
    m.touching = true; m.side = -m.side;
    return m.side;
  }
  const side = diff > 0 ? 1 : -1;
  const crossed = !m.touching && m.side && side !== m.side;
  m.side = side; m.touching = false;
  return crossed ? side : 0;
}

function dirMatches(op, dir) {
  if (!dir) return false;
  if (op === 'above' && dir < 0) return false;
  if (op === 'below' && dir > 0) return false;
  return true;
}

function alertSig(a) {
  if (a.kind === 'price') return `p:${a.level}:${a.op}:${a.check}:${a.tf || ''}`;
  if (a.kind === 'pct') return `pct:${a.pct}:${a.bars}:${a.op}:${a.check}:${a.tf}`;
  if (a.kind === 'indicator') return `ind:${a.op}:${a.check}:${a.tf}:${JSON.stringify(a.lhs)}:${JSON.stringify(a.rhs)}`;
  if (a.kind === 'drawing') return `drw:${a.op}:${a.check}:${a.tf || ''}:${JSON.stringify(a.drawing)}`;
  return a.kind;
}

// Decides when alerts trigger.
//  - Touch alerts only ever see live ticks (and live forming-bar updates for indicator/pct).
//  - Closed-bar alerts ONLY evaluate finalized bars (indices < bars.length - 1), strictly once per bar timestamp,
//    and never from a bar that later changes.
//  - After a reset, the first tick/bar snapshot sets the baseline and triggers nothing.
export class AlertEngine {
  constructor({ items, onFire, now = Date.now, registry = () => ({}), chartResultFor = null }) {
    this.items = items; this.onFire = onFire; this.now = now;
    this.registry = typeof registry === 'function' ? registry : () => registry;
    this.chartResultFor = chartResultFor;
    this.last = new Map(); // root -> { price, ts } of the last live tick
    this.marks = new Map(); // alert id -> touch crossing state
    this.closeMarks = new Map(); // alert id -> closed-bar watermark & baseline state
    this.barData = new Map(); // "root|tf" -> { bars, meta, lastIndAt }
  }
  isLive(root) { return this.last.has(root); }
  reset(match = () => true) {
    for (const root of [...this.last.keys()]) if (match(root)) this.last.delete(root);
    this.marks.clear();
    // On disconnect/reconnect, re-seed closed-bar baselines while keeping monotonic watermarks
    for (const [id, cm] of this.closeMarks) {
      if (match(cm.root)) this.closeMarks.set(id, { ...cm, seeded: false });
    }
    for (const [key] of this.barData) {
      const root = key.split('|')[0];
      if (match(root)) this.barData.delete(key);
    }
  }
  // after the list changed: an alert that was paused, finished, expired or deleted starts afresh when armed again
  sync() {
    const active = new Map();
    for (const a of this.items()) if (a.status === 'on') active.set(a.id, alertSig(a));
    for (const [id, m] of [...this.marks.entries()]) {
      if (!active.has(id) || (m.sig && m.sig !== active.get(id))) this.marks.delete(id);
    }
    for (const [id, cm] of [...this.closeMarks.entries()]) {
      if (!active.has(id) || (cm.sig && cm.sig !== active.get(id))) this.closeMarks.delete(id);
    }
  }
  isExpired(a, now) {
    return a.expiresAt != null && now >= a.expiresAt;
  }

  // ---------------------------------------------------------------- live ticks (touch alerts)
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
    const now = this.now();
    for (const a of this.items()) {
      if (a.status !== 'on' || a.root !== root || a.check === 'close' || this.isExpired(a, now)) continue;
      if (a.kind === 'price' || !a.kind) this.check(a, known.price, live);
      else if (a.kind === 'drawing') this.checkDrawingTouch(a, known, live);
      else if (a.kind === 'pct') this.checkPctTouch(a, known.price, live);
    }
  }

  check(a, before, live) {
    const sig = alertSig(a);
    let m = this.marks.get(a.id);
    if (!m || m.level !== a.level || m.sig !== sig) {
      this.marks.set(a.id, m = { sig, level: a.level, side: Math.sign(before - a.level), touching: before === a.level, spent: false, firedAt: null });
    }
    for (const [t, price] of live) {
      if (m.spent) return;
      const now = this.now();
      if (this.isExpired(a, now)) return;
      const dir = this.step(m, price);
      if (!dirMatches(a.op, dir)) continue;
      if (a.repeat && now - Math.max(m.firedAt ?? -Infinity, a.lastAt ?? -Infinity) < REPEAT_COOLDOWN_MS) continue;
      m.firedAt = now; if (!a.repeat) m.spent = true;
      this.onFire({
        key: a.id + ':' + (t ?? now), kind: 'price', id: a.id, alertId: a.id, root: a.root, at: now,
        price, dir, decimals: a.decimals, level: a.level, op: a.op, check: 'touch', tone: a.tone,
        summary: alertSummary(a, this.registry()),
      });
    }
  }
  // +1 crossed up, -1 crossed down, 0 neither. Reaching the level counts as the crossing; leaving it again does not.
  step(m, price) {
    return stepDiff(m, price - m.level);
  }

  checkDrawingTouch(a, known, live) {
    const sig = alertSig(a);
    let m = this.marks.get(a.id);
    const nowInit = this.now();
    const tBefore = known.ts || nowInit;
    if (!m || m.sig !== sig) {
      const g0 = evaluateDrawingAt(a.drawing, tBefore);
      if (!g0) return;
      if (g0.kind === 'line') {
        m = { sig, kind: 'line', side: Math.sign(known.price - g0.price), touching: known.price === g0.price, spent: false, firedAt: null };
      } else {
        const pos = known.price < g0.lo ? -1 : known.price > g0.hi ? 1 : 0;
        m = { sig, kind: 'zone', zonePos: pos, spent: false, firedAt: null };
      }
      this.marks.set(a.id, m);
    }
    for (const [t, price] of live) {
      if (m.spent) return;
      const now = this.now();
      if (this.isExpired(a, now)) return;
      const evalT = t ?? now;
      const g = evaluateDrawingAt(a.drawing, evalT);
      if (!g) continue;
      let dir = 0, level = null;
      if (g.kind === 'line') {
        dir = stepDiff(m, price - g.price);
        if (!dirMatches(a.op, dir)) continue;
        level = +g.price.toFixed(a.decimals ?? 2);
      } else {
        const res = stepZone(m.zonePos, price, g, a.op);
        m.zonePos = res.pos;
        dir = res.dir;
        if (!dir) continue;
        level = res.level != null ? +res.level.toFixed(a.decimals ?? 2) : null;
      }
      if (a.repeat && now - Math.max(m.firedAt ?? -Infinity, a.lastAt ?? -Infinity) < REPEAT_COOLDOWN_MS) continue;
      m.firedAt = now; if (!a.repeat) m.spent = true;
      this.onFire({
        key: a.id + ':' + (t ?? now), kind: 'drawing', id: a.id, alertId: a.id, root: a.root, at: now,
        price, value: price, dir, decimals: a.decimals, level, op: a.op, check: 'touch', tone: a.tone,
        summary: alertSummary(a, this.registry()),
      });
    }
  }

  checkPctTouch(a, before, live) {
    const entry = this.barData.get(`${a.root}|${a.tf}`);
    const bars = entry?.bars;
    if (!bars || bars.length <= a.bars) return;
    const refBar = bars[bars.length - 1 - a.bars];
    const ref = refBar?.c;
    if (!Number.isFinite(ref) || ref <= 0) return;
    const upLvl = ref * (1 + a.pct / 100);
    const dnLvl = ref * (1 - a.pct / 100);
    const sig = alertSig(a) + ':' + refBar.t;
    let m = this.marks.get(a.id);
    if (!m || m.sig !== sig) {
      m = {
        sig,
        up: { side: Math.sign(before - upLvl), touching: before === upLvl },
        dn: { side: Math.sign(before - dnLvl), touching: before === dnLvl },
        spent: false, firedAt: null,
      };
      this.marks.set(a.id, m);
    }
    for (const [t, price] of live) {
      if (m.spent) return;
      const now = this.now();
      if (this.isExpired(a, now)) return;
      const dUp = stepDiff(m.up, price - upLvl);
      const dDn = stepDiff(m.dn, price - dnLvl);
      let dir = 0, level = null;
      if (dUp > 0 && (a.op === 'above' || a.op === 'cross')) { dir = 1; level = +upLvl.toFixed(a.decimals ?? 2); }
      else if (dDn < 0 && (a.op === 'below' || a.op === 'cross')) { dir = -1; level = +dnLvl.toFixed(a.decimals ?? 2); }
      if (!dir) continue;
      if (a.repeat && now - Math.max(m.firedAt ?? -Infinity, a.lastAt ?? -Infinity) < REPEAT_COOLDOWN_MS) continue;
      m.firedAt = now; if (!a.repeat) m.spent = true;
      const movePct = ((price - ref) / ref) * 100;
      this.onFire({
        key: a.id + ':' + (t ?? now), kind: 'pct', id: a.id, alertId: a.id, root: a.root, at: now,
        price, value: +movePct.toFixed(3), dir, decimals: a.decimals, level, op: a.op, check: 'touch', tone: a.tone,
        summary: `${movePct >= 0 ? '+' : ''}${movePct.toFixed(2)}% over ${a.bars} ${a.bars === 1 ? 'bar' : 'bars'} (${tfLabel(a.tf)})`,
      });
    }
  }

  // ---------------------------------------------------------------- bar updates (closed-bar & indicator alerts)
  // Seed baselines from historical bars (initial load or reconnect) without firing anything.
  seedBars(root, tf, bars, meta = {}) {
    if (!Array.isArray(bars)) return;
    const key = `${root}|${tf}`;
    this.barData.set(key, { bars, meta, lastIndAt: 0 });
    const now = this.now();
    const indCache = new Map();
    for (const a of this.items()) {
      if (a.status !== 'on' || a.root !== root || this.isExpired(a, now)) continue;
      if (a.check === 'close' && (a.tf || 300) === tf) {
        this.seedClosedMark(a, bars, meta, indCache);
      } else if (a.kind === 'indicator' && a.check === 'touch' && a.tf === tf) {
        this.seedIndicatorTouch(a, bars, meta, indCache);
      }
    }
  }

  /**
   * Process an updated bar series for `(root, tf)`.
   * - For closed-bar alerts (`check === 'close'`): ONLY evaluates bars strictly BEFORE the forming bar
   *   (`index <= bars.length - 2`) whose timestamp `bar.t > watermark`, advancing the watermark BEFORE firing
   *   so a closed-bar alert fires strictly once and never from a bar that later changes.
   * - For live indicator alerts (`kind === 'indicator' && check === 'touch'`): evaluates the forming bar
   *   (throttled to IND_TOUCH_THROTTLE_MS unless a new bar appended).
   */
  bars(root, tf, bars, meta = {}, { appended = false, closedCount = null } = {}) {
    if (!Array.isArray(bars) || !bars.length) return;
    const key = `${root}|${tf}`;
    const prevEntry = this.barData.get(key);
    const now = this.now();
    const lastIndAt = prevEntry?.lastIndAt ?? 0;
    this.barData.set(key, { bars, meta, lastIndAt });

    // Number of finalized (closed) bars. By default, the last bar is forming, so closed bars are 0 .. bars.length - 2.
    const numClosed = closedCount != null
      ? Math.max(0, Math.min(bars.length, closedCount))
      : Math.max(0, bars.length - 1);

    const indCache = new Map();
    const reg = this.registry();
    let ranLiveInd = false;

    for (const a of this.items()) {
      if (a.status !== 'on' || a.root !== root || this.isExpired(a, now)) continue;

      if (a.check === 'close' && (a.tf || 300) === tf) {
        this.evaluateClosedAlert(a, bars, numClosed, meta, reg, indCache);
      } else if (a.kind === 'indicator' && a.check === 'touch' && a.tf === tf) {
        if (appended || now - lastIndAt >= IND_TOUCH_THROTTLE_MS) {
          this.checkIndicatorTouch(a, bars, meta, reg, indCache);
          ranLiveInd = true;
        }
      }
    }
    if (ranLiveInd) this.barData.get(key).lastIndAt = now;
  }

  seedClosedMark(a, bars, meta, indCache, numClosed = Math.max(0, bars.length - 1)) {
    const sig = alertSig(a);
    const prev = this.closeMarks.get(a.id);
    const prevWatermark = Math.max(a.lastClosedT ?? -Infinity, prev?.lastClosedT ?? -Infinity);
    if (numClosed < 1) {
      this.closeMarks.set(a.id, { root: a.root, sig, lastClosedT: prevWatermark, seeded: false, side: 0, touching: false, zonePos: null, spent: false });
      return;
    }
    const idx = numClosed - 1;
    const closedBar = bars[idx];
    const watermark = Math.max(prevWatermark, closedBar.t);
    const reg = this.registry();
    const cm = { root: a.root, sig, lastClosedT: watermark, seeded: true, side: 0, touching: false, zonePos: null, spent: false };

    if (a.kind === 'price' || !a.kind) {
      const diff = closedBar.c - a.level;
      cm.side = Math.sign(diff); cm.touching = diff === 0;
    } else if (a.kind === 'indicator') {
      const ctx = { tick: meta.tick, symbol: meta.symbol || a.root, root: a.root, tf: a.tf };
      const r = evaluateIndicatorAt(a, bars, idx, ctx, reg, indCache, { strictCausal: true });
      if (r) { cm.side = Math.sign(r.diff); cm.touching = r.diff === 0; }
    } else if (a.kind === 'drawing') {
      const g = evaluateDrawingAt(a.drawing, closedBar.t);
      if (g?.kind === 'line') {
        const diff = closedBar.c - g.price;
        cm.side = Math.sign(diff); cm.touching = diff === 0;
      } else if (g?.kind === 'zone') {
        cm.zonePos = closedBar.c < g.lo ? -1 : closedBar.c > g.hi ? 1 : 0;
      }
    }
    this.closeMarks.set(a.id, cm);
  }

  evaluateClosedAlert(a, bars, numClosed, meta, reg, indCache) {
    if (numClosed < 1) return;
    const sig = alertSig(a);
    let cm = this.closeMarks.get(a.id);
    // First bar snapshot after creation / reset / edit: seed baseline without retroactive firing!
    if (!cm || cm.sig !== sig || !cm.seeded) {
      this.seedClosedMark(a, bars, meta, indCache, numClosed);
      return;
    }
    if (cm.spent) return;

    // Evaluate every newly closed bar strictly in ascending timestamp order (never re-evaluate <= lastClosedT)
    for (let k = 0; k < numClosed; k++) {
      if (cm.spent) return;
      const bar = bars[k];
      if (!bar || !Number.isFinite(bar.t) || bar.t <= cm.lastClosedT) continue;
      // Advance monotonic watermark BEFORE checking/firing so this closed bar can never be evaluated twice
      cm.lastClosedT = bar.t;
      const now = this.now();
      if (this.isExpired(a, now)) return;

      if (a.kind === 'price' || !a.kind) {
        const dir = stepDiff(cm, bar.c - a.level);
        if (!dirMatches(a.op, dir)) continue;
        if (!a.repeat) cm.spent = true;
        this.onFire({
          key: `${a.id}:close:${bar.t}`, kind: 'price', id: a.id, alertId: a.id, root: a.root, at: now, barT: bar.t,
          price: bar.c, value: bar.c, dir, decimals: a.decimals, level: a.level, op: a.op, check: 'close', tone: a.tone,
          summary: `${alertSummary(a, reg)} (bar close)`,
        });
      } else if (a.kind === 'pct') {
        const mv = percentMoveOverBars(bars, k, a.bars);
        if (!mv) continue;
        let dir = 0;
        if (a.op === 'above' && mv.pct >= a.pct) dir = 1;
        else if (a.op === 'below' && mv.pct <= -a.pct) dir = -1;
        else if (a.op === 'cross' && Math.abs(mv.pct) >= a.pct) dir = mv.pct >= 0 ? 1 : -1;
        if (!dir) continue;
        if (!a.repeat) cm.spent = true;
        const targetLvl = mv.ref * (1 + (dir > 0 ? a.pct : -a.pct) / 100);
        this.onFire({
          key: `${a.id}:close:${bar.t}`, kind: 'pct', id: a.id, alertId: a.id, root: a.root, at: now, barT: bar.t,
          price: bar.c, value: +mv.pct.toFixed(3), dir, decimals: a.decimals, level: +targetLvl.toFixed(a.decimals ?? 2),
          op: a.op, check: 'close', tone: a.tone,
          summary: `${mv.pct >= 0 ? '+' : ''}${mv.pct.toFixed(2)}% over ${a.bars} ${a.bars === 1 ? 'bar' : 'bars'} (${tfLabel(a.tf)} close)`,
        });
      } else if (a.kind === 'indicator') {
        const ctx = { tick: meta.tick, symbol: meta.symbol || a.root, root: a.root, tf: a.tf };
        const res = evaluateIndicatorAt(a, bars, k, ctx, reg, indCache, { strictCausal: true });
        if (!res) continue;
        const dir = stepDiff(cm, res.diff);
        if (!dirMatches(a.op, dir)) continue;
        if (!a.repeat) cm.spent = true;
        this.onFire({
          key: `${a.id}:close:${bar.t}`, kind: 'indicator', id: a.id, alertId: a.id, root: a.root, at: now, barT: bar.t,
          price: bar.c, value: +res.lhs.toFixed(4), dir, decimals: a.decimals, level: +res.rhs.toFixed(4),
          op: a.op, check: 'close', tone: a.tone,
          summary: `${alertSummary(a, reg)} (bar close)`,
        });
      } else if (a.kind === 'drawing') {
        const g = evaluateDrawingAt(a.drawing, bar.t);
        if (!g) continue;
        let dir = 0, level = null;
        if (g.kind === 'line') {
          dir = stepDiff(cm, bar.c - g.price);
          if (!dirMatches(a.op, dir)) continue;
          level = +g.price.toFixed(a.decimals ?? 2);
        } else {
          const z = stepZone(cm.zonePos, bar.c, g, a.op);
          cm.zonePos = z.pos;
          dir = z.dir;
          if (!dir) continue;
          level = z.level != null ? +z.level.toFixed(a.decimals ?? 2) : null;
        }
        if (!a.repeat) cm.spent = true;
        this.onFire({
          key: `${a.id}:close:${bar.t}`, kind: 'drawing', id: a.id, alertId: a.id, root: a.root, at: now, barT: bar.t,
          price: bar.c, value: bar.c, dir, decimals: a.decimals, level, op: a.op, check: 'close', tone: a.tone,
          summary: `${alertSummary(a, reg)} (bar close)`,
        });
      }
    }
  }

  seedIndicatorTouch(a, bars, meta, indCache) {
    if (!bars.length) return;
    const sig = alertSig(a);
    const reg = this.registry();
    const ctx = {
      tick: meta.tick, symbol: meta.symbol || a.root, root: a.root, tf: a.tf,
      chartResultFor: this.chartResultFor ? (op) => this.chartResultFor(a.root, a.tf, op) : null,
    };
    const res = evaluateIndicatorAt(a, bars, bars.length - 1, ctx, reg, indCache, { strictCausal: false });
    if (!res) return;
    this.marks.set(a.id, { sig, side: Math.sign(res.diff), touching: res.diff === 0, spent: false, firedAt: null });
  }

  checkIndicatorTouch(a, bars, meta, reg, indCache) {
    if (!bars.length) return;
    const sig = alertSig(a);
    const ctx = {
      tick: meta.tick, symbol: meta.symbol || a.root, root: a.root, tf: a.tf,
      chartResultFor: this.chartResultFor ? (op) => this.chartResultFor(a.root, a.tf, op) : null,
    };
    const lastIdx = bars.length - 1;
    const res = evaluateIndicatorAt(a, bars, lastIdx, ctx, reg, indCache, { strictCausal: false });
    if (!res) return;
    let m = this.marks.get(a.id);
    if (!m || m.sig !== sig) {
      this.marks.set(a.id, { sig, side: Math.sign(res.diff), touching: res.diff === 0, spent: false, firedAt: null });
      return;
    }
    if (m.spent) return;
    const dir = stepDiff(m, res.diff);
    if (!dirMatches(a.op, dir)) return;
    const now = this.now();
    if (this.isExpired(a, now)) return;
    if (a.repeat && now - Math.max(m.firedAt ?? -Infinity, a.lastAt ?? -Infinity) < REPEAT_COOLDOWN_MS) return;
    m.firedAt = now; if (!a.repeat) m.spent = true;
    const price = bars[lastIdx].c;
    this.onFire({
      key: `${a.id}:${bars[lastIdx].t}:${now}`, kind: 'indicator', id: a.id, alertId: a.id, root: a.root, at: now,
      price, value: +res.lhs.toFixed(4), dir, decimals: a.decimals, level: +res.rhs.toFixed(4),
      op: a.op, check: 'touch', tone: a.tone,
      summary: alertSummary(a, reg),
    });
  }
}

// Feeds the engine from the hub's live frames only (never triggers from REST history).
//  - futures and index: trades / price frames; armed alerts keep their symbol subscribed while no chart shows it.
//  - NSE stocks: trades while a chart shows the stock, otherwise the watchlist's once-a-second last price.
//  - bar-based alerts (bar close, indicator, % move): reuse refcounted Series via hub.getSeries(root, tf).
export function connectAlertFeed({ hub, engine, book }) {
  const held = new Set();
  const heldSeries = new Map(); // "root|tf" -> { series, offs }

  const dropSeries = key => {
    const rec = heldSeries.get(key);
    if (!rec) return;
    for (const off of rec.offs) off();
    rec.series.release();
    heldSeries.delete(key);
  };

  const sync = () => {
    engine.sync();
    const armed = book.armed;
    const want = new Set(armed.map(a => a.root).filter(root => !isStockId(root) && hub.meta(root)));
    for (const root of [...held]) if (!want.has(root)) { held.delete(root); hub.unsubscribe(root); }
    for (const root of want) if (!held.has(root)) { held.add(root); hub.subscribe(root); }

    if (typeof hub.getSeries === 'function') {
      const wantSeries = new Map();
      for (const a of armed) {
        if (a.check === 'close' || a.kind === 'indicator' || a.kind === 'pct') {
          if (isStockId(a.root) && !hub.feed.subs.has(a.root)) continue;
          const tf = a.tf || 300;
          wantSeries.set(`${a.root}|${tf}`, { root: a.root, tf });
        }
      }
      for (const key of [...heldSeries.keys()]) if (!wantSeries.has(key)) dropSeries(key);
      for (const [key, { root, tf }] of wantSeries) {
        if (heldSeries.has(key)) continue;
        const series = hub.getSeries(root, tf);
        const metaOf = () => hub.meta(root) || series.sym?.meta || { root };
        const offs = [
          series.on('reset', () => engine.seedBars(root, tf, series.bars, metaOf())),
          series.on('update', appended => engine.bars(root, tf, series.bars, metaOf(), { appended: !!appended })),
        ];
        heldSeries.set(key, { series, offs });
        if (series.ready && series.bars.length) engine.seedBars(root, tf, series.bars, metaOf());
      }
    }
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
  return () => {
    for (const off of offs) off();
    for (const key of [...heldSeries.keys()]) dropSeries(key);
    for (const root of held) hub.unsubscribe(root);
    held.clear();
  };
}
