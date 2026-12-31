// Indicator browser persistent state (favourites, multi-indicator templates) and symbol data availability checks.
import { Emitter, isNseSymbol, store, symbolMeta } from '../../util.js';
import { cleanName, NAME_MAX } from '../../data/indicator-presets.js';

export const FAVOURITES_STORAGE_KEY = 'indicatorFavourites';
export const TEMPLATES_STORAGE_KEY = 'indicatorBrowserTemplates';
export { cleanName, NAME_MAX };

const VOLUME_REQUIRED_IDS = new Set([
  'volume', 'obv', 'adl', 'cmf', 'mfi', 'vwma', 'vwap', 'volratio',
  'cvd', 'delta', 'barstats', 'bigtrades', 'volumebubbles',
  'deltapercent', 'sessiondelta', 'footprintpoc', 'imbalancecount',
  'cvdsize', 'cvddominance', 'orderbookdepth', 'orderbookpressure',
  'bsratio', 'largeprints',
]);

const FLOW_ESTIMATE_IDS = new Set([
  'cvd', 'delta', 'barstats', 'bigtrades', 'volumebubbles',
  'deltapercent', 'sessiondelta', 'footprintpoc', 'imbalancecount',
  'cvdsize', 'cvddominance', 'orderbookdepth', 'orderbookpressure',
  'bsratio', 'largeprints', 'marketprofile',
]);

const CME_ONLY_IDS = new Set(['volindex', 'cot', 'openinterest']);

export function entryKey(id, isStudy = false) {
  return (isStudy ? 'study:' : 'ind:') + String(id || '');
}

/**
 * Check whether an indicator or built-in study can run on `symbol` (meta object or symbol string).
 * Mirrors AGENTS.md rule 6:
 * - Index symbols have price only.
 * - NSE futures/stocks have aggregated price levels with estimated trade side.
 * - CME NQ/GC have order-by-order data and Cboe/CFTC external series.
 */
export function checkIndicatorAvailability(entry, symbol = null) {
  const meta = symbol && typeof symbol === 'object' ? symbol : symbolMeta(symbol);
  if (!entry) return { available: false, mode: 'unavailable', badge: 'Unavailable', reason: 'Indicator not found.' };
  if (!meta) return { available: true, mode: 'exact', badge: '', reason: '' };

  const id = String(entry.id || '');
  const isStudy = !!entry.isStudy;
  const needs = Array.isArray(entry.needs) ? entry.needs : [];
  const symName = meta.symbol || meta.root || '';
  const nse = isNseSymbol(meta);
  const isIndex = meta.kind === 'INDEX' || meta.volumeAvailable === false;
  const isCme = !nse && (/^(M?NQ|M?GC)/i.test(symName) || meta.exchange === 'CME' || meta.exchange === 'COMEX');

  if (typeof entry.supportsSymbol === 'function' && symName && !entry.supportsSymbol(symName)) {
    const reason = id === 'marketprofile'
      ? 'Available on NIFTY futures only.'
      : `Not supported on ${symName}.`;
    return { available: false, mode: 'unavailable', badge: 'Unavailable', reason };
  }

  if (isIndex) {
    const needsVolOrFlow = isStudy
      || VOLUME_REQUIRED_IDS.has(id)
      || needs.some(n => ['trades', 'footprint', 'book', 'orders', 'sessionVolume'].includes(n));
    if (needsVolOrFlow) {
      return {
        available: false,
        mode: 'unavailable',
        badge: 'Unavailable',
        reason: 'Index symbols have price only, with no recorded volume or trades.',
      };
    }
  }

  if (needs.includes('orders') && nse) {
    return {
      available: false,
      mode: 'unavailable',
      badge: 'Unavailable',
      reason: 'Needs order-by-order data; NSE provides aggregated price levels only.',
    };
  }

  if (needs.includes('options') && !nse) {
    return {
      available: false,
      mode: 'unavailable',
      badge: 'Unavailable',
      reason: 'Uses the Dhan NSE option chain; unavailable on CME symbols.',
    };
  }

  if ((isStudy && id === 'lvn') || (!isStudy && CME_ONLY_IDS.has(id))) {
    if (!isCme) {
      return {
        available: false,
        mode: 'unavailable',
        badge: 'Unavailable',
        reason: 'Available on CME NQ and GC symbols only.',
      };
    }
  }

  if (nse && !isIndex) {
    const isEstimate = isStudy
      || FLOW_ESTIMATE_IDS.has(id)
      || needs.some(n => ['trades', 'footprint', 'book', 'sessionVolume'].includes(n));
    if (isEstimate) {
      return {
        available: true,
        mode: 'estimate',
        badge: 'Estimate',
        reason: 'NSE trade sides are estimated from recorded quote increments.',
      };
    }
  }

  return { available: true, mode: 'exact', badge: '', reason: '' };
}

/** Persistent user favourites for indicators and built-in studies. */
export class IndicatorFavourites extends Emitter {
  constructor({ storage = store, storageKey = FAVOURITES_STORAGE_KEY } = {}) {
    super();
    this.storage = storage;
    this.storageKey = storageKey;
  }

