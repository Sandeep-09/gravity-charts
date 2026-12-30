// Pure suggested-level computation for Alerts: Prior High, Prior Low, POC, VAH, VAL.
// Follows AGENTS.md rules 6 & 7:
//  - Never invents market data; returns explicit disabled/unavailable status with a one-line reason.
//  - Index symbols have price only: volume profile levels (POC, VAH, VAL) are explicitly unavailable.
//  - Prior session High/Low uses web/src/indicators/lib/coverage.js so mid-session history stays blank rather than wrong.
//  - Volume Value Area follows CONTRACT.md: start at POC (highest total volume), add larger neighbour (tie -> below) until va * total.
import { anchoredPeriods, barOpens, barStep, priorPeriods } from '../../indicators/lib/coverage.js';

export const VALUE_AREA_FRACTION = 0.7;

/**
 * Compute POC, VAH, VAL from sorted [[pt, sellVol, buyVol], ...] rows per CONTRACT.md.
 * Tie on POC goes to the first (lowest price) tick; tie on value-area expansion goes to the row below.
 */
export function computeValueAreaFromRows(rows, va = VALUE_AREA_FRACTION) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const clean = rows
    .filter(r => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]) && Number.isFinite(r[2]) && (r[1] + r[2]) > 0)
    .sort((a, b) => a[0] - b[0]);
  if (!clean.length) return null;
  let total = 0, pi = 0, best = -1;
  for (let i = 0; i < clean.length; i++) {
    const t = clean[i][1] + clean[i][2];
    total += t;
    if (t > best) { best = t; pi = i; }
  }
  if (!(total > 0)) return null;
  let lo = pi, hi = pi, acc = clean[pi][1] + clean[pi][2];
  while (acc < va * total && (lo > 0 || hi < clean.length - 1)) {
    const below = lo > 0 ? clean[lo - 1][1] + clean[lo - 1][2] : -1;
    const above = hi < clean.length - 1 ? clean[hi + 1][1] + clean[hi + 1][2] : -1;
    if (below >= above) { lo--; acc += below; }
    else { hi++; acc += above; }
  }
  return { poc: clean[pi][0], vah: clean[hi][0], val: clean[lo][0], total };
}

/** Aggregate footprint rows across a slice of bars and compute POC / VAH / VAL. */
export function profileFromBarFootprints(bars, tick, va = VALUE_AREA_FRACTION) {
  if (!Array.isArray(bars) || !bars.length || !(tick > 0)) return null;
  const map = new Map();
  for (const b of bars) {
    const fp = b?.fp;
    if (!Array.isArray(fp) || !fp.length) continue;
    for (const row of fp) {
      if (!Array.isArray(row) || !Number.isFinite(row[0])) continue;
      const sell = Number.isFinite(row[1]) && row[1] > 0 ? row[1] : 0;
      const buy = Number.isFinite(row[2]) && row[2] > 0 ? row[2] : 0;
      if (!sell && !buy) continue;
      let cur = map.get(row[0]);
      if (!cur) map.set(row[0], cur = [0, 0]);
      cur[0] += sell; cur[1] += buy;
    }
  }
  if (!map.size) return null;
  const rows = [...map.entries()].map(([pt, [sell, buy]]) => [pt, sell, buy]);
  const res = computeValueAreaFromRows(rows, va);
  if (!res) return null;
  return { ...res, tick };
}

function roundPrice(v, decimals = 2) {
  return Number.isFinite(v) ? +v.toFixed(decimals) : null;
}

/**
 * Compute suggested alert levels for a symbol.
 * Inputs:
 *   - `root`: symbol root (e.g. 'NQ', 'GC', 'NIFTY', 'NIFTY_SPOT', 'EQ:RELIANCE')
 *   - `meta`: symbol metadata `{ tick, decimals, kind, volumeAvailable }`
 *   - `bars`: loaded chart bars (ascending by `t`)
 *   - `tf`: chart timeframe in seconds
 *   - `hours`: optional 1h bars covering the prior session
 *   - `sessionProfile`: optional authoritative profile snapshot `{ status, poc, vah, val, tick, total, rows }`
 *   - `va`: value area fraction (default 0.7)
 * Returns array of 5 entries: `priorHigh`, `priorLow`, `poc`, `vah`, `val`, each with:
 *   `{ id, label, shortLabel, price, available, reason, group }`
 */
