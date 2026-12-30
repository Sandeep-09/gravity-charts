import { isDhanSymbol } from '../util.js';
import { isColorInput, resolveInputColors } from './theme-roles.js';
import { chosenColors, mergeInputs } from './indicator-inputs.js';
import { shownOn } from './indicator-visibility.js';
// Built-in order-flow studies. They render inside the chart engine (footprint, heatmap, profiles, bubbles, CVD pane)
// but are listed in the Indicators dialog and the legend like any indicator. State lives in the chart settings:
//   s[flag]            on/off (the same flags the Options menu and ticker icons toggle)
//   s.studyInputs[id]  settings, merged over the defaults below
//   s.studyHidden[id]  hidden via the legend eye
//   s.studyTfs[id]     the intervals it shows on (absent = all)
const num = (name, label, def, min, max, step, group) => ({ name, label, type: 'number', default: def, min, max, step, group });
const bool = (name, label, def, group) => ({ name, label, type: 'boolean', default: def, group });
const sel = (name, label, def, options, group) => ({ name, label, type: 'select', default: def, options, group });

export const STUDIES = [
  {
    id: 'footprint', flag: 'type:footprint', title: 'Volume Footprint', position: 'overlay',
    desc: 'Bid × ask volume at every price inside each bar. Profile retains outward histograms; Full blocks fills each whole price row using Bid × Ask cross-side extrema and interpolated RGB/opacity (independent of the viewport), with diagonal imbalances, the bar POC, value area and delta/volume under the bar. Auto candles shows candlesticks when zoomed out and readable footprints when zoomed in. Always footprint retains compact coloured cells at wider views.',
    inputs: [sel('style', 'Footprint style', 'Profile', ['Profile', 'Full blocks']), sel('mode', 'Display', 'Bid x Ask', ['Bid x Ask', 'Delta', 'Volume']), sel('zoomBehavior', 'Zoom behavior', 'Auto candles', ['Auto candles', 'Always footprint']), num('rowTicks', 'Price row size (ticks, 0 = auto)', 0, 0, 1000, 1), num('va', 'Value area %', 70, 1, 100, 1), num('imbRatio', 'Imbalance ratio', 3, 1.5, 10, 0.5), num('imbMin', 'Imbalance min volume', 2, 1, 500, 1),
      bool('showPoc', 'Show POC', true), bool('showVA', 'Show value area', true), bool('showFooter', 'Delta / volume rows', true)],
  },
  {
    id: 'heatmap', flag: 'heat', title: 'Order Book Heatmap', position: 'overlay',
    desc: 'Resting liquidity from the L3 book drawn behind the candles, one column per interval, with the best bid and ask lines.',
    inputs: [num('sensitivity', 'Sensitivity', 1, 0.25, 4, 0.25), num('opacity', 'Opacity', 0.7, 0.1, 1, 0.05), bool('bestLines', 'Best bid / ask lines', true)],
  },
  {
    id: 'svp', flag: 'svp', title: 'Session Volume Profile', position: 'overlay', intervals: { max: 14400 },
    desc: 'Full recorded-session volume at price for the right-most visible bar (18:00 ET roll), with POC, VAH and VAL. Intraday charts only.',
    inputs: [num('va', 'Value area %', 70, 10, 99, 1), num('width', 'Width % of pane', 25, 5, 60, 1), sel('side', 'Side', 'Right', ['Right', 'Left']),
      bool('showPoc', 'POC line', true), bool('showVA', 'VAH / VAL lines', true), bool('rthOnly', 'RTH only', false)],
  },
  {
    id: 'lvn', flag: 'lvn', title: 'Session LVN Zones', position: 'overlay', intervals: { max: 14400 },
    desc: 'Today’s LVNs with the MotiveWave LVN Zones rules: from 30 min after the 18:00 ET open, the session profile is scanned every 5 min and a valley seen in 3 scans in a row is locked (not while price is inside it). Locked zones never move. Drawn from the bar where each was locked. NQ and GC, intraday charts.',
    inputs: [num('opacity', 'Zone opacity', .12, .03, .4, .01, 'Display'), bool('showLabels', 'Price range labels', true, 'Display')],
  },
  {
    id: 'vvp', flag: 'vvp', title: 'Visible Range Volume Profile', position: 'overlay',
    desc: 'Volume at price for the bars on screen. Updates as you pan and zoom.',
    inputs: [num('va', 'Value area %', 70, 10, 99, 1), num('width', 'Width % of pane', 25, 5, 60, 1), sel('side', 'Side', 'Left', ['Left', 'Right']),
      bool('showPoc', 'POC line', true), bool('showVA', 'VAH / VAL lines', true)],
  },
  {
    id: 'dsp', flag: 'dsp', title: 'Developing Session Profile', position: 'overlay',
    desc: 'How the session POC, VAH and VAL developed bar by bar through each session.',
    inputs: [num('va', 'Value area %', 70, 10, 99, 1), bool('showVA', 'VAH / VAL', true)],
  },
  {
    id: 'dprof', flag: 'dprof', title: 'Delta Profile', position: 'overlay',
    desc: 'Buy minus sell volume at every price, for the session or the visible range. Copper bars are net buying, grey net selling.',
    inputs: [sel('range', 'Range', 'Session', ['Session', 'Visible range']), num('width', 'Width % of pane', 18, 5, 50, 1)],
  },
  {
    id: 'obprof', flag: 'obprof', title: 'Order Book Profile', position: 'overlay',
    desc: 'Live resting bid and ask size per price from the book stream, drawn at the right edge of the chart.',
    inputs: [num('width', 'Width % of pane', 16, 5, 50, 1), num('depth', 'Levels per side', 60, 10, 100, 5)],
  },
  {
    id: 'bubbles', flag: 'bubbles', title: 'Big Trade Bubbles', position: 'overlay',
    desc: 'Aggressive orders merged with the MotiveWave rules (same aggressor id, then same side and price within 100 ms). Size is per symbol: NQ 50, GC 30 by default.',
    inputs: [{ ...num('min', 'Min size (this symbol)', 50, 1, 5000, 1), perSymbol: true }, num('scale', 'Bubble scale', 1, 0.3, 3, 0.1)],
  },
  {
    id: 'cvd', flag: 'cvd', title: 'CVD Pane (live, session)', position: 'pane',
    desc: 'Built-in cumulative volume delta candles, reset at each 18:00 ET session and updated on every trade. For other anchors or a line style, use "Cumulative Volume Delta" from the library below.',
    inputs: [sel('style', 'Style', 'Candles', ['Candles', 'Line'])],
  },
];
export const STUDY = Object.fromEntries(STUDIES.map(s => [s.id, s]));
export const studyDefaults = (id, root) => ({
  ...Object.fromEntries((STUDY[id].inputs || []).map(i => [i.name, i.default])),
  ...(id === 'footprint' && root === 'NIFTY' ? { rowTicks: 25 } : {}),
});

