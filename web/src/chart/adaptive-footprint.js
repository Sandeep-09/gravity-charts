// Screen-space readability controls the renderer, never the saved chart type.
export function adaptiveFootprint({ spacing, geometry, previous = 'candles' }) {
  if (!Number.isFinite(spacing) || !Number.isFinite(geometry?.rowPx)) return 'candles';
  if (previous === 'footprint') return spacing >= 60 && geometry.rowPx >= 8 ? 'footprint' : 'candles';
  return spacing >= 72 && geometry.rowPx >= 10 ? 'footprint' : 'candles';
}

export function hasFootprintRows(bar) {
  if (!bar || bar.flowCoverage === 'unavailable') return false;
  return bar.fpm instanceof Map ? bar.fpm.size > 0 : Array.isArray(bar.fp) && bar.fp.length > 0;
}
