// Pure 2D geometry for the drawing tools. No DOM and no chart imports, so node --test can run it.
// Points are [x, y] pixel pairs in the chart plot pane. Angles are radians, clockwise from +x.

export const EPS = 1e-9;
export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
export const mul = (a, k) => [a[0] * k, a[1] * k];
export const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
export const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
export const len = a => Math.hypot(a[0], a[1]);
export const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
export const perp = a => [-a[1], a[0]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
export const cross = (a, b) => a[0] * b[1] - a[1] * b[0];

export function angle(a, b) { return Math.atan2(b[1] - a[1], b[0] - a[0]); }
export function fmtDeg(rad) { return (rad / DEG).toFixed(1) + '°'; }

// Snap `point` to a multiple of stepDeg around `origin` (Shift to constrain).
export function constrainAngle(origin, point, stepDeg = 45) {
  const d = dist(origin, point);
  if (d < EPS) return [point[0], point[1]];
  const a = angle(origin, point);
  const step = stepDeg * DEG;
  const snapped = Math.round(a / step) * step;
  return [origin[0] + Math.cos(snapped) * d, origin[1] + Math.sin(snapped) * d];
}

// The nearest square to a dragged box: the longer side wins and the drag direction is kept.
export function squarePoint(origin, point) {
  const dx = point[0] - origin[0], dy = point[1] - origin[1], side = Math.max(Math.abs(dx), Math.abs(dy));
  return [origin[0] + (dx < 0 ? -side : side), origin[1] + (dy < 0 ? -side : side)];
}

export function rotatePoint(p, c, ang) {
  const s = Math.sin(ang), co = Math.cos(ang), dx = p[0] - c[0], dy = p[1] - c[1];
  return [c[0] + dx * co - dy * s, c[1] + dx * s + dy * co];
}

// ---------------------------------------------------------------- distances
export function pointSegDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
  let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
export function pointLineDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
  if (L < EPS) return dist(p, a);
  return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L;
}
export function pointRayDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
  if (L < EPS) return dist(p, a);
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (L * L);
  if (t < 0) return dist(p, a);
  return pointLineDist(p, a, b);
}
export function polylineDist(p, pts, closed = false) {
  if (!pts || pts.length === 0) return Infinity;
  if (pts.length === 1) return dist(p, pts[0]);
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, pointSegDist(p, pts[i - 1], pts[i]));
  if (closed) d = Math.min(d, pointSegDist(p, pts[pts.length - 1], pts[0]));
  return d;
}
export function pointInPoly(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if (((yi > p[1]) !== (yj > p[1])) && (p[0] < (xj - xi) * (p[1] - yi) / ((yj - yi) || EPS) + xi)) inside = !inside;
  }
  return inside;
}
export function polyArea(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
  return Math.abs(a / 2);
}

// ---------------------------------------------------------------- shapes
export function rectFrom(a, b) {
  const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]);
  return { x, y, w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) };
}
export function rectDist(p, r) {
  const dx = Math.max(r.x - p[0], 0, p[0] - (r.x + r.w));
  const dy = Math.max(r.y - p[1], 0, p[1] - (r.y + r.h));
  if (dx || dy) return Math.hypot(dx, dy);
  return Math.min(p[0] - r.x, r.x + r.w - p[0], p[1] - r.y, r.y + r.h - p[1]);
}
export function ellipseDist(p, c, rx, ry, rot = 0) {
  rx = Math.abs(rx) || EPS; ry = Math.abs(ry) || EPS;
  const q = rotatePoint(p, c, -rot);
  const dx = (q[0] - c[0]) / rx, dy = (q[1] - c[1]) / ry;
  const k = Math.hypot(dx, dy);
  if (k < EPS) return Math.min(rx, ry);
  // approximate distance to the ellipse boundary along the radial direction
  const t = Math.atan2(dy, dx);
  return Math.abs(k - 1) * Math.hypot(rx * Math.cos(t), ry * Math.sin(t));
}
export function ellipsePoint(c, rx, ry, t, rot = 0) {
  const p = [c[0] + rx * Math.cos(t), c[1] + ry * Math.sin(t)];
  return rot ? rotatePoint(p, c, rot) : p;
}
export function arcDist(p, c, rx, ry, a0, a1, rot = 0) {
  const q = rot ? rotatePoint(p, c, -rot) : p;
  let a = Math.atan2((q[1] - c[1]) / (Math.abs(ry) || EPS), (q[0] - c[0]) / (Math.abs(rx) || EPS));
  let lo = a0, hi = a1;
  if (hi < lo) [lo, hi] = [hi, lo];
  const sweep = hi - lo;
  if (sweep >= TAU - 1e-6) return Math.abs(Math.hypot((q[0] - c[0]) / (Math.abs(rx) || EPS), (q[1] - c[1]) / (Math.abs(ry) || EPS)) - 1) * Math.min(Math.abs(rx), Math.abs(ry));
  while (a < lo - EPS) a += TAU;
  while (a > hi + EPS) a -= TAU;
  if (a >= lo - EPS && a <= hi + EPS) return ellipseDist(p, c, rx, ry, rot);
  const b0 = ellipsePoint(c, rx, ry, lo, rot), b1 = ellipsePoint(c, rx, ry, hi, rot);
  return Math.min(dist(p, b0), dist(p, b1));
}
export function arcPoints(c, rx, ry, a0, a1, steps = 48) {
  const out = [];
  for (let i = 0; i <= steps; i++) out.push(ellipsePoint(c, rx, ry, a0 + (a1 - a0) * i / steps));
  return out;
}

