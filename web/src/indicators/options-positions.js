// Option indicators: exposure by strike, levels and expected move.
import { inp } from './lib/common.js';
import { expiryText } from '../ui/options/client.js';
import { CALL, COLOR, DOWN, EXPIRY, graph, LEVEL_INPUTS, levelsOf, METHOD, METRIC, METRICS, money, nothing, onBars, option, PUT, UP, words } from './options-shared.js';

const { cash, pct, short, strikeText } = words;
const WINDOW = (d = 10) => inp.num('window', 'Strikes within, %', d, { min: 1, max: 50, step: 1 });
const WIDTH = (d = 22) => inp.num('width', 'Bar width, %', d, { min: 5, max: 50, step: 1 });
const around = (v, n) => v.rows.filter(r => Math.abs(r.strike / (v.chartSpot ?? v.spot) - 1) <= n / 100);
const spotMark = v => ({ x: v.chartSpot ?? v.spot, label: 'Price' });

const strikes = (r, v, inputs, rows, value) => { const list = rows.map(x => ({ price: x.strike, value: value(x) })).filter(x => x.value != null); if (!list.length) return nothing('No values for these strikes'); r.board = { kind: 'strikes', rows: list, width: inputs.width / 100, up: inputs.up ?? inputs.call, down: inputs.down ?? inputs.put, opacity: inputs.opacity }; return r; };

export const gexProfile = option('gexProfile', 'GEX Profile', ['optView'], 'Dealer gamma exposure at each strike, beside the price scale, with the main levels.',
  [METHOD(), EXPIRY(), WINDOW(), WIDTH(), UP(), DOWN(), ...LEVEL_INPUTS()],
  ({ v, inputs }, r) => { r = strikes(r, v, inputs, around(v, inputs.window), x => x.gex); if (r.board) { r.board.levels = levelsOf(v, inputs); r.status = `Net gamma ${cash(v.totals.gex, v)} for a 1% move`; } return r; }, { overlay: true, map: true, method: true });

export const strikeLanes = option('strikeLanes', 'Strike Levels', ['optView'], 'Only the main option levels, as lines on the chart.', [METHOD(), EXPIRY(), ...LEVEL_INPUTS()],
  ({ v, inputs }, r) => { const levels = levelsOf(v, inputs); if (!levels.length) return nothing('No levels to show'); r.board = { kind: 'levels', levels }; return r; }, { overlay: true, map: true, method: true });

export const strikeMatrix = option('strikeMatrix', 'Strike and Expiry Grid', ['optView'], 'Gamma exposure, open interest or volume by strike and expiry.', [inp.select('show', 'Show', 'Gamma', ['Gamma', 'Open interest', 'Volume']), METHOD(), UP(), DOWN()],
  ({ v, inputs }, r) => {
    const g = v.grid, data = { Gamma: g.gex, 'Open interest': g.oi, Volume: g.vol }[inputs.show], f = inputs.show === 'Gamma' ? money(v) : short;
    if (!data.some(c => c.some(x => x != null))) return nothing(`${inputs.show} is not given by this source`);
    const spot = v.chartSpot ?? v.spot, near = g.strikes.reduce((a, b) => (Math.abs(b - spot) < Math.abs(a - spot) ? b : a), Infinity);
    r.board = { kind: 'grid', columns: g.expiries.map(expiryText), rows: g.strikes.map((k, y) => ({ label: strikeText(k), strong: k === near, cells: data.map(c => ({ text: c[y] == null ? '—' : f(c[y]), heat: c[y] })) })), up: inputs.up, down: inputs.down };
    return r;
  }, { method: true });

export const gexCurve = option('gexCurve', 'Gamma at Other Prices', ['optView'], 'How total gamma exposure would change if price moved now and volatility stayed the same. Where it crosses zero is the flip.', [METHOD(), EXPIRY(), COLOR()],
  ({ v, inputs }, r) => (v.curve.points.length ? graph(r, { series: [{ type: 'line', points: v.curve.points, color: inputs.color }], marks: [spotMark(v), { x: v.levels.flip, label: 'Flip' }], format: money(v), xFormat: strikeText }) : nothing('Not available for this chain', v.curve.reason)), { method: true });

