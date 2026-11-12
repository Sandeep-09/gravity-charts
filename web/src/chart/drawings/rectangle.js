// Rectangle handles are independent of the two saved diagonal anchors. During a drag the
// original bounds stay fixed, so crossing the opposite edge never switches the grabbed side.
export function rectangleHandles(points) {
  if (points.length < 2) return [];
  const x0 = Math.min(points[0][0], points[1][0]), x1 = Math.max(points[0][0], points[1][0]);
  const y0 = Math.min(points[0][1], points[1][1]), y1 = Math.max(points[0][1], points[1][1]);
  const xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
  return [
    { id: 'nw', xy: [x0, y0] }, { id: 'n', xy: [xm, y0] },
    { id: 'ne', xy: [x1, y0] }, { id: 'e', xy: [x1, ym] },
    { id: 'se', xy: [x1, y1] }, { id: 's', xy: [xm, y1] },
    { id: 'sw', xy: [x0, y1] }, { id: 'w', xy: [x0, ym] },
  ];
}

export function resizeRectangle(original, handle, target) {
  if (original.length < 2 || !/^(nw|n|ne|e|se|s|sw|w)$/.test(handle)) return original.map(p => ({ ...p }));
  let left = Math.min(original[0].t, original[1].t), right = Math.max(original[0].t, original[1].t);
  let top = Math.max(original[0].p, original[1].p), bottom = Math.min(original[0].p, original[1].p);
  if (handle.includes('w')) left = target.t;
  if (handle.includes('e')) right = target.t;
  if (handle.includes('n')) top = target.p;
  if (handle.includes('s')) bottom = target.p;
  return [{ t: left, p: top }, { t: right, p: bottom }];
}

export function rectangleCursor(handle) {
  if (handle === 'n' || handle === 's') return 'ns-resize';
  if (handle === 'e' || handle === 'w') return 'ew-resize';
  return handle === 'nw' || handle === 'se' ? 'nwse-resize' : 'nesw-resize';
}
