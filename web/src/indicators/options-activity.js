// Option indicators: what traded. "Bought" and "sold" appear only when the source gives trades with a side.
import { inp } from './lib/common.js';
import { expiryText } from '../ui/options/client.js';
import { CALL, COLOR, DOWN, EXPIRY, graph, money, nothing, onBars, option, PUT, UP, words } from './options-shared.js';

const { cash, short, strikeText } = words;
const NEED = ['optView'], none = v => (v.flow.latest.length ? null : nothing('No option trading seen yet', 'It starts with the second chain of the day, because activity is the change between two chains.'));
const sideNeeded = v => (v.flow.hasSide ? null : nothing('Needs option trades with a side', v.method.reason || 'This source has no buy or sell side.'));
const guard = (v, side) => (side ? sideNeeded(v) : null) || none(v);
const time = (t, tz) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(t);
const run = (rows, pick) => { let sum = 0; return rows.map(b => ({ t: b.t, v: sum += pick(b) })); };
const DAY = 86400000;

export const netFlow = option('netFlow', 'Net Premium', NEED, 'Money spent on calls and on selling puts, less the opposite, added up through the day. Needs option trades with a side.', [EXPIRY(), COLOR()],
  ({ v, bars, inputs }, r) => { const bad = guard(v, true); if (bad) return bad; r.plots.push({ id: 'net', title: 'Net premium', type: 'line', color: inputs.color, width: 1.5, values: onBars(bars, run(v.flow.buckets, b => b.net), x => x.v, DAY / 4) }); return r; });

export const premiumTide = option('premiumTide', 'Call and Put Premium', NEED, 'Premium traded in calls and in puts, added up through the day. It does not say who bought.', [EXPIRY(), CALL(), PUT()],
  ({ v, bars, inputs }, r) => { const bad = guard(v); if (bad) return bad; for (const [id, title] of [['call', 'Call premium'], ['put', 'Put premium']]) r.plots.push({ id, title, type: 'line', color: inputs[id], width: 1.5, values: onBars(bars, run(v.flow.buckets, b => b[id]), x => x.v, DAY / 4) }); r.status = v.flow.kind; return r; });

export const flowByStrike = option('flowByStrike', 'Premium by Strike', NEED, 'Premium traded at each strike today, beside the price scale.', [EXPIRY(), inp.num('width', 'Bar width, %', 18, { min: 5, max: 50, step: 1 }), UP('Calls, or net bought'), DOWN('Puts, or net sold')],
  ({ v, inputs }, r) => { const bad = guard(v); if (bad) return bad; r.board = { kind: 'strikes', width: inputs.width / 100, up: inputs.up, down: inputs.down, rows: v.flow.byStrike.map(x => ({ price: x.strike, value: v.flow.hasSide ? x.net : x.call - x.put })) }; r.status = v.flow.hasSide ? 'Net premium' : 'Call premium less put premium; the side is not known'; return r; }, { overlay: true, map: true });

export const flowByExpiry = option('flowByExpiry', 'Premium by Expiry', NEED, 'Call and put premium traded today for each expiry.', [CALL(), PUT()],
  ({ v, inputs }, r) => { const bad = guard(v); if (bad) return bad; const e = v.flow.byExpiry; return graph(r, { categories: e.map(x => expiryText(x.expiry)), series: [{ type: 'bars', name: 'Calls', points: e.map((x, i) => [i, x.call]), color: inputs.call }, { type: 'bars', name: 'Puts', points: e.map((x, i) => [i, x.put]), color: inputs.put }], format: money(v) }); });

export const optionsVolume = option('optionsVolume', 'Option Volume', NEED, 'Contracts traded today for each expiry, calls against puts.', [CALL(), PUT()],
  ({ v, inputs }, r) => { if (v.totals.callVol == null && v.totals.putVol == null) return nothing('Volume is not given by this source'); const e = v.expiries; r.status = `Puts for each call ${v.totals.putCallVol?.toFixed(2) ?? 'not known'}`; return graph(r, { categories: e.map(x => expiryText(x.id)), series: [{ type: 'bars', name: 'Calls', points: e.map((x, i) => [i, x.callVol]), color: inputs.call }, { type: 'bars', name: 'Puts', points: e.map((x, i) => [i, x.putVol]), color: inputs.put }], format: short }); });

export const flowTape = option('flowTape', 'Option Tape', NEED, 'The latest option activity, newest first. Orders split over exchanges cannot be recognised.', [EXPIRY(), inp.num('least', 'Smallest premium', 10000, { min: 0, step: 1000 }), CALL(), PUT()],
  ({ v, inputs, tz }, r) => {
    const bad = guard(v); if (bad) return bad; const list = v.flow.latest.filter(x => x.premium >= inputs.least).slice(0, 14); if (!list.length) return nothing('Nothing above the smallest premium');
    r.board = { kind: 'grid', labelWidth: 48, columns: ['Contract', 'Size', 'Price', 'Premium', 'Side'], rows: list.map(x => ({ label: time(x.t, tz), cells: [{ text: `${expiryText(x.expiry)} ${strikeText(x.strike)} ${x.right === 'C' ? 'call' : 'put'}`, heat: x.right === 'C' ? x.premium : -x.premium }, { text: short(x.qty) }, { text: x.px.toFixed(2) }, { text: cash(x.premium, v) }, { text: x.side == null ? 'Not known' : x.side > 0 ? 'Bought' : x.side < 0 ? 'Sold' : 'Between' }] })), up: inputs.call, down: inputs.put };
    r.status = v.flow.kind; return r;
  });

export const flowPulse = option('flowPulse', 'Activity Pulse', NEED, 'Call and put premium over the last 15 minutes, hour and four hours.', [EXPIRY(), CALL(), PUT()],
  ({ v, inputs }, r) => { const bad = guard(v); if (bad) return bad; const end = v.asOf, spans = [[15, '15 minutes'], [60, 'hour'], [240, '4 hours']]; r.board = { kind: 'tiles', tiles: spans.flatMap(([m, label]) => { const b = v.flow.buckets.filter(x => x.t > end - m * 60000); return ['call', 'put'].map(k => ({ label: `${k === 'call' ? 'Calls' : 'Puts'}, last ${label}`, value: cash(b.reduce((a, x) => a + x[k], 0), v), color: inputs[k] })); }) }; r.status = v.flow.kind; return r; });

export const flowMarks = option('flowMarks', 'Large Option Trades', NEED, 'Marks the largest option activity on the candle where it was seen.', [EXPIRY(), inp.num('least', 'Smallest premium', 100000, { min: 0, step: 10000 }), CALL(), PUT()],
  ({ v, inputs, bars }, r) => {
    const bad = guard(v); if (bad) return bad; const out = []; for (const x of v.flow.latest) { if (x.premium < inputs.least || x.t < bars[0].t) continue; let i = bars.length - 1; while (i > 0 && bars[i].t > x.t) i--; out.push({ t: bars[i].t, price: x.right === 'C' ? bars[i].h : bars[i].l, size: x.premium, color: x.right === 'C' ? inputs.call : inputs.put }); }
    if (!out.length) return nothing('Nothing above the smallest premium'); r.board = { kind: 'marks', marks: out }; r.status = v.flow.kind; return r;
  }, { overlay: true });

export default [flowByStrike, netFlow, optionsVolume, flowTape, flowPulse, flowByExpiry, premiumTide, flowMarks];
