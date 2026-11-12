// Hit testing for the shapes the drawing tools build: selection, hover and the Objects panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shapeDistance, shapeBBox, hitShapes, shapesBBox, arrowPoly } from '../drawings/hit.js';

test('polyline and polygon distance', () => {
  const line = { k: 'poly', pts: [[0, 0], [100, 0]] };
  assert.equal(shapeDistance(line, [50, 0]), 0);
  assert.equal(shapeDistance(line, [50, 8]), 8);
  const tri = { k: 'poly', pts: [[0, 0], [100, 0], [50, 80]], close: true };
  assert.equal(shapeDistance(tri, [50, 30]), 0);      // inside a filled polygon
  assert.ok(shapeDistance(tri, [200, 30]) > 50);
});

test('rect distance: edge, inside and outside', () => {
  const r = { k: 'rect', x: 10, y: 20, w: 100, h: 50 };
  assert.equal(shapeDistance(r, [10, 20]), 0);        // on the border
  assert.equal(shapeDistance(r, [60, 45]), 25);       // inside: nearest edge
  assert.equal(shapeDistance(r, [110, 100]), 30);     // outside: euclid
  assert.equal(shapeDistance(r, [60, 20]), 0);
  // a filled rectangle is selectable anywhere inside
  assert.equal(shapeDistance({ ...r, fill: true }, [60, 45]), 0);
  assert.equal(shapeDistance({ ...r, fillColor: '#fff' }, [60, 45]), 0);
});

test('ellipse, arc and dot distance', () => {
  const e = { k: 'ellipse', c: [0, 0], rx: 50, ry: 20 };
  assert.ok(shapeDistance(e, [50, 0]) < 1e-6);
  assert.ok(shapeDistance(e, [0, 20]) < 1e-6);
  assert.ok(shapeDistance(e, [0, 0]) >= 19);
  const a = { k: 'arc', c: [0, 0], r: 50, a0: 0, a1: Math.PI / 2 };
  assert.ok(shapeDistance(a, [50, 0]) < 1e-6);
  assert.ok(shapeDistance(a, [0, 50]) < 1e-6);
  assert.ok(shapeDistance(a, [-50, 0]) > 60);
  const d = { k: 'dot', c: [10, 10], r: 4 };
  assert.equal(shapeDistance(d, [10, 10]), 0);
  assert.equal(shapeDistance(d, [10, 16]), 2);
});

test('arrow distance covers the shaft and the head', () => {
  const ar = { k: 'arrow', a: [0, 0], b: [100, 0], head: 12 };
  assert.equal(shapeDistance(ar, [50, 0]), 0);
  const poly = arrowPoly(ar);
  assert.equal(poly.length, 3);
  assert.deepEqual(poly[1], [100, 0]);
  // a point just inside the head wings is still a hit
  assert.ok(shapeDistance(ar, [92, 4]) < 6);
});

test('text, badge and image boxes are hit inside their box', () => {
  const t = { k: 'text', at: [100, 50], text: 'Hello', size: 12 };
  const b = shapeBBox(t);
  assert.equal(b.x0, 100);
  assert.ok(b.w > 20);
  assert.equal(shapeDistance(t, [105, 45]), 0);
  assert.ok(shapeDistance(t, [400, 400]) > 100);
  const centered = shapeBBox({ k: 'text', at: [100, 50], text: 'Hello', size: 12, align: 'center' });
  assert.ok(centered.x0 < 100);
  const badge = { k: 'badge', at: [0, 0], text: 'POC', small: true };
  assert.ok(shapeBBox(badge).w >= 8);
  const img = { k: 'image', x: 0, y: 0, w: 40, h: 20 };
  assert.equal(shapeDistance(img, [20, 10]), 0);
  assert.equal(shapeDistance(img, [60, 10]), 20);
});

test('hitShapes prefers the nearest shape inside the tolerance', () => {
  const shapes = [
    { k: 'poly', pts: [[0, 0], [100, 0]] },
    { k: 'poly', pts: [[0, 4], [100, 4]] },
    { k: 'poly', pts: [[0, 40], [100, 40]] },
  ];
  assert.equal(hitShapes(shapes, [50, 3], 6).index, 1);
  assert.equal(hitShapes(shapes, [50, 1], 6).index, 0);
  assert.equal(hitShapes(shapes, [50, 20], 6), null);
  assert.equal(hitShapes(shapes, [50, 40], 2).index, 2);
  assert.equal(hitShapes([], [0, 0], 10), null);
});

test('shapesBBox spans every shape', () => {
  const b = shapesBBox([
    { k: 'poly', pts: [[0, 0], [10, 10]] },
    { k: 'rect', x: 20, y: -5, w: 10, h: 10 },
  ]);
  assert.equal(b.x0, 0);
  assert.equal(b.y0, -5);
  assert.equal(b.x1, 30);
  assert.equal(b.y1, 10);
  assert.equal(b.w, 30);
  assert.equal(b.h, 15);
  assert.equal(b.cx, 15);
  assert.equal(b.cy, 2.5);
});
