// Trading hours for shading, session bands and the "closed, reopens in" note. Pure; the calendar is passed in.
import { isNseSymbol, tzOffset, DAY } from '../../util.js';
import { nseClose, isNseFutures } from '../../data/nse-hours.js';

const NY = 'America/New_York', IST = 'Asia/Kolkata';
const minutes = v => { const m = /^(\d{1,2}):(\d{2})/.exec(v || ''); return m ? +m[1] * 60 + +m[2] : null; };
const local = (t, tz) => { const x = t + (tz === IST ? 19800000 : tzOffset(tz, t)); return { minute: Math.floor(((x % DAY) + DAY) % DAY / 60000), date: new Date(x).toISOString().slice(0, 10), dow: new Date(x).getUTCDay() }; };
const nse = meta => isNseSymbol(meta) || isNseSymbol(meta?.root);

/** Regular hours at time t, in minutes of the exchange's day. */
export function regularHours(t, meta) {
  if (nse(meta)) return { tz: IST, from: 555, to: nseClose(local(t, IST).date, isNseFutures(meta)) };
  const gold = meta?.root === 'GC';
  return { tz: NY, from: minutes(meta?.session?.rthOpen) ?? (gold ? 500 : 570), to: minutes(meta?.session?.rthClose) ?? (gold ? 810 : 960) };
}
export function inRegularHours(t, meta) {
  const h = regularHours(t, meta), p = local(t, h.tz);
  return p.dow > 0 && p.dow < 6 && p.minute >= h.from && p.minute < h.to;
}

/** Session bands; `color` names a theme line colour. A band may run past midnight. */
export function sessionBands(meta) {
  return nse(meta)
    ? [{ name: 'Opening', tz: IST, from: 555, to: 615, color: 'line2' }, { name: 'Midday', tz: IST, from: 615, to: 840, color: 'line1' }, { name: 'Closing', tz: IST, from: 840, to: 945, color: 'line4' }]
    : [{ name: 'Asia', tz: NY, from: 1080, to: 180, color: 'line2' }, { name: 'London', tz: NY, from: 180, to: 570, color: 'line1' }, { name: 'New York', tz: NY, from: 570, to: 1020, color: 'line4' }];
}
export function bandAt(t, bands) {
  for (const b of bands) {
    const m = local(t, b.tz).minute;
    if (b.from < b.to ? m >= b.from && m < b.to : m >= b.from || m < b.to) return b;
  }
  return null;
}
/** Runs of consecutive bars with the same key: [{ key, from, to }]. A null key makes no run. */
export function runs(bars, a, b, keyOf) {
  const out = []; let cur = null;
  for (let i = Math.max(0, a); i <= Math.min(b, bars.length - 1); i++) {
    const key = keyOf(bars[i].t);
    if (cur && cur.key === key) cur.to = i;
    else { cur = key == null ? null : { key, from: i, to: i }; if (cur) out.push(cur); }
  }
  return out;
}

// ---- open or closed. `calendars` is the `exchanges` object of GET /api/holidays, or null when it is not loaded.
function dayInfo(calendar, date, product) {
  const year = calendar?.years?.[date.slice(0, 4)];
  const known = year?.status === 'published' || year?.status === 'provisional';
  const day = known ? year.days.find(d => d.date === date && (!d.products || d.products.includes(product))) : null;
  return { known, day: day || null };
}
/** { open, known, holiday }: the same rules as the server's market calendar. */
export function marketState(t, meta, calendars) {
  if (nse(meta)) {
    const p = local(t, IST), { known, day } = dayInfo(calendars?.NSE, p.date);
    if (day?.type === 'closed') return { open: false, known, holiday: day.name };
    const special = day?.type === 'special';
    const from = minutes(day?.open) ?? 555, to = minutes(day?.close) ?? nseClose(p.date, isNseFutures(meta));
    const trades = special ? !!day.open : p.dow > 0 && p.dow < 6;
    return { open: trades && p.minute >= from && p.minute < to, known, holiday: null };
  }
  const product = meta?.root === 'GC' ? 'metals' : 'equity', p = local(t, 'America/Chicago');
  const { known, day } = dayInfo(calendars?.CME, p.date, product);
  let open, sure = known;
  if (p.minute >= 1020) {
    // the evening belongs to the next trade date
    const next = dayInfo(calendars?.CME, new Date(Date.parse(p.date) + DAY).toISOString().slice(0, 10), product);
    open = day ? !!day.reopen && p.minute >= minutes(day.reopen) : p.dow <= 4 && next.day?.type !== 'closed';
    sure = known && next.known;
  } else if (day?.type === 'special') open = !!day.open && p.minute >= minutes(day.open) && p.minute < minutes(day.close);
  else open = p.dow > 0 && p.dow < 6 && day?.type !== 'closed' && p.minute < (minutes(day?.close) ?? 960);
  return { open, known: sure, holiday: !open && day ? day.name : null };
}
/** When a closed market opens next: { at, known }. Looks two weeks ahead in five-minute steps. */
export function nextOpen(now, meta, calendars) {
  const step = 300000;
  let known = true;
  for (let t = Math.ceil(now / step) * step, end = now + 14 * DAY; t <= end; t += step) {
    const m = marketState(t, meta, calendars);
    known &&= m.known;
    if (m.open) return { at: t, known };
  }
  return null;
}
export function fmtUntil(ms) {
  const m = Math.max(1, Math.ceil(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
}
/** Text for the legend, or '' while the market is open. */
export function closedNote(now, meta, calendars, open = nextOpen(now, meta, calendars)) {
  const state = marketState(now, meta, calendars);
  if (state.open) return '';
  const why = state.holiday ? `Closed for ${state.holiday}` : 'Closed';
  if (!open) return why;
  return `${why}, reopens in ${fmtUntil(open.at - now)}${open.known ? '' : ' (holidays not checked)'}`;
}