  list() {
    const raw = this.storage?.get?.(this.storageKey, []);
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const k of raw) {
      if (typeof k !== 'string' || !k || seen.has(k)) continue;
      seen.add(k);
      out.push(k);
    }
    return out;
  }

  has(key) {
    return this.list().includes(key);
  }

  set(key, on) {
    if (typeof key !== 'string' || !key) return { on: false, saved: false };
    const cur = this.list();
    const exists = cur.includes(key);
    let next = cur;
    if (on && !exists) next = [...cur, key];
    else if (!on && exists) next = cur.filter(x => x !== key);
    const saved = this.storage?.set?.(this.storageKey, next) !== false;
    this.emit('change', next);
    return { on: !!on, saved };
  }

  toggle(key) {
    return this.set(key, !this.has(key));
  }

  clear() {
    const saved = this.storage?.set?.(this.storageKey, []) !== false;
    this.emit('change', []);
    return saved;
  }
}

export const STARTER_TEMPLATES = Object.freeze([
  {
    id: 'starter-trend-volatility',
    name: 'Trend & Volatility',
    builtin: true,
    description: 'EMA (20), Bollinger Bands (20, 2) and ATR (14) for trend alignment and bar range context.',
    indicators: [
      { id: 'ema', inputs: { period: 20 } },
      { id: 'bb', inputs: { period: 20, stdDev: 2 } },
      { id: 'atr', inputs: { period: 14 } },
    ],
    studies: [],
  },
  {
    id: 'starter-momentum',
    name: 'Momentum Overview',
    builtin: true,
    description: 'RSI (14), MACD (12, 26, 9) and Volume pane to compare pace and participation.',
    indicators: [
      { id: 'rsi', inputs: { period: 14 } },
      { id: 'macd', inputs: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 } },
      { id: 'volume', inputs: {} },
    ],
    studies: [],
  },
  {
    id: 'starter-orderflow',
    name: 'Order Flow Desk',
    builtin: true,
    description: 'Session VWAP, Bar Statistics table, Session Volume Profile, Big Trade Bubbles and live CVD pane.',
    indicators: [
      { id: 'vwap', inputs: { anchor: 'Session', band1: true } },
      { id: 'barstats', inputs: {} },
    ],
    studies: [
      { id: 'svp' },
      { id: 'bubbles' },
      { id: 'cvd' },
    ],
  },
  {
    id: 'starter-structure',
    name: 'Session Structure',
    builtin: true,
    description: 'Key Levels, Pivot Points Standard and Initial Balance for multi-session reference prices.',
    indicators: [
      { id: 'keylevels', inputs: {} },
      { id: 'pivots', inputs: {} },
      { id: 'initialbalance', inputs: {} },
    ],
    studies: [],
  },
]);

function cleanTemplateItem(item) {
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id.trim()) return null;
  const out = { id: item.id.trim() };
  if (item.inputs && typeof item.inputs === 'object' && !Array.isArray(item.inputs)) out.inputs = { ...item.inputs };
  if (Array.isArray(item.tfs)) out.tfs = item.tfs.filter(Number.isFinite);
  return out;
}

/** Persistent multi-indicator templates (indicator sets), stored via `store`. */
export class IndicatorTemplates extends Emitter {
  constructor({ storage = store, storageKey = TEMPLATES_STORAGE_KEY } = {}) {
    super();
    this.storage = storage;
    this.storageKey = storageKey;
  }

  list() {
    const raw = this.storage?.get?.(this.storageKey, []);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(t => t && typeof t === 'object' && typeof t.name === 'string' && t.name.trim())
      .map(t => ({
        id: String(t.id || t.name.toLowerCase()),
        name: cleanName(t.name),
        builtin: false,
        description: typeof t.description === 'string' ? t.description : '',
        indicators: Array.isArray(t.indicators) ? t.indicators.map(cleanTemplateItem).filter(Boolean) : [],
        studies: Array.isArray(t.studies) ? t.studies.map(cleanTemplateItem).filter(Boolean) : [],
        savedAt: Number.isFinite(t.savedAt) ? t.savedAt : 0,
      }))
      .filter(t => t.name && (t.indicators.length > 0 || t.studies.length > 0));
  }

  all() {
    return [...this.list(), ...STARTER_TEMPLATES];
  }

  /** Save or replace a named multi-indicator template. Returns 'saved' | 'replaced' | 'unnamed' | 'empty' | 'failed'. */
  save(rawName, { indicators = [], studies = [], description = '' } = {}, now = Date.now()) {
    const name = cleanName(rawName);
    if (!name) return 'unnamed';
    const cleanInds = (Array.isArray(indicators) ? indicators : []).map(cleanTemplateItem).filter(Boolean);
    const cleanStudies = (Array.isArray(studies) ? studies : []).map(cleanTemplateItem).filter(Boolean);
    if (!cleanInds.length && !cleanStudies.length) return 'empty';

    const existing = this.list();
    const at = existing.findIndex(t => t.name.toLowerCase() === name.toLowerCase());
    const record = {
      id: 'tpl-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      name,
      description: String(description || '').trim().slice(0, 140),
      indicators: cleanInds,
      studies: cleanStudies,
      savedAt: now,
    };
    const next = existing.slice();
    if (at >= 0) next[at] = record;
    else next.push(record);
    next.sort((a, b) => a.name.localeCompare(b.name));

    const ok = this.storage?.set?.(this.storageKey, next) !== false;
    if (!ok) return 'failed';
    this.emit('change', next);
    return at >= 0 ? 'replaced' : 'saved';
  }

  delete(name) {
    const target = cleanName(name).toLowerCase();
    if (!target) return false;
    const next = this.list().filter(t => t.name.toLowerCase() !== target);
    const ok = this.storage?.set?.(this.storageKey, next) !== false;
    if (ok) this.emit('change', next);
    return ok;
  }
}