// circle through three points, or null when they are collinear
export function circleFrom3(a, b, c) {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-6) return null;
  const a2 = a[0] * a[0] + a[1] * a[1], b2 = b[0] * b[0] + b[1] * b[1], c2 = c[0] * c[0] + c[1] * c[1];
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return { c: [ux, uy], r: Math.hypot(a[0] - ux, a[1] - uy) };
}

// ---------------------------------------------------------------- lines
export function intersect(a, b, c, d) {
  const r = sub(b, a), s = sub(d, c), den = cross(r, s);
  if (Math.abs(den) < 1e-9) return null;
  const t = cross(sub(c, a), s) / den, u = cross(sub(c, a), r) / den;
  return { p: [a[0] + r[0] * t, a[1] + r[1] * t], t, u };
}
// extend a→b by `k` times its length past b
export function extendRay(a, b, k = 1) { const d = sub(b, a); return [b[0] + d[0] * k, b[1] + d[1] * k]; }
// the segment a→b clipped to the plot rectangle (used for extended / info lines)
export function clipLineToRect(a, b, w, h, pad = 0) {
  const x0 = -pad, y0 = -pad, x1 = w + pad, y1 = h + pad;
  const r = sub(b, a);
  let t0 = -Infinity, t1 = Infinity;
  for (const [p, q] of [[-r[0], a[0] - x0], [r[0], x1 - a[0]], [-r[1], a[1] - y0], [r[1], y1 - a[1]]]) {
    if (Math.abs(p) < 1e-9) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
  }
  if (t0 > t1) return null;
  return [[a[0] + r[0] * t0, a[1] + r[1] * t0], [a[0] + r[0] * t1, a[1] + r[1] * t1]];
}
// parallel line offset by `d` pixels along the normal of a→b
export function offsetLine(a, b, d) { const n = perp(norm(sub(b, a))); return [[a[0] + n[0] * d, a[1] + n[1] * d], [b[0] + n[0] * d, b[1] + n[1] * d]]; }
export function signedLineDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
  return ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L;
}

// ---------------------------------------------------------------- bbox
export function bbox(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

// ---------------------------------------------------------------- curves
export function quadPoint(a, c, b, t) {
  const u = 1 - t;
  return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
}
export function quadPoints(a, c, b, steps = 32) { const out = []; for (let i = 0; i <= steps; i++) out.push(quadPoint(a, c, b, i / steps)); return out; }
export function cubicPoint(a, c1, c2, b, t) {
  const u = 1 - t, u2 = u * u, t2 = t * t;
  return [
    u2 * u * a[0] + 3 * u2 * t * c1[0] + 3 * u * t2 * c2[0] + t2 * t * b[0],
    u2 * u * a[1] + 3 * u2 * t * c1[1] + 3 * u * t2 * c2[1] + t2 * t * b[1],
  ];
}
export function cubicPoints(a, c1, c2, b, steps = 40) { const out = []; for (let i = 0; i <= steps; i++) out.push(cubicPoint(a, c1, c2, b, i / steps)); return out; }
// Catmull-Rom smoothing through the anchors (freehand path / pencil)
export function smoothPath(pts, steps = 12, tension = 0.5) {
  if (pts.length < 3) return pts.slice();
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) * tension / 3, p1[1] + (p2[1] - p0[1]) * tension / 3];
    const c2 = [p2[0] - (p3[0] - p1[0]) * tension / 3, p2[1] - (p3[1] - p1[1]) * tension / 3];
    for (let s = 1; s <= steps; s++) out.push(cubicPoint(p1, c1, c2, p2, s / steps));
  }
  return out;
}

// ---------------------------------------------------------------- regression
export function linearRegression(pts) {
  const n = pts.length;
  if (n < 2) return { slope: 0, intercept: pts.length ? pts[0][1] : 0, sd: 0, n };
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [x, y] of pts) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
  const den = n * sxx - sx * sx;
  const slope = Math.abs(den) < 1e-9 ? 0 : (n * sxy - sx * sy) / den;
  const intercept = (sy - slope * sx) / n;
  let ss = 0;
  for (const [x, y] of pts) { const e = y - (slope * x + intercept); ss += e * e; }
  return { slope, intercept, sd: Math.sqrt(ss / n), n };
}

// ---------------------------------------------------------------- spiral
export function spiralPoints(c, start, turns = 3, steps = 160) {
  const r0 = dist(c, start);
  const a0 = angle(c, start);
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, a = a0 + t * turns * TAU, r = r0 * (1 + t * 2.2);
    out.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]);
  }
  return out;
}

// ---------------------------------------------------------------- triangles / polygons
export function trianglePoints(a, b, c) { return [a, b, c]; }
export function radialPolygon(c, pts, r) { return pts.map(p => [c[0] + norm(sub(p, c))[0] * r, c[1] + norm(sub(p, c))[1] * r]); }
export function arrowHead(a, b, size = 12, spread = 0.42) {
  const ang = angle(a, b);
  const l = [b[0] - Math.cos(ang - spread) * size, b[1] - Math.sin(ang - spread) * size];
  const r = [b[0] - Math.cos(ang + spread) * size, b[1] - Math.sin(ang + spread) * size];
  return [l, b, r];
}
// simple chevron (open arrow) for the marker styles
export function chevron(a, b, size = 12, spread = 0.5) {
  const ang = angle(a, b);
  return [[b[0] - Math.cos(ang - spread) * size, b[1] - Math.sin(ang - spread) * size], b, [b[0] - Math.cos(ang + spread) * size, b[1] - Math.sin(ang + spread) * size]];
}

export function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
