// Chart settings as data: where each value lives, its default, and its words for the search.
// scope 'chart' belongs to one chart; scope 'app' to every chart. `off` tells why a setting has no effect right now.
import { LOCAL_TZ, tzLabel } from '../../util.js';
import { GRID_MODES, gridMode, setGridMode } from '../layouts/context-menu.js';
import { hoursBlocked } from '../layouts/hours.js';

export const TABS = [['appearance', 'Appearance'], ['scales', 'Scales'], ['hours', 'Trading hours'], ['screen', 'On screen'], ['indicators', 'Indicators']];
const flag = (key, def) => ({ type: 'toggle', scope: 'chart', def, get: ({ ch }) => def ? ch.s[key] !== false : ch.s[key] === true, set: ({ ch }, v) => ch.setOpt(key, v) });
const hides = key => ({ type: 'toggle', scope: 'chart', def: true, get: ({ ch }) => ch.s[key] !== true, set: ({ ch }, v) => ch.setOpt(key, !v) });

export const settings = zones => [
  { id: 'theme', tab: 'appearance', label: 'Theme', words: 'dark light colour color', type: 'select', scope: 'app', def: 'dark', options: [['dark', 'Dark'], ['light', 'Light']], get: ({ app }) => app.state.theme, set: ({ app }, v) => app.setTheme(v) },
  { id: 'colors', tab: 'appearance', label: 'Block and statistics colors', words: 'colour palette footprint', type: 'select', scope: 'app', def: 'gocharting', options: [['gocharting', 'GoCharting colors'], ['previous', 'Previous colors']], get: ({ app }) => app.state.colorPreset, set: ({ app }, v) => app.setColorPreset(v) },
  { id: 'grid', tab: 'appearance', label: 'Grid lines', words: 'horizontal vertical', type: 'select', scope: 'chart', def: 'none', options: GRID_MODES, get: ({ ch }) => gridMode(ch.s), set: ({ ch }, v) => setGridMode(ch, v) },
  { id: 'volume', tab: 'appearance', label: 'Volume bars', words: 'histogram', ...flag('volume', true) },
  { id: 'lastLine', tab: 'appearance', label: 'Last price line', words: 'current dotted', ...flag('lastLine', true) },
  { id: 'light', tab: 'appearance', label: 'Light mode for slow computers', hint: 'Redraws live data 4 times a second, uses normal picture sharpness and stops animations.', words: 'performance fast speed lag battery', type: 'toggle', scope: 'app', def: false, get: ({ app }) => !!app.state.lightMode, set: ({ app }, v) => app.setLightMode(v) },

  { id: 'auto', tab: 'scales', label: 'Fit price scale to the candles', words: 'auto autoscale', type: 'toggle', scope: 'chart', def: true, get: ({ ch }) => ch.panes[0]?.auto !== false, set: ({ ch }, v) => { if (v) ch.resetPrice(); else if (ch.panes[0]) ch.panes[0].auto = false; ch.emit('settings'); } },
  { id: 'log', tab: 'scales', label: 'Logarithmic scale', words: 'log percent', ...flag('log', false) },
  { id: 'axisSpacing', tab: 'scales', label: 'Price labels', words: 'axis density spacing', type: 'select', scope: 'chart', def: 'normal', options: [['dense', 'More'], ['normal', 'Normal'], ['wide', 'Fewer']], get: ({ ch }) => ch.s.axisSpacing || 'normal', set: ({ ch }, v) => ch.setOpt('axisSpacing', v) },
  { id: 'countdown', tab: 'scales', label: 'Time left in the candle', words: 'countdown timer', ...flag('countdown', true) },

  { id: 'session', tab: 'hours', label: 'Candles', hint: 'Regular hours are 9:30–16:00 New York for NQ and 8:20–13:30 for GC. Indicators then use only the candles shown.', words: 'rth eth extended overnight session', type: 'select', scope: 'chart', def: 'eth', options: [['eth', 'Full session (ETH)'], ['rth', 'Regular hours only (RTH)']], off: ({ ch }) => hoursBlocked(ch.s.root, ch.s.tf), get: ({ ch }) => ch.s.hours || 'eth', set: ({ ch }, v) => ch.setHours(v) },
  { id: 'shade', tab: 'hours', label: 'Shade the time outside regular hours', words: 'overnight background', off: ({ ch }) => hoursBlocked(ch.s.root, ch.s.tf), ...flag('shadeEth', false) },
  { id: 'breaks', tab: 'hours', label: 'Session break lines', words: 'separator day', ...flag('sessionBreaks', true) },
  { id: 'tz', tab: 'hours', label: 'Time zone', words: 'clock utc', type: 'select', scope: 'app', def: 'local', options: zones.map(([id, name]) => [id, id === 'UTC' ? 'UTC' : `${name}, ${tzLabel(id === 'local' ? LOCAL_TZ : id)}`]), get: ({ app }) => app.state.tz, set: ({ app }, v) => app.setTz(v) },

  { id: 'legend', tab: 'screen', label: 'Legend', words: 'title values ohlc', ...hides('hideLegend') },
  { id: 'nav', tab: 'screen', label: 'Zoom and scroll buttons', words: 'navigation toolbar', ...hides('hideNav') },
  { id: 'axisButtons', tab: 'screen', label: 'Buttons on the price axis', words: 'auto log', ...hides('hideAxisButtons') },
  { id: 'cursor', tab: 'screen', label: 'Pointer', words: 'crosshair dot arrow cursor', type: 'select', scope: 'app', def: 'crosshair', options: [['crosshair', 'Crosshair'], ['dot', 'Dot'], ['default', 'Arrow']], get: ({ app }) => app.crosshairMode || 'crosshair', set: ({ app }, v) => { app.crosshairMode = app.state.crosshairMode = v; app.save(); app.renderDrawbar(); app.applyCursor(); } },
  { id: 'syncCrosshair', tab: 'screen', label: 'Same crosshair on every chart', words: 'sync', type: 'toggle', scope: 'app', def: true, get: ({ app }) => app.state.syncCrosshair !== false, set: ({ app }, v) => { app.state.syncCrosshair = v; app.save(); } },
];

export function findSettings(list, query) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean), tabName = Object.fromEntries(TABS);
  return list.filter(s => { const text = [s.label, s.hint, s.words, tabName[s.tab], ...(s.options || []).map(o => o[1])].join(' ').toLowerCase(); return words.every(w => text.includes(w)); });
}
// A chart setting goes to every given chart; the active chart comes first.
export function change(s, app, charts, value) { for (const ch of s.scope === 'app' ? charts.slice(0, 1) : charts) if (s.get({ app, ch }) !== value) s.set({ app, ch }, value); }
export function reset(list, app, charts) { for (const s of list) change(s, app, charts, s.def); }
