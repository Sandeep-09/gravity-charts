// Pure view model for GET /api/holidays. "Today" is worked out in the exchange's own time zone,
// so the list rolls over at IST or Chicago midnight without waiting for the server.
const DAY = 86400000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const utc = date => new Date(date + 'T00:00:00Z');
export const isWeekendDate = date => utc(date).getUTCDay() % 6 === 0;
export const daysBetween = (from, to) => Math.round((utc(to) - utc(from)) / DAY);
export const monthName = date => MONTHS[utc(date).getUTCMonth()];
export const dateParts = date => ({ day: utc(date).getUTCDate(), weekday: WEEKDAYS[utc(date).getUTCDay()], month: monthName(date).slice(0, 3), year: utc(date).getUTCFullYear() });
export const longDate = date => { const p = dateParts(date); return `${p.weekday} ${p.day} ${p.month} ${p.year}`; };
export const zoneName = timezone => timezone === 'Asia/Kolkata' ? 'IST' : timezone === 'America/Chicago' ? 'CT' : timezone;

export function exchangeDate(now, timezone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export const yearLoaded = (exchange, year) => { const s = exchange.years?.[year]?.status; return s === 'published' || s === 'provisional'; };

function entryHours(day, zone) {
  if (day.type === 'closed') return 'Closed' + (day.reopen ? `, reopens ${day.reopen} ${zone}` : '');
  if (day.type === 'early-close') return `Closes ${day.close} ${zone}` + (day.reopen ? `, reopens ${day.reopen}` : '');
  return day.open ? `Open ${day.open}–${day.close} ${zone}` : 'Closed, special session time not announced';
}

// One row per date. Exchanges with products (CME) can treat the same date differently per product.
export function yearRows(exchange, year) {
  if (!yearLoaded(exchange, year)) return [];
  const zone = zoneName(exchange.timezone), products = exchange.products || {}, rows = new Map();
  for (const day of exchange.years[year].days) {
    let row = rows.get(day.date);
    if (!row) rows.set(day.date, row = { date: day.date, name: day.name, type: day.type, note: day.note || '', hours: [], weekend: isWeekendDate(day.date) && day.type === 'closed' });
    else if (row.type !== day.type) row.type = 'mixed';
    const labels = (day.products || []).map(p => products[p] || p).join(', ');
    row.hours.push((labels ? labels + ': ' : '') + entryHours(day, zone));
  }
  return [...rows.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export const typeLabel = row => row.weekend ? 'Weekend' : ({ closed: 'Closed', 'early-close': 'Early close', special: 'Special session', mixed: 'Changed hours' })[row.type];

// Dates that change a normal trading week. Holidays falling on a weekend stay in the full-year view.
export function upcomingRows(exchange, today, limit = 8) {
  return Object.keys(exchange.years || {}).sort().flatMap(year => yearRows(exchange, year)).filter(row => row.date >= today && !row.weekend).slice(0, limit);
}

export function relativeDay(today, date) {
  const n = daysBetween(today, date);
  return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`;
}

// Short status for the panel and the status bar. tone: on | off | warn
export function holidayBadge(exchange, now) {
  const today = exchangeDate(now, exchange.timezone), year = today.slice(0, 4);
  if (!yearLoaded(exchange, year)) return { today, tone: 'warn', text: `${year} holidays not loaded`, detail: `Weekday closures for ${exchange.exchange} cannot be confirmed.`, next: null };
  const upcoming = upcomingRows(exchange, today, 2), row = upcoming[0]?.date === today ? upcoming[0] : null, next = upcoming.find(r => r.date > today) || null;
  const detail = next ? `Next: ${next.name}, ${longDate(next.date)}` : 'No more dates in the loaded calendars.';
  if (row) return { today, tone: row.type === 'closed' ? 'off' : 'warn', text: `${typeLabel(row)} today: ${row.name}`, detail: row.hours.join(' · '), next };
  if (isWeekendDate(today)) return { today, tone: 'off', text: 'Weekend', detail, next };
  return { today, tone: 'on', text: 'Regular trading day', detail, next };
}

// Years to offer in the full-year view, always including the current one even when it is missing.
export function yearChoices(exchange, today) {
  return [...new Set([...Object.keys(exchange.years || {}), today.slice(0, 4)])].sort();
}