export function computeSuggestedLevels({ root = '', meta = {}, bars = [], tf = 300, hours = null, sessionProfile = null, va = VALUE_AREA_FRACTION } = {}) {
  const decimals = Number.isInteger(meta?.decimals) ? meta.decimals : 2;
  const tick = Number.isFinite(meta?.tick) && meta.tick > 0 ? meta.tick : 0.25;
  const isIndex = meta?.kind === 'INDEX' || meta?.volumeAvailable === false || root === 'NIFTY_SPOT';

  // 1. Prior session high & low via coverage.js (strictly blank when prior session is not whole)
  let priorHigh = null, priorLow = null, priorReason = 'No bars loaded';
  if (Array.isArray(bars) && bars.length > 0) {
    const step = barStep(bars, tf);
    const layout = barOpens(bars, step, root);
    const sessions = anchoredPeriods(bars, 'session', root, step, layout);
    const priors = priorPeriods(sessions, 'session', root, hours);
    const prior = priors.length ? priors[priors.length - 1] : null;
    if (prior && prior.whole && Number.isFinite(prior.h) && Number.isFinite(prior.l)) {
      priorHigh = roundPrice(prior.h, decimals);
      priorLow = roundPrice(prior.l, decimals);
      priorReason = '';
    } else {
      priorReason = 'Prior session not fully loaded';
    }
  }

  // 2. POC, VAH, VAL (disabled on index / no-volume symbols)
  let poc = null, vah = null, val = null, profReason = '';
  if (isIndex) {
    profReason = 'Index symbol has price only (no volume profile)';
  } else if (sessionProfile && (sessionProfile.status === 'ready' || sessionProfile.status === 'stale' || (sessionProfile.poc != null && sessionProfile.total > 0))) {
    const pTick = Number.isFinite(sessionProfile.tick) && sessionProfile.tick > 0 ? sessionProfile.tick : tick;
    if (Number.isFinite(sessionProfile.poc)) poc = roundPrice(sessionProfile.poc * pTick, decimals);
    if (Number.isFinite(sessionProfile.vah)) vah = roundPrice(sessionProfile.vah * pTick, decimals);
    if (Number.isFinite(sessionProfile.val)) val = roundPrice(sessionProfile.val * pTick, decimals);
    if (poc == null) profReason = 'Session volume profile is empty';
  } else if (sessionProfile && sessionProfile.status === 'loading') {
    profReason = 'Loading session profile…';
  } else if (Array.isArray(bars) && bars.length > 0) {
    // Fallback to recorded session footprint rows ONLY when the session's start is known (never mid-session partial)
    const step = barStep(bars, tf);
    const layout = barOpens(bars, step, root);
    const sessions = anchoredPeriods(bars, 'session', root, step, layout);
    const cur = sessions.at(-1);
    const prev = sessions.length >= 2 ? sessions[sessions.length - 2] : null;
    const chosen = cur?.startKnown ? cur : (prev?.whole ? prev : null);
    if (chosen) {
      const slice = bars.slice(chosen.first, chosen.last + 1);
      const fpProf = profileFromBarFootprints(slice, tick, va);
      if (fpProf) {
        poc = roundPrice(fpProf.poc * tick, decimals);
        vah = roundPrice(fpProf.vah * tick, decimals);
        val = roundPrice(fpProf.val * tick, decimals);
      } else {
        profReason = 'Volume profile unavailable';
      }
    } else {
      profReason = 'Session open not loaded for volume profile';
    }
  } else {
    profReason = 'Volume profile unavailable';
  }

  return [
    { id: 'priorHigh', label: 'Prior High', shortLabel: 'PDH', price: priorHigh, available: priorHigh != null, reason: priorHigh != null ? '' : priorReason, group: 'session' },
    { id: 'priorLow', label: 'Prior Low', shortLabel: 'PDL', price: priorLow, available: priorLow != null, reason: priorLow != null ? '' : priorReason, group: 'session' },
    { id: 'poc', label: 'POC', shortLabel: 'POC', price: poc, available: poc != null, reason: poc != null ? '' : profReason, group: 'profile' },
    { id: 'vah', label: 'Value Area High', shortLabel: 'VAH', price: vah, available: vah != null, reason: vah != null ? '' : profReason, group: 'profile' },
    { id: 'val', label: 'Value Area Low', shortLabel: 'VAL', price: val, available: val != null, reason: val != null ? '' : profReason, group: 'profile' },
  ];
}
