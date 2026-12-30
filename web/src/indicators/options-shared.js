// Shared parts of the option indicators. They only read the answers of /api/opt (see ui/options/client.js).
import { emptyResult, inp } from './lib/common.js';
import { cash, EXPIRY_CHOICES, METHOD_CHOICES, methodText, pct, short, sourceText, strikeText } from '../ui/options/client.js';

export const GROUP = 'Options / GEX';
export const EXPIRY = () => inp.select('expiry', 'Expiries', EXPIRY_CHOICES[0], EXPIRY_CHOICES);
export const METHOD = () => inp.select('method', 'Dealer position', METHOD_CHOICES[0], METHOD_CHOICES);
export const UP = (label = 'Positive') => inp.color('up', 'theme:line2', label);
export const DOWN = (label = 'Negative') => inp.color('down', 'theme:line4', label);
export const CALL = () => inp.color('call', 'theme:up', 'Calls');
export const PUT = () => inp.color('put', 'theme:down', 'Puts');
export const COLOR = (label = 'Line', role = 'line1') => inp.color('color', 'theme:' + role, label);

export const METRICS = { 'Gamma (GEX)': 'gex', 'Delta (DEX)': 'dex', 'Vanna (VEX)': 'vex', 'Charm, one day': 'charm' };
export const METRIC = () => inp.select('metric', 'Exposure', 'Gamma (GEX)', Object.keys(METRICS));

const why = (kind, text, detail = '') => { const r = emptyResult(); r.reason = { kind, text, detail }; r.status = text; return r; };
export const nothing = (text, detail) => why('empty', text, detail);
/** The answer is not usable yet: say so in plain words. Null when it is. */
export function notReady(v) {
  if (!v || v.status === 'loading') return why('loading', 'Loading option data');
  if (v.status !== 'ready') return why('unavailable', { off: 'Option data is switched off', unsupported: 'No options for this symbol' }[v.status] || 'Option data is not available', v.message || '');
  return null;
}
export const needsMap = v => (v.ratio ? null : why('unavailable', 'Strikes cannot be placed on this chart', 'There is no chart price for the time of the option chain.'));

/** Wraps a definition: checks the data first, then adds source, age and method to whatever it returns. */
export function option(id, title, needs, description, inputs, compute, extra = {}) {
  const overlay = extra.overlay === true;
  return { id, title, group: GROUP, position: overlay ? 'overlay' : 'pane', needs: ['bars', ...needs], behind: extra.behind === true, description, inputs,
    compute(ctx) {
      const v = needs.includes('optView') ? ctx.optView : ctx.optHistory, bad = notReady(v) || (extra.map ? needsMap(v) : null);
      if (bad) return bad;
      const r = compute({ ...ctx, v, h: ctx.optHistory }, emptyResult());
      const parts = [r.status, extra.method && v.method ? methodText(v.method) : '', v.missing?.greeks && extra.method ? `${v.missing.greeks} of ${v.missing.contracts} contracts have no Greeks and are left out` : '', v.source.standIn ? 'Stand-in: ' + v.source.underlying : '', sourceText(v), v.stale ? 'Old data' : ''].filter(Boolean);
      r.status = parts.join('. ').replace(/\.\. /g, '. ');
      if (overlay && r.board) r.board.note = [v.source.standIn ? `Stand-in: ${v.source.underlying}` : v.source.name, sourceText(v).split('. ').at(-1).replace(/\.$/, ''), extra.method ? (v.method?.used === 'flow' ? 'dealer flow, estimated' : 'open-interest method') : ''].filter(Boolean).join(', ');
      return r;
    } };
}

export const graph = (r, board) => { r.board = { kind: 'graph', ...board }; return r; };
export const money = v => x => cash(x, v);
export const words = { cash, pct, short, strikeText };

/** The named levels, only those that exist. */
export function levelsOf(v, inputs) {
  const l = v.levels, flow = v.method.used === 'flow', out = [];
  const add = (on, price, label, color) => { if (on && price != null) out.push({ price, label: `${label} ${strikeText(price)}`, color }); };
  add(inputs.walls !== false, l.callWall, flow ? 'Most positive gamma' : 'Call wall', inputs.call); add(inputs.walls !== false, l.putWall, flow ? 'Most negative gamma' : 'Put wall', inputs.put);
  add(inputs.pain !== false, l.maxPain, 'Max pain', inputs.accent); add(inputs.flip !== false, l.flip, 'Gamma flip', inputs.accent);
  l.strongest.forEach((s, i) => add(inputs.strongest !== false && i === 0, s.strike, `Strongest, ${pct(s.share * 100, 0)}`, inputs.accent));
  return out;
}
export const LEVEL_INPUTS = () => [inp.bool('walls', 'Call and put walls', true), inp.bool('pain', 'Max pain, first expiry', true), inp.bool('flip', 'Gamma flip', true), inp.bool('strongest', 'Strongest strike', true), CALL(), PUT(), inp.color('accent', 'theme:line1', 'Other levels')];

/** Puts recorded values on the bars. A value is carried forward for `keep` ms and never backward. */
export function onBars(bars, rows, pick, keep) {
  let i = -1;
  return Float64Array.from(bars, (b, k) => { const end = bars[k + 1]?.t ?? b.t + (k ? b.t - bars[k - 1].t : 60000); while (i + 1 < rows.length && rows[i + 1].t < end) i++; const row = rows[i]; if (!row || end - row.t > keep + (end - b.t)) return NaN; return pick(row) ?? NaN; });
}
