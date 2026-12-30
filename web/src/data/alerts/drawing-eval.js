// Pure time-price geometry evaluation for drawing alerts.
// Zero DOM or Canvas dependencies so node:test verifies every shape against hand-worked numbers.

export const DRAWING_LINE_OPS = {
  cross: 'Crosses',
  above: 'Crosses above',
  below: 'Crosses below',
};

export const DRAWING_ZONE_OPS = {
  enter: 'Enters zone',
  exit: 'Exits zone',
  above: 'Crosses above top',
  below: 'Crosses below bottom',
  cross: 'Crosses edge',
};

const HORIZONTAL_TOOLS = new Set(['hline', 'hray', 'crossLine', 'priceLabel', 'priceNote']);
const LINE_TOOLS = new Set(['trend', 'ray', 'extendedLine', 'infoLine', 'trendAngle', 'arrow', 'arrowMarker']);
const ZONE_TOOLS = new Set(['rect', 'flatChannel', 'priceRange']);
const PARALLEL_TOOLS = new Set(['parallelLine', 'disjointChannel']);
const FIB_TOOLS = new Set(['fibRetracement']);

export const ALERTABLE_DRAWING_TYPES = new Set([
  ...HORIZONTAL_TOOLS,
  ...LINE_TOOLS,
  ...ZONE_TOOLS,
  ...PARALLEL_TOOLS,
  ...FIB_TOOLS,
]);

export function drawingBaseType(d) {
  return d?.baseId || d?.type || '';
}

export function isZoneDrawing(d) {
  const t = drawingBaseType(d);
  return ZONE_TOOLS.has(t) || PARALLEL_TOOLS.has(t);
}

export function isAlertableDrawing(d) {
  if (!d || typeof d !== 'object') return false;
  const t = drawingBaseType(d);
  if (!ALERTABLE_DRAWING_TYPES.has(t)) return false;
  const pts = cleanPoints(d.pts);
  if (HORIZONTAL_TOOLS.has(t)) return pts.length >= 1;
  if (t === 'parallelLine') return pts.length >= 3;
  if (t === 'disjointChannel') return pts.length >= 4;
  return pts.length >= 2;
}

export function cleanPoints(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const pt of raw) {
    if (!pt || typeof pt !== 'object') continue;
    const t = Number(pt.t), p = Number(pt.p);
    if (!Number.isFinite(t) || !Number.isFinite(p)) continue;
    out.push({ t, p });
  }
  return out;
}

export function cleanDrawingRef(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = typeof raw.type === 'string' ? raw.type : '';
  const baseId = typeof raw.baseId === 'string' ? raw.baseId : undefined;
  const pts = cleanPoints(raw.pts);
  const ref = {
    id: raw.id != null && raw.id !== '' ? raw.id : null,
    type,
    ...(baseId ? { baseId } : {}),
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 60) : (type || 'Drawing'),
    pts,
    extend: raw.extend !== false,
    extendLeft: raw.extendLeft === true,
    extendRight: raw.extendRight === true,
    ...(Number.isFinite(Number(raw.levelRatio)) ? { levelRatio: Number(raw.levelRatio) } : {}),
  };
  return isAlertableDrawing(ref) ? ref : null;
}

function linePriceAt(p0, p1, t) {
  const dt = p1.t - p0.t;
  if (!Number.isFinite(dt) || Math.abs(dt) < 1e-9) return null;
  return p0.p + ((p1.p - p0.p) * (t - p0.t)) / dt;
}

/**
 * Evaluate a drawing's trigger geometry at timestamp `t`.
 * Returns:
 *   - `{ kind: 'line', price }` for single-line drawings (hline, hray, trend, ray, extendedLine, fibRetracement)
 *   - `{ kind: 'zone', lo, hi }` for 2-boundary channels/zones (rect, flatChannel, priceRange, parallelLine, disjointChannel)
 *   - `null` if `t` is outside the drawing's active domain or geometry is degenerate.
 */
