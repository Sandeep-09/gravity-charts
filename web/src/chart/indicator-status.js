// Why an indicator shows nothing, in plain words. One answer for the legend and the pane.
//
// Most of it is worked out here from the definition (`needs`, `intervals`) and the data on hand. An indicator
// that knows better returns `reason`: one of the kinds below, or { kind, text, detail } for its own wording.
// The older `status` string still works: it is a note beside the values, or the reason when nothing is drawn.
import { tfLong } from '../util.js';
import { shownOn, supportsInterval, intervalsText } from './indicator-visibility.js';

export const REASONS = Object.freeze({
  hidden: 'Hidden',
  interval: 'Not on this interval',
  error: 'Could not be calculated',
  loading: 'Loading',
  'needs-trades': 'Needs trades',
  'needs-orders': 'Needs order-by-order data',
  'needs-book': 'Needs the order book',
  history: 'Not enough history',
  unavailable: 'Not available here',
  empty: 'Nothing to show',
});
const say = (kind, text, detail = '') => ({ kind, text: text || REASONS[kind], detail, blocking: true });

const known = new WeakMap();
const some = values => { for (let i = (values?.length || 0) - 1; i >= 0; i--) if (Number.isFinite(values[i])) return true; return false; };
/** A one-row table and nothing else is a message, not a result. */
const noteOf = r => (r.table?.rows?.length === 1 ? String(r.table.rows[0][1] ?? '') : '');
export function isEmptyResult(r) {
  if (!r) return true;
  let empty = known.get(r);
  if (empty === undefined) {
    empty = !(r.shapes?.length || r.profiles?.length || r.optionsProfile?.rows?.length || r.board || r.table?.rows?.length > 1
      || (r.plots || []).some(p => p.visible !== false && some(p.values)) || (r.rows || []).some(x => some(x.values)));
    known.set(r, empty);
  }
  return empty;
}

/** Candles needed before the first value, from `minBars(inputs)` or else the longest length setting. */
function barsNeeded(def, inputs) {
  if (typeof def.minBars === 'function') return def.minBars(inputs);
  let n = 0;
  for (const i of def.inputs || []) if (i.type === 'number' && /period|length|slow/i.test(i.name)) n = Math.max(n, +inputs[i.name] || 0);
  return n;
}

/**
 * facts: { tf, bars, seriesLoading, seriesError, historyLoading, tapeLoading, hasTape, hasVolume, hasOrders, hasBook, hasFootprint() }
 * Returns null when the indicator is drawing and has nothing to add, else { kind, text, detail, blocking }.
 * `blocking` is true when nothing is drawn; a note beside a working indicator is not blocking.
 */
export function indicatorStatus(ind, facts) {
  const def = ind.def, needs = def.needs || [], r = ind.result;
  if (!ind.visible) return say('hidden');
  if (!supportsInterval(def, facts.tf)) return say('interval', `Not available on ${tfLong(facts.tf)}`, intervalsText(def));
  if (!shownOn(ind.tfs, facts.tf)) return say('interval', `Not shown on ${tfLong(facts.tf)}`, 'You can change this in its settings, under Visibility.');
  if (ind.error) return say('error', '', ind.error);
  if (!facts.bars) return facts.seriesError ? say('unavailable', 'Candles could not be loaded', facts.seriesError)
    : facts.seriesLoading ? say('loading', 'Loading candles') : say('empty', 'No candles yet');
  if (!isEmptyResult(r)) return r.status ? { kind: 'note', text: r.status, detail: '', blocking: false } : null;

  const flow = needs.includes('trades') || needs.includes('footprint');
  if (needs.includes('trades') && facts.tapeLoading) return say('loading', 'Loading trades');
  const own = typeof r?.reason === 'string' ? { kind: r.reason } : r?.reason;
  if (own) return say(Object.hasOwn(REASONS, own.kind) ? own.kind : 'empty', own.text, own.detail);
  if (flow && !facts.hasVolume) return say('needs-trades', '', 'This symbol has prices only, with no recorded trades.');
  if (needs.includes('orders') && !facts.hasOrders) return say('needs-orders', '', 'This symbol has no feed of individual orders.');
  const text = r?.status || (r && noteOf(r));
  if (text) return say(/^loading/i.test(text) ? 'loading' : 'unavailable', text);
  if (needs.includes('trades') && !facts.hasTape) return say('needs-trades', '', 'No trades are recorded for these candles.');
  if (needs.includes('footprint') && !facts.hasFootprint()) return say('needs-trades', '', 'No trades are recorded for these candles.');
  if (needs.includes('book') && !facts.hasBook) return say('needs-book', '', 'No order book has arrived for this symbol yet.');
  if (r?.plots?.some(p => p.visible !== false && p.values?.length)) {
    if (facts.historyLoading) return say('loading', 'Loading history');
    const n = barsNeeded(def, ind.inputs);
    if (n > facts.bars) return say('history', '', `It needs ${n} candles and ${facts.bars} are loaded. Scroll back to load more, or use a shorter length.`);
  }
  return say('empty', '', 'Nothing was found in the loaded candles.');
}

/** The same for the built-in order-flow studies, which draw straight from the chart's own data. */
export function studyStatus(study, { visible, tfs, tf, hasVolume }) {
  if (!visible) return say('hidden');
  if (!supportsInterval(study, tf)) return say('interval', `Not available on ${tfLong(tf)}`, intervalsText(study));
  if (!shownOn(tfs, tf)) return say('interval', `Not shown on ${tfLong(tf)}`, 'You can change this in its settings, under Visibility.');
  if (!hasVolume) return say('needs-trades', '', 'This symbol has prices only, with no recorded trades.');
  return null;
}
