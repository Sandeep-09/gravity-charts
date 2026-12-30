// When the front contract behind a continuous future ends. Scheduled dates only: an exchange holiday can move one by a day.
const MONTHS = 'FGHJKMNQUVXZ', DAY = 86400000;
const utc = (y, m, d) => Date.UTC(y, m, d);
const weekday = t => { const d = new Date(t).getUTCDay(); return d > 0 && d < 6; };
function nthLastBusinessDay(y, m, n) {
  let t = utc(y, m + 1, 0);
  for (;; t -= DAY) if (weekday(t) && --n === 0) return t;
}
const RULES = {
  // equity index futures: the third Friday
  NQ: (y, m) => { const first = new Date(utc(y, m, 1)).getUTCDay(); return utc(y, m, 1 + (5 - first + 7) % 7 + 14); },
  // gold: the third last business day of the month
  GC: (y, m) => nthLastBusinessDay(y, m, 3),
};
const NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateText = t => { const d = new Date(t); return `${d.getUTCDate()} ${NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

/** Midnight UTC of the last trading day, or null when it is not known. */
export function contractExpiry(meta, now = Date.now()) {
  const given = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(meta?.expiry ?? ''));
  if (given) return utc(+given[1], given[2] - 1, +given[3]);
  const code = /^([A-Z0-9]+?)([FGHJKMNQUVXZ])(\d{1,2})$/.exec(String(meta?.symbol ?? ''));
  const rule = code && Object.hasOwn(RULES, code[1]) ? RULES[code[1]] : null;
  if (!rule) return null;
  const thisYear = new Date(now).getUTCFullYear(), size = code[3].length === 1 ? 10 : 100;
  let year = thisYear - thisYear % size + +code[3];
  if (year < thisYear - 1) year += size; else if (year > thisYear + size - 2) year -= size;   // a one-digit year names the nearest decade
  return rule(year, MONTHS.indexOf(code[2]));
}

/** { text, tip, soon } for the legend. `text` is empty until the last ten days. */
export function contractNote(meta, now = Date.now()) {
  const end = contractExpiry(meta, now);
  if (end == null) return { text: '', tip: 'Front contract', soon: false };
  const today = Math.floor(now / DAY) * DAY, days = Math.round((end - today) / DAY);
  const when = days < 0 ? `Expired ${dateText(end)}.` : `Expires ${dateText(end)}, ${days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`}.`;
  return { text: days < 0 ? 'expired' : days === 0 ? 'expires today' : days <= 10 ? `${days}d left` : '', soon: days <= 10,
    tip: `Front contract. ${when} The chart joins one contract to the next, and prices are not adjusted at the join.` };
}
