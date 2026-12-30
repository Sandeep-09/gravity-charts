// Caller owns the deduplication window (one set per symbol).
export function alertsFor(events, seen = new Set()) {
  const next = new Set(seen), alerts = [];
  for (const e of events) {
    if (e.id == null || !['large', 'strong', 'stoprun'].includes(e.k)) continue;
    const state = e.k === 'large' ? e.state : e.k === 'strong' ? (e.active ? 'active' : e.end) : 'estimate';
    const id = JSON.stringify([e.k, e.id, state]);
    if (!state || state === 'unknown' || next.has(id)) continue;
    next.add(id);
    alerts.push({ event: e, state });
  }
  return { seen: next, alerts };
}

export function radius(size) { return Math.min(16, Math.max(3, Math.sqrt(size) / 2)); }

// A truncated path cannot tell us when the order left its original price.
export function largeMarks(e, activeUntil, estimate = false) {
  const level = estimate || e.estimate;
  const points = level ? [] : (e.path || []).filter(([t]) => t >= e.t);
  const marks = [{ type: 'appeared', t: e.t, pt: level ? e.pt : e.from ?? e.pt }];
  for (const [t, pt] of points) {
    if (pt !== marks.at(-1).pt || t !== e.t) marks.push({ type: 'moved', t, pt });
  }
  const until = activeUntil ?? e.t2;
  for (let i = 0; i < marks.length; i++) {
    if (!i && !level && e.moves > marks.length - 1) continue;
    if (i === marks.length - 1 && marks[i].pt !== e.pt) continue;
    marks[i].end = marks[i + 1]?.t ?? until;
  }
  if (['pulled', 'traded'].includes(e.state)) marks.push({ type: e.state, t: e.t2, pt: e.pt });
  return marks;
}

// The server filters individual orders. Never compare a level total to that filter.
export function depthSeries() {
  const columns = new Map();
  function put(c) {
    columns.set(c.t, c);
    if (columns.size > 3600) columns.delete(Math.min(...columns.keys()));
  }
  return {
    columns,
    history(rows) {
      for (const c of rows) if (!columns.has(c.t)) put(c);
    },
    live(data) {
      const t = Math.floor(data.t / 1000) * 1000;
      if (!Number.isFinite(t) || data.t < columns.get(t)?.asOf) return;
      put(data.ready === false ? { t, gap: true, asOf: data.t } : { t, asOf: data.t, b: data.b, a: data.a });
    },
  };
}
