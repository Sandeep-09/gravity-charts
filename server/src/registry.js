// Unified metadata lookup. Stock ids are resolved before the CME contract grammar.
import { CONFIG, META } from './config.js';
import { loadUniverse } from './dhan-universe.js';
const CONTRACT_RE = /^([A-Z]+?)([FGHJKMNQUVXZ])(\d{1,2})$/;
let checkedAt = -Infinity, stocks = new Map(), info = { stocks: 0, updatedAt: null, source: null };
export function refreshRegistry(force = false) {
  if (!force && Date.now() - checkedAt < 2000) return stocks;
  checkedAt = Date.now();
  const data = loadUniverse(CONFIG.dhanUniverseFile);
  info = { stocks: data.instruments.filter(i => i.kind === 'EQ').length, updatedAt: data.generatedAt || null, source: data.source || null };
  stocks = new Map(data.instruments.filter(i => !CONFIG.dhanCashOnly || i.kind === 'EQ').map(i => [i.id, {
    ...i, symbol: i.id, root: i.id, provider: 'Dhan', exchange: 'NSE', tz: 'Asia/Kolkata',
    open: '09:15', close: '15:30', rthOpen: '09:15', rthClose: '15:30',
    session: { tz: 'Asia/Kolkata', open: '09:15', close: '15:30', rthOpen: '09:15', rthClose: '15:30' },
    quantityUnit: i.kind === 'EQ' ? 'shares' : 'lots', pointValue: i.kind === 'EQ' ? 1 : i.lotSize,
    decimals: Math.max(2, (String(i.tick).split('.')[1] || '').length),
    orderFlow: 'estimated', bookType: 'MBP', currency: 'INR', displayVolumeDivisor: 1,
  }]));
  return stocks;
}
export function stockInstruments() { return [...refreshRegistry().values()]; }
// Size and age of the F&O list on disk; metadata only, independent of any broker connection.
export function universeInfo() { refreshRegistry(); return { ...info }; }
export function rootOf(sym) {
  if (refreshRegistry().has(sym)) return sym;
  return CONTRACT_RE.exec(sym || '')?.[1] || sym;
}
export function meta(sym) { return refreshRegistry().get(sym) || META[rootOf(sym)] || null; }
export function isKnown(sym) { return !!meta(sym); }
export function isContract(sym) { return sym === 'NIFTY_SPOT' || refreshRegistry().has(sym) || CONTRACT_RE.test(sym || '') && !!META[rootOf(sym)]; }
export function tickOf(sym) { return meta(sym)?.tick ?? .25; }
export function sessionOf(sym) {
  const m = meta(sym);
  return m?.session || { tz: m?.tz || 'America/New_York', open: m?.open || '18:00', close: m?.close || '17:00', rthOpen: m?.rthOpen, rthClose: m?.rthClose };
}
export function isDhan(sym) { return meta(sym)?.provider === 'Dhan'; }
