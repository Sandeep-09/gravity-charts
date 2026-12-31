// Chart types drawn outside chart.js, with their menu entries and icons.
import { SERIES } from './series.js';
import { REBUILT } from './rebuilt.js';
import { drawTPOType } from './tpo.js';

const DRAW = { ...SERIES, ...REBUILT, tpo: drawTPOType };
/** Draws `type` and returns true when it belongs here. */
export function drawType(ch, ctx, p, a, b, type) {
  const f = Object.hasOwn(DRAW, type) ? DRAW[type] : null;
  if (f && b >= a) f(ch, ctx, p, a, b);
  return !!f;
}

export const EXTRA_TYPES = [
  { sec: 'More candles and bars' }, { id: 'volcandles', label: 'Volume Candles' }, { id: 'highlow', label: 'High-low' }, { id: 'columns', label: 'Columns' }, { id: 'hidden', label: 'Hidden Bars' },
  { sec: 'More lines and areas' }, { id: 'linemarkers', label: 'Line with Markers' }, { id: 'stepline', label: 'Step Line' }, { id: 'hlcarea', label: 'HLC Area' }, { id: 'baseline', label: 'Baseline' },
  { sec: 'Price only' }, { id: 'linebreak', label: 'Line Break' }, { id: 'kagi', label: 'Kagi' }, { id: 'pnf', label: 'Point and Figure' }, { id: 'tpo', label: 'TPO' },
];
const U = 'var(--up)', D = 'var(--down)';
const svg = body => `<svg width="22" height="14" viewBox="0 0 22 14" fill="none" stroke-width="1.4">${body}</svg>`;
export const EXTRA_TYPE_ICONS = {
  volcandles: svg(`<path d="M3 2v10M10 1v11M18 2v9" stroke="${D}" stroke-width=".6"/><path d="M2 4h2v5H2zM15 3h6v5h-6z" fill="${D}"/><path d="M7.5 3h5v7h-5z" fill="${U}"/>`),
  highlow: svg(`<path d="M2 4h3v7H2zM12 3h3v6h-3z" fill="${D}"/><path d="M7 2h3v7H7zM17 1h3v7h-3z" fill="${U}"/>`),
  columns: svg(`<path d="M2 7h3v7H2zM12 6h3v8h-3z" fill="${D}"/><path d="M7 4h3v10H7zM17 2h3v12h-3z" fill="${U}"/>`),
  hidden: svg(`<path d="M2 7h18" stroke="${D}" stroke-dasharray="2 2"/>`),
  linemarkers: svg(`<path d="M2 11l6-5 5 3 7-7" stroke="${U}"/><g fill="${U}"><circle cx="2" cy="11" r="1.6"/><circle cx="8" cy="6" r="1.6"/><circle cx="13" cy="9" r="1.6"/><circle cx="20" cy="2" r="1.6"/></g>`),
  stepline: svg(`<path d="M1 11h5V6h5v3h5V3h5" stroke="${U}"/>`),
  hlcarea: svg(`<path d="M1 7l6-4 6 3 8-5v7l-8 4-6-2-6 4z" fill="${U}" opacity=".3"/><path d="M1 10l6-4 6 3 8-5" stroke="${U}"/>`),
  baseline: svg(`<path d="M1 7l5-5 5 5" stroke="${U}"/><path d="M11 7l5 5 5-5" stroke="${D}"/><path d="M1 7h20" stroke="${D}" stroke-width=".6" stroke-dasharray="2 2"/>`),
  linebreak: svg(`<path d="M2 9h4v4H2zM6 5h4v4H6zM10 1h4v4h-4z" fill="${U}"/><path d="M14 5h4v7h-4z" fill="${D}"/>`),
  kagi: svg(`<path d="M3 13V3h6v7" stroke="${U}" stroke-width="2"/><path d="M9 10h6V5h5v8" stroke="${D}"/>`),
  pnf: svg(`<path d="M3 8l4 4M7 8l-4 4M3 2l4 4M7 2L3 6" stroke="${U}"/><circle cx="14" cy="4" r="2.2" stroke="${D}"/><circle cx="14" cy="10" r="2.2" stroke="${D}"/>`),
  tpo: svg(`<path d="M2 1h4v2H2zM2 10h6v2H2z" fill="${D}"/><path d="M2 4h9v2H2zM2 7h15v2H2z" fill="${U}"/>`),
};