export function studyOn(s, id) {
  const st = STUDY[id];
  if (st.flag === 'type:footprint') return s.type === 'footprint';
  return !!s[st.flag];
}
export function studyVisible(s, id) { return studyOn(s, id) && !(s.studyHidden && s.studyHidden[id]) && shownOn(s.studyTfs?.[id], s.tf); }
/** Settings as the dialog edits them: `own` holds the colours the user chose (indicator-inputs.js). */
export function studySettings(s, id) {
  const saved = (s.studyInputs || {})[id], own = chosenColors(STUDY[id], saved);
  return { inputs: mergeInputs(STUDY[id], studyDefaults(id, s.root), saved, own), own };
}
/** Settings as the drawing code reads them, with colours concrete for the active theme. */
export function studyInputs(s, id) {
  if (!hasColors(STUDY[id])) return { ...studyDefaults(id, s.root), ...((s.studyInputs || {})[id] || {}) };
  return resolveInputColors(STUDY[id], studySettings(s, id).inputs);
}
const hasColors = study => study.inputs.some(isColorInput);

export function footprintDisplay(s, view, hint = false) {
  if (studyInputs(s, 'footprint').zoomBehavior === 'Always footprint') {
    return { text: 'Footprint', tip: 'Volume Footprint is on. Zoomed-out views use compact coloured cells.', hint: !!hint };
  }
  return {
    text: view === 'footprint' ? 'Auto · Footprint' : 'Auto · Candles',
    tip: view === 'footprint'
      ? 'Recorded order flow is shown as footprints; bars without recorded flow remain candles.'
      : 'Zoom in to reveal readable order flow. Bars without recorded flow remain candles.',
    hint: false,
  };
}

export function studyTitle(study, root) { return isDhanSymbol(root) && study.id === 'cvd' ? 'CVD (captured)' : study.title; }
export function studyDescription(study, root) {
  if (!isDhanSymbol(root)) return study.desc;
  return ({
    footprint: 'Estimated bid × ask volume from recorded quote-volume increments. Profile uses outward histograms; Full blocks fills each price row with Bid × Ask cross-side extrema with RGB/opacity interpolation across the whole bar. Auto candles shows candlesticks when zoomed out and readable footprints when zoomed in. Broker OHLCV never supplies footprints.',
    heatmap: 'Observed aggregated MBP liquidity, recorded only while 20- or 200-level depth is active. Five-level quotes do not supply heat history.',
    svp: 'Estimated recorded volume at price for the NSE regular session, 09:15–15:30 IST. Capture gaps and broker candles do not create profile volume.',
    bubbles: 'Large estimated quote-volume increments grouped by price and side. These are not individual exchange orders.',
    cvd: 'Cumulative estimated buy minus sell volume since capture, anchored at 09:15 IST. Missing quote intervals are not reconstructed.',
  })[study.id] || study.desc;
}
