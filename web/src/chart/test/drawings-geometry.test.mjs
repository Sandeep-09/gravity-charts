// Pure geometry behind the drawing tools (no DOM, no chart).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TAU, DEG, EPS, add, sub, mul, mid, lerp, dist, len, norm, perp, dot, cross, angle, fmtDeg,
  constrainAngle, rotatePoint,
  pointSegDist, pointLineDist, pointRayDist, polylineDist, pointInPoly, polyArea,
  rectFrom, rectDist, ellipseDist, ellipsePoint, arcDist, arcPoints, circleFrom3,
  intersect, extendRay, clipLineToRect, offsetLine, signedLineDist,
  bbox, quadPoint, quadPoints, cubicPoint, cubicPoints, smoothPath, linearRegression,
  spiralPoints, trianglePoints, radialPolygon, arrowHead, chevron, clamp,
} from '../drawings/geometry.js';

const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test('vector helpers', () => {
  assert.deepEqual(add([1, 2], [3, 4]), [4, 6]);
  assert.deepEqual(sub([3, 4], [1, 2]), [2, 2]);
  assert.deepEqual(mul([1, -2], 3), [3, -6]);
  assert.deepEqual(mid([0, 0], [10, 20]), [5, 10]);
  assert.deepEqual(lerp([0, 0], [10, 20], 0.25), [2.5, 5]);
  close(dist([0, 0], [3, 4]), 5);
  close(len([3, 4]), 5);
  assert.deepEqual(norm([0, 0]), [0, 0]);
  close(len(norm([7, 9])), 1);
  const pp = perp([1, 0]);
  close(pp[0], 0); close(pp[1], 1);
  close(dot([1, 2], [3, 4]), 11);
  close(cross([1, 2], [3, 4]), -2);
  close(angle([0, 0], [0, 5]), Math.PI / 2);
  assert.equal(fmtDeg(90 * DEG), '90.0°');
  close(TAU, Math.PI * 2);
  close(EPS, 1e-9);
});

test('constrainAngle snaps to 45 degrees and keeps the distance', () => {
  const out = constrainAngle([0, 0], [10, 1], 45);
  close(out[1], 0, 1e-9);
  close(dist([0, 0], out), dist([0, 0], [10, 1]), 1e-9);
  const diag = constrainAngle([0, 0], [10, 9], 45);
  close(diag[0], diag[1], 1e-9);
  assert.deepEqual(constrainAngle([5, 5], [5, 5]), [5, 5]);
});

test('rotatePoint rotates around a centre', () => {
  const p = rotatePoint([10, 0], [0, 0], Math.PI / 2);
  close(p[0], 0);
  close(p[1], 10);
});

test('point to segment, line and ray distances', () => {
  close(pointSegDist([5, 5], [0, 0], [10, 0]), 5);
  close(pointSegDist([-5, 0], [0, 0], [10, 0]), 5);   // clamped to the start
  close(pointSegDist([15, 0], [0, 0], [10, 0]), 5);   // clamped to the end
  close(pointLineDist([5, 5], [0, 0], [10, 0]), 5);
  close(pointLineDist([-500, 5], [0, 0], [10, 0]), 5);
  close(pointRayDist([-5, 5], [0, 0], [10, 0]), Math.hypot(5, 5));
  close(pointRayDist([500, 5], [0, 0], [10, 0]), 5);
  close(pointLineDist([3, 3], [3, 3], [3, 3]), 0);
});

test('polyline distance, closed polygons and area', () => {
  const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
  close(polylineDist([5, 5], square), 5);        // open: no bottom edge
  close(polylineDist([5, 5], square, true), 5);
  close(polylineDist([5, 0], square), 0);
  assert.equal(polylineDist([5, 5], []), Infinity);
  close(polylineDist([3, 3], [[3, 3]]), 0);
  assert.ok(pointInPoly([5, 5], square));
  assert.ok(!pointInPoly([15, 5], square));
  close(polyArea(square), 100);
});

test('rect helpers', () => {
  assert.deepEqual(rectFrom([10, 20], [0, 0]), { x: 0, y: 0, w: 10, h: 20 });
  const r = { x: 0, y: 0, w: 10, h: 10 };
  close(rectDist([5, 5], r), 5);        // inside: distance to the nearest edge
  close(rectDist([15, 5], r), 5);       // outside: euclid to the border
  close(rectDist([13, 14], r), 5);
});

test('ellipse and arc distances', () => {
  close(ellipseDist([10, 0], [0, 0], 10, 5), 0, 1e-6);
  close(ellipseDist([0, 5], [0, 0], 10, 5), 0, 1e-6);
  assert.ok(ellipseDist([30, 0], [0, 0], 10, 5) > 15);
  close(ellipseDist([0, 0], [0, 0], 10, 5), 5);      // centre: nearest boundary
  const p = ellipsePoint([0, 0], 10, 5, 0);
  close(p[0], 10); close(p[1], 0);
  // a quarter arc from 0 to PI/2
  close(arcDist([10, 0], [0, 0], 10, 10, 0, Math.PI / 2), 0, 1e-6);
  close(arcDist([0, 10], [0, 0], 10, 10, 0, Math.PI / 2), 0, 1e-6);
  // outside the sweep: falls back to the nearer end point
  close(arcDist([-10, 0], [0, 0], 10, 10, 0, Math.PI / 2), Math.hypot(10, 10), 1e-6);
  assert.equal(arcPoints([0, 0], 10, 10, 0, Math.PI, 4).length, 5);
});

