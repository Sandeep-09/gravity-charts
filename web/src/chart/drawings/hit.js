// Distance from a point to a built shape. Used for selecting, hovering and object-panel scroll targets.
import {
  polylineDist, pointInPoly, rectDist, ellipseDist, arcDist, dist, pointSegDist, bbox,
} from './geometry.js';

export function shapeBBox(shape) {
  switch (shape.k) {
    case 'poly': return bbox(shape.pts);
    case 'rect': return { x0: shape.x, y0: shape.y, x1: shape.x + shape.w, y1: shape.y + shape.h, w: shape.w, h: shape.h, cx: shape.x + shape.w / 2, cy: shape.y + shape.h / 2 };
    case 'ellipse': return { x0: shape.c[0] - shape.rx, y0: shape.c[1] - shape.ry, x1: shape.c[0] + shape.rx, y1: shape.c[1] + shape.ry, w: shape.rx * 2, h: shape.ry * 2, cx: shape.c[0], cy: shape.c[1] };
    case 'arc': return { x0: shape.c[0] - shape.r, y0: shape.c[1] - shape.r, x1: shape.c[0] + shape.r, y1: shape.c[1] + shape.r, w: shape.r * 2, h: shape.r * 2, cx: shape.c[0], cy: shape.c[1] };
    case 'dot': return { x0: shape.c[0] - shape.r, y0: shape.c[1] - shape.r, x1: shape.c[0] + shape.r, y1: shape.c[1] + shape.r, w: shape.r * 2, h: shape.r * 2, cx: shape.c[0], cy: shape.c[1] };
    case 'arrow': return bbox([shape.a, shape.b]);
    case 'text': case 'badge': {
      const size = shape.size || 12, text = String(shape.text || '');
      const w = shape.w || Math.max(8, text.length * size * 0.58);
      const h = shape.h || size + 4;
      const x = shape.at[0] - (shape.align === 'center' ? w / 2 : shape.align === 'right' ? w : 0);
      return { x0: x, y0: shape.at[1] - (shape.baseline === 'top' ? 0 : h), x1: x + w, y1: shape.at[1] + (shape.baseline === 'top' ? h : 0), w, h, cx: x + w / 2, cy: shape.at[1] };
    }
    case 'image': return { x0: shape.x, y0: shape.y, x1: shape.x + shape.w, y1: shape.y + shape.h, w: shape.w, h: shape.h, cx: shape.x + shape.w / 2, cy: shape.y + shape.h / 2 };
    default: return { x0: 0, y0: 0, x1: 0, y1: 0, w: 0, h: 0, cx: 0, cy: 0 };
  }
}

export function shapeDistance(shape, p) {
  switch (shape.k) {
    case 'poly': {
      if (shape.close && shape.pts.length > 2 && pointInPoly(p, shape.pts)) return 0;
      return polylineDist(p, shape.pts, !!shape.close);
    }
    case 'rect': {
      const inside = p[0] >= shape.x && p[0] <= shape.x + shape.w && p[1] >= shape.y && p[1] <= shape.y + shape.h;
      if (inside && filled(shape)) return 0;
      return rectDist(p, shape);
    }
    case 'ellipse': {
      if (filled(shape)) {
        const dx = (p[0] - shape.c[0]) / (Math.abs(shape.rx) || 1), dy = (p[1] - shape.c[1]) / (Math.abs(shape.ry) || 1);
        if (dx * dx + dy * dy <= 1) return 0;
      }
      return ellipseDist(p, shape.c, shape.rx, shape.ry, shape.rot || 0);
    }
    case 'arc': return arcDist(p, shape.c, shape.r, shape.r, shape.a0, shape.a1);
    case 'dot': return Math.max(0, dist(p, shape.c) - shape.r);
    case 'arrow': return Math.min(polylineDist(p, [shape.a, shape.b]), polylineDist(p, arrowPoly(shape), true));
    case 'text': case 'badge': case 'image': {
      const b = shapeBBox(shape);
      const inside = p[0] >= b.x0 && p[0] <= b.x1 && p[1] >= b.y0 && p[1] <= b.y1;
      if (inside) return 0;
      return rectDist(p, { x: b.x0, y: b.y0, w: b.w, h: b.h });
    }
    default: return Infinity;
  }
}

// filled shapes are selectable anywhere inside, outlines only near their border
function filled(shape) {
  return shape.fill === true || shape.fill === 'auto' || !!shape.fillColor || (typeof shape.fill === 'string' && shape.fill !== 'none');
}

export function arrowPoly(shape) {
  const size = shape.head || 12, spread = shape.spread || 0.42;
  const ang = Math.atan2(shape.b[1] - shape.a[1], shape.b[0] - shape.a[0]);
  return [
    [shape.b[0] - Math.cos(ang - spread) * size, shape.b[1] - Math.sin(ang - spread) * size],
    shape.b,
    [shape.b[0] - Math.cos(ang + spread) * size, shape.b[1] - Math.sin(ang + spread) * size],
  ];
}

// nearest hit among built shapes; returns { index, distance } or null
export function hitShapes(shapes, p, tolerance = 6) {
  let best = null;
  for (let i = 0; i < shapes.length; i++) {
    const d = shapeDistance(shapes[i], p);
    if (d <= tolerance && (!best || d < best.distance)) best = { index: i, distance: d, shape: shapes[i] };
  }
  return best;
}

export function shapesBBox(shapes) {
  const boxes = shapes.map(shapeBBox);
  return {
    x0: Math.min(...boxes.map(b => b.x0)), y0: Math.min(...boxes.map(b => b.y0)),
    x1: Math.max(...boxes.map(b => b.x1)), y1: Math.max(...boxes.map(b => b.y1)),
    get w() { return this.x1 - this.x0; }, get h() { return this.y1 - this.y0; },
    get cx() { return (this.x0 + this.x1) / 2; }, get cy() { return (this.y0 + this.y1) / 2; },
  };
}

export { pointSegDist };
