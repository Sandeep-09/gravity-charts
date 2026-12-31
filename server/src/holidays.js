// Trading calendars: one JSON file per exchange, one block per year (docs/HOLIDAYS.md).
// A year without a published calendar is reported as "missing"; it is never assumed to be holiday-free.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const TYPES = ['closed', 'early-close', 'special'];
const STATUSES = ['published', 'provisional', 'not-published'];
const DAY = 86400000;
const isDate = value => { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false; const t = Date.parse(value + 'T00:00:00Z'); return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value; };
const isTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const isText = value => typeof value === 'string' && value.trim() !== '';
export const toMinute = value => value ? +value.slice(0, 2) * 60 + +value.slice(3) : null;
export const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const weekday = date => new Date(date + 'T00:00:00Z').getUTCDay();
export const isWeekend = date => weekday(date) % 6 === 0;

// Returns every problem found, so a yearly edit can be fixed in one pass.
export function validateCalendar(raw) {
  const errors = [], fail = (where, message) => errors.push(`${where}: ${message}`);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['file: must be a JSON object'];
  if (!raw.years) {
    if (!Array.isArray(raw.dates) || !raw.dates.length) return ['file: needs "years" (or a legacy "dates" list)'];
    raw.dates.forEach((date, i) => { if (!isDate(date)) fail(`dates[${i}]`, `invalid date ${JSON.stringify(date)}`); });
    return errors;
  }
  if (!isText(raw.exchange)) fail('exchange', 'is required');
  try { if (!isText(raw.timezone)) throw 0; new Intl.DateTimeFormat('en-US', { timeZone: raw.timezone }); } catch { fail('timezone', 'must be an IANA time zone'); }
  const products = Object.keys(raw.products || {});
  if (typeof raw.years !== 'object' || Array.isArray(raw.years) || !Object.keys(raw.years).length) { fail('years', 'must list at least one year'); return errors; }
  for (const [year, block] of Object.entries(raw.years)) {
    if (!/^\d{4}$/.test(year)) fail(year, 'year must have four digits');
    if (!block || typeof block !== 'object') { fail(year, 'must be an object'); continue; }
    if (!STATUSES.includes(block.status)) fail(year, `status must be one of ${STATUSES.join(', ')}`);
    const days = block.days ?? [];
    if (!Array.isArray(days)) { fail(year, 'days must be a list'); continue; }
    if (block.status === 'not-published') { if (days.length) fail(year, 'not-published years cannot list days'); continue; }
    if (!days.length) fail(year, 'has no days; use status "not-published" until the exchange publishes them');
    if (!isDate(block.verifiedAt)) fail(year, 'verifiedAt must be a date');
    if (!Array.isArray(block.sources) || !block.sources.length) fail(year, 'needs at least one source');
    else for (const s of block.sources) if (!isText(s?.title) || !/^https:\/\/\S+$/.test(s?.url || '') || !['official', 'secondary'].includes(s?.kind)) fail(year, 'each source needs a title, an https url and kind official or secondary');
    const seen = new Set();
    days.forEach((day, i) => {
      const where = `${year} days[${i}]${day?.date ? ' ' + day.date : ''}`;
      if (!isDate(day?.date)) return fail(where, 'invalid date');
      if (!day.date.startsWith(year + '-')) fail(where, 'date is in the wrong year');
      if (!isText(day.name)) fail(where, 'name is required');
      if (!TYPES.includes(day.type)) fail(where, `type must be one of ${TYPES.join(', ')}`);
      for (const key of ['open', 'close', 'reopen']) if (day[key] != null && !isTime(day[key])) fail(where, `${key} must be HH:MM`);
      if (day.type === 'early-close' && !isTime(day.close)) fail(where, 'early-close needs a close time');
      if (day.type === 'early-close' && isTime(day.close) && isTime(day.reopen) && day.reopen <= day.close) fail(where, 'reopen must be after close');
      if (day.type === 'special' && (day.open == null) !== (day.close == null)) fail(where, 'special needs both open and close, or neither while the time is unannounced');
      if (day.type === 'special' && day.open && day.close && day.close <= day.open) fail(where, 'close must be after open');
      if (day.products != null && (!Array.isArray(day.products) || !day.products.length || day.products.some(p => !products.includes(p)))) fail(where, 'products must name entries from the file\'s products');
      for (const p of Array.isArray(day.products) && day.products.length ? day.products : products.length ? products : ['*']) {
        if (seen.has(day.date + p)) fail(where, 'duplicate date');
        seen.add(day.date + p);
      }
    });
  }
  return errors;
}

