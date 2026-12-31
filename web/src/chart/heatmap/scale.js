export const HEAT_FLOOR_PCT = 0.93, HEAT_TOP_PCT = 0.995;

// Sorted, sampled sizes. -1 is automatic, so zero remains a valid threshold.
export function limits(sample, options = {}) {
  const sensitivity = +options.sensitivity || 1;
  const at = p => (sample[Math.floor(sample.length * p)] || 0) / sensitivity;
  const automatic = Math.max(2, at(HEAT_TOP_PCT));
  const rawFloor = options.threshold == null || String(options.threshold).trim() === '' ? NaN : +options.threshold;
  const floor = rawFloor >= 0 ? rawFloor : Math.min(automatic - 1, at(HEAT_FLOOR_PCT));
  const top = options.ceiling > 0 ? +options.ceiling : Math.max(automatic, floor + 1);
  return { floor: floor < top ? floor : Math.max(0, top - 1), top };
}

export function histogram(sample, max, count = 48) {
  const bins = new Uint32Array(count);
  for (const size of sample) bins[Math.min(count - 1, Math.floor(size / max * count))]++;
  return bins;
}

export function heatV(size, sc) {
  if (size <= sc.floor) return -1;
  const t = Math.min(1, (size - sc.floor) / (sc.top - sc.floor));
  return Math.round(Math.pow(t, 0.8) * 225 + 30);
}