export const greekExposure = option('greekExposure', 'Greek Exposure', ['optView'], 'Gamma, delta, vanna or charm exposure for each strike or expiry.', [METRIC(), inp.select('by', 'Split by', 'Strike', ['Strike', 'Expiry']), METHOD(), EXPIRY(), WINDOW(), UP(), DOWN()],
  ({ v, inputs }, r) => {
    const k = METRICS[inputs.metric], format = money(v), s = points => [{ type: 'bars', points, color: inputs.up, down: inputs.down }];
    if (v.totals[k] == null) return nothing('This exposure cannot be worked out', 'The source gives no volatility for these contracts.');
    r.status = `${inputs.metric} ${cash(v.totals[k], v)}`;
    if (inputs.by === 'Expiry') { const list = v.expiries.filter(e => v.chosen.includes(e.id)); return graph(r, { categories: list.map(e => expiryText(e.id)), series: s(list.map((e, i) => [i, e[k]])), format }); }
    return graph(r, { series: s(around(v, inputs.window).map(x => [x.strike, x[k]])), marks: [spotMark(v)], format, xFormat: strikeText });
  }, { method: true });

export const strikeBreakdown = option('strikeBreakdown', 'Open Interest and Volume by Strike', ['optView'], 'Calls and puts at each strike.', [inp.select('show', 'Show', 'Open interest', ['Open interest', 'Volume']), EXPIRY(), WINDOW(), CALL(), PUT()],
  ({ v, inputs }, r) => { const k = inputs.show === 'Volume' ? 'Vol' : 'Oi', rows = around(v, inputs.window), of = s => rows.map(x => [x.strike, x[s + k]]); if (v.totals['call' + k] == null && v.totals['put' + k] == null) return nothing(`${inputs.show} is not given by this source`); r.status = `Puts for each call ${v.totals[k === 'Vol' ? 'putCallVol' : 'putCallOi']?.toFixed(2) ?? 'not known'}`; return graph(r, { series: [{ type: 'bars', name: 'Calls', points: of('call'), color: inputs.call }, { type: 'bars', name: 'Puts', points: of('put'), color: inputs.put }], marks: [spotMark(v)], format: short, xFormat: strikeText }); });

export const expectedMove = option('expectedMove', 'Expected Move', ['optView'], 'The range the first expiry prices in: 85% of the at-the-money straddle. It is drawn from the last price.', [EXPIRY(), inp.bool('cone', 'Show the widening range', true), COLOR('Range')],
  ({ v, inputs, bars }, r) => {
    const e = v.expiries.find(x => v.chosen.includes(x.id)), m = v.move, mid = v.chartSpot; if (!m) return nothing('No expected move', 'The source gives no quotes or volatility at the money.');
    const levels = [mid + m.value, mid - m.value].map((price, i) => ({ price, label: `${i ? 'Low' : 'High'} ${strikeText(+price.toFixed(2))}, ${expiryText(e.id)}`, color: inputs.color }));
    r.board = inputs.cone ? { kind: 'cone', t: Math.max(bars[0].t, Math.min(v.asOf, bars.at(-1).t)), end: e.expiryMs, mid, low: mid - m.value, high: mid + m.value, color: inputs.color, levels } : { kind: 'levels', levels };
    r.status = `±${strikeText(+m.value.toFixed(2))} (${pct(m.percent, 2)}) by ${expiryText(e.id)}. ${m.method}`; return r;
  }, { overlay: true, map: true });

export const oddsCloud = option('oddsCloud', 'Price Odds', ['optView'], 'Where options price the market to be at the first expiry, from at-the-money volatility only. The curve ignores skew.', [EXPIRY(), WIDTH(18), COLOR('Curve', 'line5')],
  ({ v, inputs }, r) => {
    const e = v.expiries.find(x => v.chosen.includes(x.id)), sd = e?.move?.oneSigma; if (!sd) return nothing('No volatility at the money');
    const S = v.chartSpot, s = sd / S, points = Array.from({ length: 61 }, (_, i) => { const z = -3 + i / 10; const p = S * Math.exp(s * z - s * s / 2); return [p, Math.exp(-z * z / 2) / p]; }), at = z => S * Math.exp(s * z - s * s / 2);
    r.board = { kind: 'cloud', points, width: inputs.width / 100, color: inputs.color, levels: [[1, '68% high'], [-1, '68% low'], [1.96, '95% high'], [-1.96, '95% low']].map(([z, label]) => ({ price: at(z), label: `${label} ${strikeText(+at(z).toFixed(2))}`, color: inputs.color })) };
    r.status = `For ${expiryText(e.id)}`; return r;
  }, { overlay: true, map: true });