export function parseCalendar(raw, defaults = {}) {
  const errors = validateCalendar(raw);
  if (errors.length) throw new Error(errors.join('; '));
  if (raw.years) {
    const years = {};
    for (const [year, block] of Object.entries(raw.years)) years[year] = { ...block, days: [...(block.days || [])].sort((a, b) => a.date.localeCompare(b.date)) };
    return { exchange: raw.exchange, label: raw.label || raw.exchange, timezone: raw.timezone, products: raw.products || null, years };
  }
  // Legacy { dates: [...] } files stay valid, including ones passed through GC_NSE_HOLIDAYS.
  const years = {};
  for (const date of [...new Set(raw.dates)].sort()) (years[date.slice(0, 4)] ??= { status: 'published', verifiedAt: isDate(raw.verifiedAt) ? raw.verifiedAt : null, sources: /^https:\/\/\S+$/.test(raw.source || '') ? [{ title: 'Exchange holiday list', url: raw.source, kind: 'official' }] : [], days: [] }).days.push({ date, name: 'Market holiday', type: 'closed' });
  return { label: defaults.exchange, timezone: 'UTC', products: null, ...defaults, years };
}

const formatters = new Map();
export function localClock(ts, timezone) {
  // India has no daylight saving; the fixed offset keeps the per-quote path cheap.
  if (timezone === 'Asia/Kolkata') { const d = new Date(ts + 19800000); return { date: d.toISOString().slice(0, 10), minute: d.getUTCHours() * 60 + d.getUTCMinutes() }; }
  if (!formatters.has(timezone)) formatters.set(timezone, new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
  const p = Object.fromEntries(formatters.get(timezone).formatToParts(ts).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: +p.hour * 60 + +p.minute };
}

export class HolidayCalendar {
  constructor({ path, exchange, timezone, checkMs = 5000, log = console.error }) {
    Object.assign(this, { path, exchange, timezone, checkMs, log });
    this.data = { exchange, label: exchange, timezone, products: null, years: {} };
    this.error = null; this.loadedAt = null; this.signature = null; this.checkedAt = -Infinity; this.memo = new Map();
    this.refresh(true);
  }
  // Checked on use rather than with fs.watch, which misses the atomic renames rsync makes.
  refresh(force = false) {
    const now = performance.now();
    if (!force && now - this.checkedAt < this.checkMs) return this;
    this.checkedAt = now;
    let signature;
    try { const s = fs.statSync(this.path); signature = `${s.mtimeMs}:${s.size}:${s.ino}`; } catch (e) { signature = 'unreadable:' + e.code; }
    if (signature === this.signature) return this;
    this.signature = signature;
    try {
      const data = parseCalendar(JSON.parse(fs.readFileSync(this.path, 'utf8')), { exchange: this.exchange, timezone: this.timezone });
      if (data.exchange !== this.exchange || data.timezone !== this.timezone) throw new Error(`expected ${this.exchange} in ${this.timezone}`);
      this.data = data; this.error = null; this.loadedAt = Date.now(); this.memo.clear();
    } catch (e) {
      // Keep the last good calendar and report the problem.
      this.error = e.message; this.log(`[holidays] ${this.exchange} calendar ${this.path}: ${e.message}`);
    }
    return this;
  }
  yearStatus(year) { const s = this.refresh().data.years[year]?.status; return !s || s === 'not-published' ? 'missing' : s; }
  // kind: trading | weekend | closed | early-close | special | unknown. trading is null when the year is missing.
  day(date, product) {
    this.refresh();
    const key = product ? date + product : date, hit = this.memo.get(key);
    if (hit) return hit;
    const { products, years } = this.data, group = product || (products ? Object.keys(products)[0] : null);
    if (product && !products?.[product]) throw new Error(`Unknown ${this.exchange} product ${product}`);
    const calendar = this.yearStatus(date.slice(0, 4)), weekend = isWeekend(date);
    const entry = calendar === 'missing' ? null : years[date.slice(0, 4)].days.find(d => d.date === date && (!d.products || d.products.includes(group))) || null;
    const kind = entry?.type || (weekend ? 'weekend' : calendar === 'missing' ? 'unknown' : 'trading');
    const trading = kind === 'unknown' ? null : kind === 'trading' || kind === 'early-close' && !weekend || kind === 'special' && !!entry.open;
    const info = Object.freeze({ date, kind, trading, weekend, calendar, name: entry?.name ?? null, open: entry?.open ?? null, close: entry?.close ?? null, reopen: entry?.reopen ?? null, note: entry?.note ?? null });
    if (this.memo.size > 4000) this.memo.clear();
    this.memo.set(key, info);
    return info;
  }
  isTradingDay(date, product) { return this.day(date, product).trading; }
  // Next day that trades. confirmed is false when the search ran into a year with no calendar.
  nextTradingDay(date, product) {
    for (let i = 1; i <= 30; i++) { const info = this.day(addDays(date, i), product); if (info.trading !== false) return { date: info.date, confirmed: info.trading === true }; }
    return null;
  }
  // Problems a person should fix, including next year's calendar once December starts.
  warnings(now = Date.now()) {
    const { date } = localClock(now, this.timezone), year = +date.slice(0, 4), out = [];
    this.refresh();
    if (this.error) out.push({ code: 'calendar-error', message: `${this.exchange} holiday file could not be loaded: ${this.error}` });
    if (this.yearStatus(year) === 'missing') out.push({ code: 'calendar-missing', year, message: `${this.exchange} holidays for ${year} are not loaded. Weekday closures cannot be confirmed.` });
    else if (date.slice(5, 7) === '12' && this.yearStatus(year + 1) === 'missing') out.push({ code: 'calendar-next-missing', year: year + 1, message: `${this.exchange} holidays for ${year + 1} are not loaded yet.` });
    return out;
  }
  payload(now = Date.now()) {
    const { date } = localClock(now, this.timezone), { label, products, years } = this.refresh().data;
    return { exchange: this.exchange, label, timezone: this.timezone, products, years, today: this.day(date), warnings: this.warnings(now), loadedAt: this.loadedAt };
  }
}

const dataFile = name => fileURLToPath(new URL('../data/' + name, import.meta.url));
export const calendars = {
  NSE: new HolidayCalendar({ exchange: 'NSE', timezone: 'Asia/Kolkata', path: process.env.GC_NSE_HOLIDAYS || dataFile('nse-holidays.json') }),
  CME: new HolidayCalendar({ exchange: 'CME', timezone: 'America/Chicago', path: process.env.GC_CME_HOLIDAYS || dataFile('cme-holidays.json') }),
};
export const holidaysPayload = (now = Date.now(), source = calendars) => ({ serverTime: now, exchanges: Object.fromEntries(Object.entries(source).map(([id, c]) => [id, c.payload(now)])) });

// CME Globex trades 17:00-16:00 CT, Sunday evening to Friday. The evening belongs to the next trade date,
// so it does not open before a full closure or after a day that ends early without a reopen time.
export function cmeSession(ts, product = 'equity', calendar = calendars.CME) {
  const { date, minute } = localClock(ts, calendar.timezone), info = calendar.day(date, product), next = calendar.day(addDays(date, 1), product);
  const dow = weekday(date), listed = info.kind === 'closed' || info.kind === 'early-close' || info.kind === 'special';
  const evening = minute >= 1020;
  let open;
  if (evening) open = listed ? info.reopen != null && minute >= toMinute(info.reopen) : dow <= 4 && next.kind !== 'closed';
  else if (info.kind === 'special') open = info.open != null && minute >= toMinute(info.open) && minute < toMinute(info.close);
  else open = dow > 0 && dow < 6 && info.kind !== 'closed' && minute < (toMinute(info.close) ?? 960);
  const holiday = info.kind === 'unknown' ? null : !open && listed;
  return { date, minute, open, holiday, state: open ? 'Market open' : holiday ? 'Market holiday' : 'Market closed', name: info.name, kind: info.kind,
    calendar: evening && !listed && next.calendar === 'missing' ? 'missing' : info.calendar };
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  // node server/src/holidays.js [file ...] checks calendar files after an edit.
  const files = process.argv.length > 2 ? process.argv.slice(2) : Object.values(calendars).map(c => c.path);
  for (const file of files) {
    let errors, raw; try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); errors = validateCalendar(raw); } catch (e) { errors = [e.message]; }
    if (errors.length) { process.exitCode = 1; console.error(`${file}: ${errors.length} problem(s)\n  ${errors.join('\n  ')}`); }
    else console.log(`${file}: OK (${Object.entries(raw.years || {}).map(([y, b]) => `${y} ${b.status}, ${b.days?.length || 0} entries`).join('; ') || 'legacy date list'})`);
  }
}
