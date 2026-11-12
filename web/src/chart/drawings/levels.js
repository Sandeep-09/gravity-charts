// Level lists for the fib and Gann tools, plus the colour ramp they use. Pure data + helpers.
export const LEVEL_COLORS = ['#d97757', '#e0a35c', '#d6c05e', '#9bbf6a', '#5fb3a1', '#5b9cf6', '#8a7bdb', '#c76fb0'];

export const STYLE_DEFAULT = { color: null, width: 1.5, style: 'solid', fill: null, fillAlpha: 0.12, text: '', textSize: 12, textColor: null };

export const FIB_RETRACEMENT = [
  { v: 0, label: '0' }, { v: 0.236, label: '23.6' }, { v: 0.382, label: '38.2' }, { v: 0.5, label: '50' },
  { v: 0.618, label: '61.8' }, { v: 0.786, label: '78.6' }, { v: 1, label: '100' }, { v: 1.272, label: '127.2' }, { v: 1.618, label: '161.8' },
];
export const FIB_TIME = [0, 1, 2, 3, 5, 8, 13, 21, 34].map(v => ({ v, label: String(v) }));
export const FIB_CIRCLE = [0.236, 0.382, 0.5, 0.618, 0.786, 1].map(v => ({ v, label: v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '') }));
export const SPEED_FAN = [0.25, 0.382, 0.5, 0.618, 0.75, 1].map(v => ({ v, label: (v * 100).toFixed(1).replace(/\.0$/, '') + '%' }));
export const GANN_FAN = [7.5, 15, 26.25, 45, 63.75, 75, 82.5].map(v => ({ v, label: v + '°' }));
export const GANN_BOX = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].map(v => ({ v, label: Math.round(v * 100) + '%' }));
export const ELLIOTT_IMPULSE = ['0', '1', '2', '3', '4', '5'];
export const ELLIOTT_CORRECTION = ['0', 'A', 'B', 'C'];
export const ELLIOTT_TRIANGLE = ['0', 'A', 'B', 'C', 'D', 'E'];

export function levelColor(i, n = 8) {
  return LEVEL_COLORS[Math.abs(i) % LEVEL_COLORS.length];
}

// serialisable level list: value, label, colour and a visibility switch
export function makeLevels(list, colors = true) {
  return list.map((l, i) => ({ v: l.v, label: l.label, color: colors ? levelColor(i) : null, on: true }));
}
export function defaultLevels(toolId) {
  switch (toolId) {
    case 'fibRetracement': case 'trendFibExtension': case 'fibChannel': case 'fibWedge':
      return makeLevels(FIB_RETRACEMENT);
    case 'fibCircles': return makeLevels(FIB_CIRCLE);
    case 'speedFan': case 'speedArcs': return makeLevels(SPEED_FAN);
    case 'fibTimeZone': case 'fibTime': case 'cyclicLines': case 'timeCycles':
      return makeLevels(FIB_TIME);
    case 'gannFan': return makeLevels(GANN_FAN);
    case 'gannBox': case 'gannSquare': case 'gannSquareFixed': return makeLevels(GANN_BOX);
    default: return [];
  }
}
export function normalizeLevels(levels, toolId) {
  if (!Array.isArray(levels) || !levels.length) return defaultLevels(toolId);
  return levels
    .filter(l => l && Number.isFinite(+l.v))
    .map((l, i) => ({ v: +l.v, label: l.label != null ? String(l.label) : String(+l.v), color: l.color || levelColor(i), on: l.on !== false }));
}

// price = start + (end - start) * ratio (used by every fib tool)
export const levelPrice = (start, end, ratio) => start + (end - start) * ratio;
