// Turns a freehand stroke (pixel points) into a clean line or box, or null when it is neither.
import { dist, pointSegDist, polylineDist } from './geometry.js';

const MIN_SIZE = 20;
const LEVEL = Math.tan(3 * Math.PI / 180); // a line this close to flat or upright is made exact

export function cleanStroke(pts) {
  if (!pts || pts.length < 2) return null;
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += dist(pts[i - 1], pts[i]);
  const a = pts[0], b = pts[pts.length - 1], chord = dist(a, b);
  if (chord >= MIN_SIZE && length <= chord * 1.25) {
    const bend = Math.max(...pts.map(p => pointSegDist(p, a, b)));
    if (bend <= Math.max(6, chord * 0.08)) return { type: 'trend', pts: [[...a], straighten(a, b)] };
  }
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const w = x1 - x0, h = y1 - y0, around = 2 * (w + h);
  if (Math.min(w, h) < MIN_SIZE || chord > around * 0.12 || length < around * 0.75 || length > around * 1.3) return null;
  // a box fills all four corners of its bounds; a circle or triangle does not
  const reach = Math.max(6, Math.hypot(w, h) * 0.1);
  if ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]].some(c => polylineDist(c, pts) > reach)) return null;
  return { type: 'rect', pts: [[x0, y0], [x1, y1]] };
}
function straighten(a, b) {
  const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
  return dy <= dx * LEVEL ? [b[0], a[1]] : dx <= dy * LEVEL ? [a[0], b[1]] : [...b];
}