test('circle through three points, and collinear points return null', () => {
  const c = circleFrom3([0, 0], [10, 0], [5, 5]);
  close(c.c[0], 5); close(c.c[1], 0); close(c.r, 5);
  assert.equal(circleFrom3([0, 0], [5, 5], [10, 10]), null);
});

test('lines: intersect, extend, clip, offset and signed distance', () => {
  const hit = intersect([0, 0], [10, 10], [0, 10], [10, 0]);
  close(hit.p[0], 5); close(hit.p[1], 5);
  assert.equal(intersect([0, 0], [10, 0], [0, 5], [10, 5]), null);
  assert.deepEqual(extendRay([0, 0], [10, 0], 1), [20, 0]);
  const clipped = clipLineToRect([-10, 5], [20, 5], 100, 100, 0);
  assert.deepEqual(clipped, [[0, 5], [100, 5]]);
  assert.equal(clipLineToRect([-10, -10], [20, -10], 100, 100, 0), null);
  // a line that misses the box entirely, crossing neither axis span
  assert.equal(clipLineToRect([-50, -50], [-60, -40], 100, 100, 0), null);
  const off = offsetLine([0, 0], [10, 0], 5);
  close(off[0][0], 0); close(off[0][1], 5);
  close(off[1][0], 10); close(off[1][1], 5);
  close(signedLineDist([0, 5], [0, 0], [10, 0]), -5);
  close(signedLineDist([0, -5], [0, 0], [10, 0]), 5);
});

test('bbox covers every point', () => {
  const b = bbox([[0, 10], [20, 0], [10, 5]]);
  assert.deepEqual([b.x0, b.y0, b.x1, b.y1], [0, 0, 20, 10]);
  close(b.w, 20); close(b.h, 10); close(b.cx, 10); close(b.cy, 5);
});

test('quadratic and cubic curves', () => {
  const a = [0, 0], c = [10, 10], b = [20, 0];
  const m = quadPoint(a, c, b, 0.5);
  close(m[0], 10); close(m[1], 5);
  assert.deepEqual(quadPoint(a, c, b, 0), a);
  assert.deepEqual(quadPoint(a, c, b, 1), b);
  assert.equal(quadPoints(a, c, b, 8).length, 9);
  const cb = cubicPoint([0, 0], [0, 10], [10, 10], [10, 0], 0.5);
  close(cb[0], 5); close(cb[1], 7.5);
  assert.equal(cubicPoints([0, 0], [0, 10], [10, 10], [10, 0], 10).length, 11);
});

test('smoothPath keeps the end points and adds intermediate points', () => {
  const pts = [[0, 0], [10, 10], [20, 0], [30, 10]];
  const out = smoothPath(pts, 4);
  assert.deepEqual(out[0], pts[0]);
  assert.deepEqual(out[out.length - 1], pts[pts.length - 1]);
  assert.ok(out.length > pts.length);
  assert.deepEqual(smoothPath([[1, 1], [2, 2]]), [[1, 1], [2, 2]]);
});

test('linear regression recovers slope, intercept and residual spread', () => {
  const r = linearRegression([[0, 1], [1, 3], [2, 5], [3, 7]]);
  close(r.slope, 2); close(r.intercept, 1); close(r.sd, 0); assert.equal(r.n, 4);
  const flat = linearRegression([[0, 4], [5, 4]]);
  close(flat.slope, 0); close(flat.intercept, 4);
  const one = linearRegression([[3, 9]]);
  close(one.slope, 0); close(one.intercept, 9);
  assert.deepEqual(linearRegression([]), { slope: 0, intercept: 0, sd: 0, n: 0 });
  const noisy = linearRegression([[0, 0], [10, 10], [20, 0]]);
  assert.ok(noisy.sd > 0);
});

test('spiral starts at the anchor and grows', () => {
  const pts = spiralPoints([0, 0], [10, 0], 2, 40);
  close(pts[0][0], 10); close(pts[0][1], 0);
  const first = dist([0, 0], pts[1]);
  const last = dist([0, 0], pts[pts.length - 1]);
  assert.ok(last > first);
});

test('polygon and arrow helpers', () => {
  assert.deepEqual(trianglePoints([0, 0], [1, 0], [0, 1]), [[0, 0], [1, 0], [0, 1]]);
  const poly = radialPolygon([0, 0], [[10, 0], [0, 10]], 5);
  close(poly[0][0], 5); close(poly[0][1], 0);
  close(poly[1][0], 0); close(poly[1][1], 5);
  const head = arrowHead([0, 0], [20, 0], 10);
  assert.equal(head.length, 3);
  assert.deepEqual(head[1], [20, 0]);
  close(head[0][0], 20 - Math.cos(-0.42) * 10);
  const chev = chevron([0, 0], [20, 0], 10);
  assert.deepEqual(chev[1], [20, 0]);
  close(clamp(5, 0, 3), 3);
  close(clamp(-1, 0, 3), 0);
});
