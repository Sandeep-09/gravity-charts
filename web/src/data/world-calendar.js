// Dates refer to the market day as published, never an assumed UTC release instant.
export const TYPES = { economy: 'Economy', earnings: 'Earnings', dividend: 'Dividends', ipo: 'IPOs', country: 'Country data' };
export const FIELDS = ['date', 'type', 'title', 'country', 'symbol', 'actual', 'estimate', 'movePct', 'typicalMovePct', 'source'];
const DAY = 86400000;
const iso = t => new Date(t).toISOString().slice(0, 10);
export function validDate(date) {
  const t = Date.parse(date);
  return /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(t) && iso(t) === date;
}
export const moveDay = (date, n) => iso(Date.parse(date) + n * DAY);
export function monthStart(date, offset = 0) {
  const t = new Date(date.slice(0, 7) + '-01');
  t.setUTCMonth(t.getUTCMonth() + offset);
  return iso(t);
}
export function daysFor(date, month = false) {
  const first = month ? monthStart(date) : date;
  const start = moveDay(first, -(new Date(first).getUTCDay() + 6) % 7);
  const weeks = month ? Math.ceil((Date.parse(monthStart(date, 1)) - Date.parse(start)) / (7 * DAY)) : 1;
  return Array.from({ length: weeks * 7 }, (_, i) => moveDay(start, i));
}

function csv(text) {
  const rows = [];
  let fields = [], field = '', quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n';
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === ',' || c === '\r' || c === '\n') {
      fields.push(field.trim()); field = ''; closed = false;
      if (c !== ',') {
        if (fields.some(Boolean)) rows.push(fields);
        fields = [];
        if (c === '\r' && text[i + 1] === '\n') i++;
      }
    } else if (c === '"' && !field && !closed) quoted = true;
    else if (closed || c === '"') throw new Error('Invalid CSV quotes.');
    else field += c;
  }
  if (quoted) throw new Error('Unclosed CSV quotes.');
  const header = rows.shift() || [];
  if (new Set(header).size !== header.length || header.some(k => !FIELDS.includes(k))) throw new Error('Check CSV headers against the template.');
  return rows.map((values, i) => {
    if (values.length !== header.length) throw new Error('Check the number of columns in row ' + (i + 2));
    return Object.fromEntries(header.map((k, j) => [k, values[j]]));
  });
}

function cleanRow(row, index) {
  function invalid(field) { throw new Error('Record ' + (index + 1) + ': check ' + field + '.'); }
  function text(k) {
    const v = row?.[k] ?? '';
    if (!['string', 'number'].includes(typeof v) || String(v).length > 180) invalid(k);
    return String(v).trim();
  }
  function pct(k) {
    const value = text(k);
    if (!value) return null;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)%?$/.test(value)) invalid(k);
    const n = Number(value.replace(/%$/, ''));
    if (!Number.isFinite(n) || (k === 'typicalMovePct' && n < 0)) invalid(k);
    return n;
  }
  const date = text('date'), type = text('type').toLowerCase(), title = text('title');
  const country = text('country'), symbol = text('symbol').toUpperCase();
  if (!validDate(date)) invalid('date (YYYY-MM-DD)');
  if (!Object.hasOwn(TYPES, type)) invalid('type');
  if (!title) invalid('title');
  if (type === 'country' && !country) invalid('country');
  if (type === 'earnings' && !symbol) invalid('symbol');
  return {date, type, title, country, symbol, actual:text('actual'), estimate:text('estimate'), movePct:pct('movePct'), typicalMovePct:pct('typicalMovePct'), source:text('source')};
}

export function parseCalendar(text) {
  const raw = text.replace(/^\uFEFF/, '').trim();
  let input;
  if (/^[\[{]/.test(raw)) {
    try { input = JSON.parse(raw); } catch { throw new Error('Check the JSON file.'); }
  } else input = csv(raw);
  if (!Array.isArray(input) || !input.length || input.length > 5000) throw new Error('Choose a file with 1 to 5,000 rows.');
  return input.map(cleanRow).sort((a, b) => a.date.localeCompare(b.date));
}

export function forSymbol(row, root, meta = {}) {
  const names = [root, meta.symbol, meta.underlying, meta.tradingSymbol].filter(Boolean).map(x => String(x).toUpperCase());
  return names.includes(row.symbol) || names.some(x => x.replace(/^(EQ|FUT):/, '') === row.symbol);
}

// Use only preceding observations for the same symbol. A supplied typical move takes precedence.
export function typicalMoves(rows) {
  const history = new Map(), out = new Map();
  for (const row of rows) {
    if (row.type !== 'earnings') continue;
    const seen = history.get(row.symbol) || [];
    const values = seen.filter(x => x.date < row.date).slice(-8).map(x => Math.abs(x.movePct)).sort((a,b) => a - b);
    if (row.typicalMovePct != null) out.set(row, {pct:row.typicalMovePct, count:0});
    else if (values.length >= 2) {
      const j = Math.floor(values.length / 2);
      out.set(row, {pct:(values[j] + values[(values.length-1) >> 1]) / 2, count:values.length});
    }
    if (row.movePct != null) { seen.push(row); history.set(row.symbol, seen); }
  }
  return out;
}