export function evaluateDrawingAt(drawing, t) {
  if (!drawing || !Number.isFinite(t)) return null;
  const type = drawingBaseType(drawing);
  const pts = cleanPoints(drawing.pts);
  const extend = drawing.extend !== false;

  if (HORIZONTAL_TOOLS.has(type)) {
    if (pts.length < 1) return null;
    if (type === 'hray' && !drawing.extendLeft && t < pts[0].t) return null;
    return { kind: 'line', price: pts[0].p };
  }

  if (LINE_TOOLS.has(type)) {
    if (pts.length < 2) return null;
    const [p0, p1] = pts;
    const price = linePriceAt(p0, p1, t);
    if (price == null || !Number.isFinite(price)) return null;
    if (type === 'extendedLine' || type === 'infoLine') return { kind: 'line', price };
    if (type === 'ray') {
      const forward = p1.t >= p0.t;
      if (forward && t < p0.t && !drawing.extendLeft) return null;
      if (!forward && t > p0.t && !drawing.extendRight) return null;
      return { kind: 'line', price };
    }
    // trend / trendAngle / arrow: extend forward in time when `extend` or `extendRight` is set
    const tMin = Math.min(p0.t, p1.t), tMax = Math.max(p0.t, p1.t);
    if (t < tMin && !drawing.extendLeft) return null;
    if (t > tMax && !extend && !drawing.extendRight) return null;
    return { kind: 'line', price };
  }

  if (ZONE_TOOLS.has(type)) {
    if (pts.length < 2) return null;
    const ts = pts.map(q => q.t), ps = pts.map(q => q.p);
    const tMin = Math.min(...ts), tMax = Math.max(...ts);
    if (t < tMin && !drawing.extendLeft) return null;
    if (t > tMax && !extend && !drawing.extendRight) return null;
    return { kind: 'zone', lo: Math.min(...ps), hi: Math.max(...ps) };
  }

  if (type === 'parallelLine') {
    if (pts.length < 3) return null;
    const [p0, p1, p2] = pts;
    const tMin = Math.min(p0.t, p1.t, p2.t), tMax = Math.max(p0.t, p1.t, p2.t);
    if (t < tMin && !drawing.extendLeft) return null;
    if (t > tMax && !extend && !drawing.extendRight) return null;
    const base = linePriceAt(p0, p1, t);
    const baseAt2 = linePriceAt(p0, p1, p2.t);
    if (base == null || baseAt2 == null) return null;
    const offset = p2.p - baseAt2;
    const other = base + offset;
    return { kind: 'zone', lo: Math.min(base, other), hi: Math.max(base, other) };
  }

  if (type === 'disjointChannel') {
    if (pts.length < 4) return null;
    const [p0, p1, p2, p3] = pts;
    const ts = pts.map(q => q.t);
    const tMin = Math.min(...ts), tMax = Math.max(...ts);
    if (t < tMin && !drawing.extendLeft) return null;
    if (t > tMax && !extend && !drawing.extendRight) return null;
    const a = linePriceAt(p0, p1, t), b = linePriceAt(p2, p3, t);
    if (a == null || b == null) return null;
    return { kind: 'zone', lo: Math.min(a, b), hi: Math.max(a, b) };
  }

  if (FIB_TOOLS.has(type)) {
    if (pts.length < 2) return null;
    const [p0, p1] = pts;
    const tMin = Math.min(p0.t, p1.t), tMax = Math.max(p0.t, p1.t);
    if (t < tMin && !drawing.extendLeft) return null;
    if (t > tMax && !extend && !drawing.extendRight) return null;
    const ratio = Number.isFinite(drawing.levelRatio) ? drawing.levelRatio : 0.618;
    return { kind: 'line', price: p0.p + (p1.p - p0.p) * ratio };
  }

  return null;
}

/**
 * Evaluate a zone transition from `prevPrice` (at `prevZone`) to `price` (at `zone`).
 * Returns { dir: +1 | -1 | 0, level: number | null } where level is the boundary crossed.
 */
export function stepZone(prevPos, price, zone, op) {
  const { lo, hi } = zone;
  const pos = price < lo ? -1 : price > hi ? 1 : 0;
  if (prevPos == null) return { pos, dir: 0, level: null };

  if (op === 'enter') {
    if (prevPos !== 0 && pos === 0) return { pos, dir: -prevPos, level: prevPos < 0 ? lo : hi };
    return { pos, dir: 0, level: null };
  }
  if (op === 'exit') {
    if (prevPos === 0 && pos !== 0) return { pos, dir: pos, level: pos > 0 ? hi : lo };
    return { pos, dir: 0, level: null };
  }
  if (op === 'above') {
    if (prevPos <= 0 && pos === 1) return { pos, dir: 1, level: hi };
    return { pos, dir: 0, level: null };
  }
  if (op === 'below') {
    if (prevPos >= 0 && pos === -1) return { pos, dir: -1, level: lo };
    return { pos, dir: 0, level: null };
  }
  // 'cross': crossing either boundary in either direction
  if (prevPos !== pos) {
    if (prevPos === -1 && pos >= 0) return { pos, dir: 1, level: lo };
    if (prevPos === 1 && pos <= 0) return { pos, dir: -1, level: hi };
    if (prevPos === 0 && pos === 1) return { pos, dir: 1, level: hi };
    if (prevPos === 0 && pos === -1) return { pos, dir: -1, level: lo };
  }
  return { pos, dir: 0, level: null };
}

export function drawingOpsFor(drawing) {
  return isZoneDrawing(drawing) ? DRAWING_ZONE_OPS : DRAWING_LINE_OPS;
}

export function drawingSummary(drawing, op) {
  const ops = drawingOpsFor(drawing);
  const verb = (ops[op] || DRAWING_LINE_OPS[op] || 'Crosses').toLowerCase();
  const label = drawing?.name || drawing?.type || 'Drawing';
  const ratio = drawingBaseType(drawing) === 'fibRetracement' && Number.isFinite(drawing?.levelRatio)
    ? ` (${+(drawing.levelRatio * 100).toFixed(1)}%)` : '';
  return `${verb} ${label}${ratio}`;
}
