export const KRONOS_TFS = [300, 3600];

export const kronosEligible = (tf, enabled) => !!enabled && KRONOS_TFS.includes(tf);

export const kronosKey = (root, tf, bars, horizon = 30) =>
  `${root}:${tf}:${bars.length ? bars[bars.length - 1].t : 0}:${horizon}`;

// Fetches one forecast. Never throws: the chart renders whatever the market shows
// and the layer simply stays hidden when the result is idle or errored.
export async function fetchKronos({
  root, tf, bars, enabled, horizon = 30, fetchImpl = globalThis.fetch,
}) {
  if (!kronosEligible(tf, enabled)) return { status: 'idle' };
  const key = kronosKey(root, tf, bars, horizon);
  const url = `/api/kronos?symbol=${encodeURIComponent(root)}&tf=${tf}&horizon=${horizon}`;
  try {
    const r = await fetchImpl(url, { cache: 'no-store' });
    const d = await r.json().catch(() => ({}));
    return r.ok
      ? { status: 'ready', key, ...d }
      : { status: 'error', key, error: d.error || `http ${r.status}` };
  } catch (e) {
    return { status: 'error', key, error: String((e && e.message) || e) };
  }
}
