// Go to a date, show a date range, keep charts at the same time. The older candles load page by page, so a goal is
// applied again after every page until it is reached or the user moves the chart.
import { DAY, sessionStart, tzOffset, clamp } from '../../util.js';

export const RANGES = [
  { id: '1D', label: '1D', tip: 'Last session, 5-minute candles', tf: 300 },
  { id: '5D', label: '5D', tip: 'Last 7 days, 15-minute candles', tf: 900 },
  { id: '1M', label: '1M', tip: 'Last month, 1-hour candles', tf: 3600, months: 1 },
  { id: '3M', label: '3M', tip: 'Last 3 months, 4-hour candles', tf: 14400, months: 3 },
  { id: '1Y', label: '1Y', tip: 'Last year, daily candles', tf: 86400, months: 12 },
];
export function rangeStart(id, last, root) {
  const r = RANGES.find(x => x.id === id); if (!r) return null;
  if (r.id === '1D') return sessionStart(last, root);
  if (r.id === '5D') return sessionStart(last - 7 * DAY, root);
  const d = new Date(last), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - r.months);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); // 31 March → 28 February
  return d.getTime();
}
// "2026-10-23T09:30" as read on a clock in tz → epoch ms; null when it is not a date
export function zonedTime(text, tz) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d))?/.exec(text || ''); if (!m) return null;
  const wall = Date.UTC(+m[1], m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
  if (!Number.isFinite(wall)) return null;
  const first = wall - tzOffset(tz, wall);
  return wall - tzOffset(tz, first);
}
export function zonedText(t, tz) { return new Date(t + tzOffset(tz, t)).toISOString().slice(0, 16); }

// Chart.ro is the number of empty bars right of the last candle.
export const centreOffset = (index, count, plotW, spacing) => index - (count - 1) + plotW / spacing / 2;
export const edgeOffset = (index, count) => index - count;
export const fitSpacing = (count, plotW, margin = 5) => clamp(plotW / (count + margin), 1, 420);

const MAX_PAGES = 40, PAGE = 2500;
function apply(ch, goal) {
  const n = ch.bars.length;
  if (goal.kind === 'date') ch.ro = centreOffset(ch.idxAtTime(goal.t), n, ch.plotW, ch.spacing);
  else if (goal.kind === 'edge') ch.ro = edgeOffset(ch.idxAtTime(goal.t), n);
  else { ch.spacing = ch.s.spacing = fitSpacing(n - Math.max(0, ch.idxAtTime(goal.t)), ch.plotW); ch.ro = 5; ch.emit('settings'); }
  ch.clampView(); ch.invalidate();
}
// goal: { kind: 'date' | 'edge' | 'range', t }. onDone(reached) runs once, and not when the goal is dropped.
export function goTo(ch, goal, onDone = () => {}) {
  stopGoal(ch);
  const run = ch._goal = { root: ch.s.root, tf: ch.s.tf, pages: 0, seen: null, timer: 0 };
  const tick = () => {
    if (ch._goal !== run || ch.s.root !== run.root || ch.s.tf !== run.tf || !ch.el.isConnected) return;
    const series = ch.series, first = series?.ready ? series.bars[0]?.t : null;
    if (first != null && !series.buffer && ch.ro != null && ch.bars.length) {
      const reached = first <= goal.t, end = !reached && !series.hasMore && !series.loadingMore;
      if (first !== run.seen) { run.seen = first; run.pages++; apply(ch, goal); }
      if (reached || end || run.pages > MAX_PAGES) { ch._goal = null; return onDone(reached); }
      series.loadMore(PAGE);
    }
    run.timer = setTimeout(tick, 120);
  };
  tick();
}
export function stopGoal(ch) { if (ch._goal) { clearTimeout(ch._goal.timer); ch._goal = null; } }

export function showRange(ch, id, onDone) {
  const r = RANGES.find(x => x.id === id), last = ch.series?.bars.at(-1)?.t ?? Date.now();
  if (ch.s.tf !== r.tf) ch.setTf(r.tf);
  goTo(ch, { kind: 'range', t: rangeStart(id, last, ch.s.root) }, onDone);
}
