import { canonicalQuantity } from './volume-display.js';

export function scannerRows(snapshot, symbols, { query = '', filter = '', sort = 'pace', direction = -1 } = {}) {
  const rows = [];
  for (const raw of snapshot?.rows || []) {
    const meta = symbols.get(raw.root);
    if (!meta || (meta.symbol && raw.symbol !== meta.symbol && raw.symbol !== raw.root)) continue;
    const name = meta.underlying || raw.root.replace(/^EQ:/,'');
    if (!name.toLowerCase().includes(query.trim().toLowerCase())) continue;
    const scale = 1 / canonicalQuantity(raw.root, 1);
    const row = { ...raw, name, stale: snapshot.at - raw.last > 60000 };
    for (const k of ['delta','slope','bigMin']) if (Number.isFinite(row[k])) row[k] *= scale;
    if (filter === 'buy' && !(row.delta > 0) || filter === 'sell' && !(row.delta < 0)) continue;
    if (filter === 'stack' && !row.stacks || filter === 'big' && !row.big || filter === 'active' && row.stale) continue;
    rows.push(row);
  }
  return rows.sort((a,b) => {
    const x = a[sort], y = b[sort];
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return (typeof x === 'string' ? x.localeCompare(y) : x-y) * direction || a.name.localeCompare(b.name);
  });
}
