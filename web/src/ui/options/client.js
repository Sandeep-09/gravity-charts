// Fetches option data from this chart's own server, and words shared by the panel and the indicators. No DOM.
export const VIEW_TTL = 60000;
const EXPIRY = { 'All expiries': 'all', Nearest: 'nearest', 'Within a week': 'week', 'Within a month': 'month' };
const METHOD = { 'Open interest': 'oi', 'Dealer flow, estimated': 'flow' };
export const EXPIRY_CHOICES = Object.keys(EXPIRY), METHOD_CHOICES = Object.keys(METHOD);

export const viewUrl = (symbol, { chain, expiry = 'all', method = 'oi' } = {}) => '/api/opt/view?' + new URLSearchParams({ symbol, ...(chain ? { chain } : {}), expiry, method });
export const chainUrl = (symbol, { chain, expiry = '' } = {}) => '/api/opt/chain?' + new URLSearchParams({ symbol, ...(chain ? { chain } : {}), expiry });
export const historyUrl = (symbol, { chain } = {}) => '/api/opt/history?' + new URLSearchParams({ symbol, ...(chain ? { chain } : {}) });

/** What an indicator with needs 'optView' or 'optHistory' receives. `sources` is the chart's IndicatorSources (shared request cache). */
export function optionInputs(sources, def, symbol, inputs = {}) {
  const out = {}, needs = def.needs || [];
  const read = url => { const e = sources.get('opt:' + url, url, VIEW_TTL, 45000); return e.value ? (e.status === 'unavailable' ? { ...e.value, stale: true } : e.value) : { status: e.status, message: e.status === 'loading' ? 'Loading option data' : 'Option data could not be loaded' }; };
  if (needs.includes('optView')) out.optView = read(viewUrl(symbol, { expiry: EXPIRY[inputs.expiry] || 'all', method: METHOD[inputs.method] || 'oi' }));
  if (needs.includes('optHistory')) out.optHistory = read(historyUrl(symbol));
  return out;
}

// ---------------------------------------------------------------- words and numbers
export function short(v, digits = 1) {
  if (v == null || !Number.isFinite(v)) return '—';
  const a = Math.abs(v), [k, u] = a >= 1e12 ? [1e12, 'T'] : a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : a >= 1e3 ? [1e3, 'K'] : [1, ''];
  return (v < 0 ? '−' : '') + (a / k).toFixed(u ? digits : a % 1 ? Math.min(2, digits + 1) : 0) + u;
}
export const currencyOf = v => v?.source?.currency || '$';
export const cash = (v, view, digits = 1) => (v == null ? '—' : (v < 0 ? '−' : '') + currencyOf(view) + short(Math.abs(v), digits));
export const pct = (v, d = 1) => (v == null || !Number.isFinite(v) ? '—' : `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}%`);
export const strikeText = v => (v == null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: 2 }));
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-11-20A' settles on the opening prices. */
export const expiryText = id => (id ? `${+id.slice(8, 10)} ${MONTH[+id.slice(5, 7) - 1]}${id.endsWith('A') ? ' open' : ''}` : '—');
export function ageText(ms) { if (ms == null) return 'age unknown'; const m = Math.round(ms / 60000); return m < 1 ? 'under a minute old' : m < 90 ? `${m} min old` : m < 2880 ? `${Math.round(m / 60)} hours old` : `${Math.round(m / 1440)} days old`; }
/** One line that must stand beside every option number: whose data, and how old. */
export function sourceText(v, now = Date.now()) { return `${v.source.name}, ${v.source.underlying}. ${v.source.delay}. ${v.asOf ? ageText(now - v.asOf) : 'No data yet'}.`; }
export const methodText = m => (m.used === 'flow' ? `Dealer flow, estimated; ${pct((m.fallbackShare ?? 1) * 100, 0)} still from open interest` : 'Open-interest method, an assumption');
