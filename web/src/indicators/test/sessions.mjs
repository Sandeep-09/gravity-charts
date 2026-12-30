// Synthetic 1-minute history with real exchange hours, and the chart bars a server would build from it.
import { barTime } from "../../util.js";
import { tradingDayStart } from "../lib/session.js";

const M = 60000, DAY = 86400000;
export const dayNumber = date => Date.parse(date + "T00:00:00Z") / DAY;

/** Minutes for the given trading dates. `minutes(date)` is the session length (default CME: 23 hours). */
export function minuteHistory(dates, symbol, minutes = () => 23 * 60) {
  let seed = 7, price = 28000;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const out = [];
  for (const date of dates) {
    const open = tradingDayStart(dayNumber(date), symbol);
    for (let i = 0; i < minutes(date); i++) {
      const o = price;
      price = Math.round((price + (rnd() - 0.5) * 12) * 4) / 4;
      const h = Math.max(o, price) + 0.25 * Math.floor(rnd() * 8), l = Math.min(o, price) - 0.25 * Math.floor(rnd() * 8);
      const v = 1 + Math.floor(rnd() * 200);
      out.push({ t: open + i * M, o, h, l, c: price, v, bv: v, sv: 0, n: 1 });
    }
  }
  return out;
}

export function aggregate(minutes, tf, symbol) {
  const out = [];
  for (const m of minutes) {
    const t = barTime(m.t, tf, symbol);
    let b = out.at(-1);
    if (!b || b.t !== t) out.push(b = { ...m, t });
    else { b.h = Math.max(b.h, m.h); b.l = Math.min(b.l, m.l); b.c = m.c; b.v += m.v; b.bv += m.bv; b.n += m.n; }
  }
  return out;
}

export const highLow = (minutes, from, to) => {
  const part = minutes.filter(m => m.t >= from && m.t < to);
  return [Math.max(...part.map(m => m.h)), Math.min(...part.map(m => m.l))];
};

/** Stands in for the chart's request cache, answering from `minutes`. */
export function fakeSources(minutes, now, { status } = {}) {
  const urls = [];
  return {
    urls, now: () => now,
    get(key, url) {
      urls.push(url);
      if (status) return { status, value: null };
      const q = Object.fromEntries(new URLSearchParams(url.split("?")[1]));
      const to = q.to == null ? now : +q.to, from = q.from == null ? -Infinity : +q.from;
      const rows = aggregate(minutes.filter(m => m.t >= from && m.t <= to && m.t < now), +q.tf, q.symbol);
      return { status: "ready", value: { bars: q.from == null ? rows.slice(-q.limit) : rows.slice(0, +q.limit) } };
    },
  };
}
