// Level 3 alerts: which order-book events are worth a message, and their words. Pure: no DOM, storage or network.
// Events are sent again under the same id as they change, so an alert goes out once per id and state.
import { alertsFor } from '../../chart/mbo-tools/model.js';

/** key: [label, unit note, starting value, server tools needed]. The starting values gave about 3 to 35
 * alerts an hour each on one recorded New York morning of NQ, fewer on gold. They are not tuned to NSE symbols. */
export const LEVEL3 = Object.freeze({
  iceberg: { label: 'Icebergs', hint: 'traded, at least', min: 20, tool: 'icebergs', kind: 'iceberg' },
  sweep: { label: 'Sweeps', hint: 'size, at least', min: 50, tool: 'sweeps', kind: 'sweep' },
  large: { label: 'Large orders', hint: 'size, at least', min: 50, tool: 'large', kind: 'large' },
  strong: { label: 'Strong levels', hint: 'size, at least', min: 10, tool: 'strong', kind: 'strong' },
  pull: { label: 'Pulling and stacking', hint: 'in 5 seconds, at least', min: 100, tool: 'alerts' },
  absorb: { label: 'Absorption', hint: 'traded in 30 seconds, at least', min: 20, tool: 'alerts' },
});
export const LEVEL3_IDS = Object.keys(LEVEL3);
const ON_FIRST = ['iceberg', 'large'];
export const MAX_SIZE = 1000000;

/** Saved settings: { on, iceberg: {on, min}, ... }. Everything is off until the user switches it on. */
export function normalizeLevel3(raw) {
  const d = raw && typeof raw === 'object' ? raw : {}, out = { on: d.on === true };
  for (const id of LEVEL3_IDS) {
    const min = Number(d[id]?.min);
    out[id] = { on: typeof d[id]?.on === 'boolean' ? d[id].on : ON_FIRST.includes(id), min: Number.isFinite(min) && min >= 1 && min <= MAX_SIZE ? Math.round(min) : LEVEL3[id].min };
  }
  return out;
}
/** What to ask the server for. */
export function level3Request(s) {
  const kinds = LEVEL3_IDS.filter(id => s[id].on && LEVEL3[id].kind).map(id => LEVEL3[id].kind);
  return { kinds, alerts: s.pull.on || s.absorb.on };
}

const about = e => (e.estimate ? ', estimated' : '');
const side = e => (e.side > 0 ? 'bid' : 'ask');
const n = v => Math.round(v).toLocaleString('en-US');
const STATE = { resting: 'appeared', traded: 'has traded', pulled: 'was pulled' };
const END = { weaker: 'got weaker', gone: 'is gone' };
const SEEN_MAX = 4000, REPEAT_MS = 60000;

/** Follows one symbol. `since` = server time of the start: what happened before it is old news. */
export class Level3Watch {
  constructor(since = 0) { this.since = since; this.seen = new Set(); this.quiet = new Map(); }
  once(key) {
    if (this.seen.has(key)) return false;
    this.seen.add(key); this.trim();
    return true;
  }
  trim() { if (this.seen.size > SEEN_MAX) this.seen = new Set([...this.seen].slice(-SEEN_MAX / 2)); }

  /** → [{ key, type, t, pt, dir, size, text }] */
  events(list, s) {
    const out = [], add = (type, e, key, pt, dir, size, text) => out.push({ key, type, t: e.t2 ?? e.t, pt, dir, size, text });
    for (const e of list || []) {
      if (e.id == null || (e.t2 ?? e.t) < this.since) continue;
      // `possible` is only a hint; a confirmed or likely one is reported when it has traded enough
      if (e.k === 'iceberg' && s.iceberg.on && e.status !== 'possible' && e.size >= s.iceberg.min) {
        if (this.once(`iceberg:${e.id}:${e.status}`)) add('iceberg', e, `iceberg:${e.id}:${e.status}`, e.pt, e.side, e.size, `${e.status} ${side(e)} iceberg, ${n(e.size)} traded${about(e)}`);
      } else if (e.k === 'iceberg' && s.iceberg.on && e.estimate && e.size >= s.iceberg.min) {
        if (this.once(`iceberg:${e.id}`)) add('iceberg', e, `iceberg:${e.id}`, e.pt, e.side, e.size, `possible ${side(e)} iceberg, ${n(e.size)} traded${about(e)}`);
      } else if (e.k === 'sweep' && s.sweep.on && e.size >= s.sweep.min) {
        if (this.once(`sweep:${e.id}`)) add('sweep', e, `sweep:${e.id}`, e.pt2 ?? e.pt, e.side, e.size, `${e.side > 0 ? 'buy' : 'sell'} sweep, ${n(e.size)} across ${e.prices} prices${about(e)}`);
      }
    }
    const wanted = (list || []).filter(e => (e.t2 ?? e.t) >= this.since && ((e.k === 'large' && s.large.on && e.size >= s.large.min) || (e.k === 'strong' && s.strong.on && e.size >= s.strong.min)));
    const r = alertsFor(wanted, this.seen); this.seen = r.seen; this.trim();
    for (const { event: e, state } of r.alerts) {
      const key = `${e.k}:${e.id}:${state}`;
      // one that was already resting when we started is not new
      if ((state === 'resting' || state === 'active') && e.t < this.since) continue;
      if (e.k === 'large') add('large', e, key, e.pt, e.side, e.size, `large ${side(e)}${e.estimate ? ' level' : ' order'} of ${n(e.size)} ${STATE[state] || state}${about(e)}`);
      else if (state === 'active') add('strong', e, key, e.pt, e.side, e.size, `strong ${side(e)} level, ${n(e.size)} in ${n(e.orders)} orders`);
      else if (END[state]) add('strong', e, key, e.pt, -e.side, e.size, `strong ${side(e)} level ${END[state]}`);
    }
    return out;
  }

  /** The once-a-second table of traded, added and pulled size. A window counts only once it is whole. */
  table(d, s) {
    if (!d?.ready || d.t < this.since || !(d.t - d.since > 5000)) return [];
    const out = [], say = (type, sd, pt, dir, size, text) => {
      const id = `${type}:${sd}:${pt}`;
      if (d.t - (this.quiet.get(id) ?? -Infinity) < REPEAT_MS) return;
      this.quiet.set(id, d.t); out.push({ key: `${id}:${d.t}`, type, t: d.t, pt, dir, size, text });
    };
    for (const [id, at] of this.quiet) if (d.t - at > REPEAT_MS) this.quiet.delete(id);
    const est = d.mode === 'estimate' ? ', estimated' : '';
    for (const [name, sd] of [['bid', 1], ['ask', -1]]) for (const [pt, resting, , , traded30, , , added, pulled] of (sd > 0 ? d.b : d.a) || []) {
      if (s.pull.on) {
        if (pulled >= s.pull.min && pulled >= added * 2) say('pull', sd, pt, -sd, pulled, `${n(pulled)} pulled from the ${name}${est}`);
        else if (added >= s.pull.min && added >= pulled * 2) say('stack', sd, pt, sd, added, `${n(added)} stacked on the ${name}${est}`);
      }
      // heavy trading into a price that still has size, while no trade went through it
      const held = d.range && (sd > 0 ? d.range[0] >= pt : d.range[1] <= pt);
      if (s.absorb.on && d.t - d.since > 30000 && traded30 >= s.absorb.min && resting > 0 && held) say('absorb', sd, pt, sd, traded30, `${n(traded30)} absorbed on the ${name}${est}`);
    }
    return out;
  }
}