export const dealerPositioning = option('dealerPositioning', 'Dealer Position Summary', ['optView'], 'What dealers would trade after a 1% move under the chosen method.', [METHOD(), EXPIRY(), UP(), DOWN()],
  ({ v, inputs }, r) => {
    const g = v.totals.gex; if (g == null) return nothing('No gamma for this chain'); const l = v.levels;
    r.board = { kind: 'tiles', tiles: [{ label: 'Net gamma, 1% move', value: cash(g, v), note: v.method.used === 'flow' ? 'Estimated dealer flow' : 'Open-interest method', color: g > 0 ? inputs.up : inputs.down }, { label: 'If the method is right, dealers', value: g > 0 ? 'Trade against moves' : 'Trade with moves', note: g > 0 ? 'Tends to calm price' : 'Tends to stretch moves' }, { label: 'Gamma flip', value: strikeText(l.flip && +l.flip.toFixed(2)), note: v.curve.reason || '' }, { label: 'From open interest', value: pct((v.method.fallbackShare ?? 1) * 100, 0), note: v.method.reason || 'The rest comes from trades' }] }; return r;
  }, { method: true });

const COLUMN = { gex: 1, dex: 2, vex: 3, charm: 4 }, HOUR = 3600000;
export const optionsHeatmap = option('optionsHeatmap', 'Exposure Heatmap', ['optHistory'], 'Exposure by strike over time, behind the candles. It is recorded only while option data is loaded, so gaps are normal.', [METRIC(), inp.num('opacity', 'Opacity, %', 45, { min: 5, max: 90, step: 5 }), inp.bool('flip', 'Gamma flip line', true), UP(), DOWN()],
  ({ h, inputs }, r) => {
    const k = COLUMN[METRICS[inputs.metric]], method = h.columns.at(-1)?.method, columns = h.columns.filter(c => c.method === method).map(c => ({ t: c.t, rows: c.rows.map(x => [x[0], x[k]]) })), all = columns.flatMap(c => c.rows.map(x => Math.abs(x[1] ?? 0))).sort((a, b) => a - b);
    if (!all.some(Boolean)) return nothing('No exposure is recorded yet');
    r.board = { kind: 'heat', columns, max: all[Math.floor(all.length * 0.98)] || all.at(-1), opacity: inputs.opacity / 100, up: inputs.up, down: inputs.down, line: inputs.flip ? h.columns.filter(c => c.flip != null && c.method === method).map(c => [c.t, c.flip]) : [] };
    r.status = `${inputs.metric}, ${method === 'flow' ? 'estimated dealer flow' : 'open-interest method'}`; return r;
  }, { overlay: true, behind: true });
const plot = (r, id, title, values, color, type = 'line', extra = {}) => { r.plots.push({ id, title, type, color, width: 1.5, values, ...extra }); return r; };
const recorded = r => (r.plots.some(p => p.values.some(Number.isFinite)) ? r : nothing('Nothing is recorded for these candles yet'));

export const spotExposures = option('spotExposures', 'Exposure Through the Day', ['optHistory'], 'Total exposure at each recorded time.', [METRIC(), UP(), DOWN()],
  ({ h, bars, inputs }, r) => { const values = onBars(bars, h.columns, c => c[METRICS[inputs.metric]], HOUR / 2); plot(r, 'exposure', inputs.metric, values, inputs.up, 'histogram', { colors: Array.from(values, x => (x < 0 ? inputs.down : inputs.up)) }); r.status = h.columns.at(-1)?.method === 'flow' ? 'Estimated dealer flow' : 'Open-interest method'; return recorded(r); });

export const exposureHistory = option('exposureHistory', 'Exposure by Day', ['optHistory'], 'The last recorded net gamma exposure of each day.', [UP(), DOWN()],
  ({ h, inputs }, r) => { const d = h.days.filter(x => x.gex != null).slice(-60); return d.length ? graph(r, { categories: d.map(x => expiryText(x.date)), series: [{ type: 'bars', points: d.map((x, i) => [i, x.gex]), color: inputs.up, down: inputs.down }], format: money(h) }) : nothing('No day is recorded yet'); });

export default [gexProfile, optionsHeatmap, gexCurve, expectedMove, greekExposure, strikeLanes, spotExposures, exposureHistory, dealerPositioning, oddsCloud, strikeBreakdown, strikeMatrix];
