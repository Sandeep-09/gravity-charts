// Offline derived-data migration. Stop the chart writer before --apply. Canonical
// prices/quantities/IDs stay intact, and every replaced estimate is retained for rollback.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { TradeWriter, tx } from './db.js';
import { tickOf, rootOf, isContract } from './config.js';
import { IST_OFFSET, tickRuleSide } from './dhan-protocol.js';

export function reclassifyDhan(db, { apply = false } = {}) {
  const symbols = db.prepare("SELECT DISTINCT sym FROM min WHERE sym GLOB 'NIFTY*'").all()
    .map(r => r.sym).filter(sym => isContract(sym) && rootOf(sym) === 'NIFTY');
  const select = db.prepare("SELECT session,seq,sym,ts,price,size,side FROM trades WHERE sym=? AND session LIKE 'dhan:%' ORDER BY ts,session,seq");
  const changed = [], ranges = new Map();
  let inspected = 0, totalLots = 0;
  for (const sym of symbols) {
    let previousPrice = null, side = 1, day = null;
    for (const row of select.iterate(sym)) {
      const currentDay = Math.floor((row.ts + IST_OFFSET) / 86400000);
      if (day !== currentDay) { previousPrice = null; side = 1; day = currentDay; }
      side = tickRuleSide(row.price, previousPrice, side); previousPrice = row.price;
      inspected++; totalLots += row.size;
      if (side === row.side) continue;
      changed.push({ ...row, newSide: side });
      const range = ranges.get(sym) || [row.ts, row.ts];
      range[0] = Math.min(range[0], row.ts); range[1] = Math.max(range[1], row.ts); ranges.set(sym, range);
    }
  }
  const report = { algorithm: 'tick-v1', apply, inspected, changed: changed.length, totalLots, symbols: [...ranges.keys()] };
  if (!apply || !changed.length) return report;
  tx(db, () => {
    db.exec(`CREATE TABLE IF NOT EXISTS dhan_side_audit(
      session TEXT NOT NULL, seq INTEGER NOT NULL, sym TEXT NOT NULL, old_side INTEGER NOT NULL,
      new_side INTEGER NOT NULL, algorithm TEXT NOT NULL, changed_at INTEGER NOT NULL,
      PRIMARY KEY(session,seq,algorithm)) WITHOUT ROWID`);
    const audit = db.prepare('INSERT OR IGNORE INTO dhan_side_audit VALUES(?,?,?,?,?,?,?)');
    const update = db.prepare('UPDATE trades SET side=? WHERE session=? AND seq=? AND sym=?');
    const now = Date.now();
    for (const row of changed) {
      audit.run(row.session, row.seq, row.sym, row.side, row.newSide, 'tick-v1', now);
      update.run(row.newSide, row.session, row.seq, row.sym);
    }
    const writer = new TradeWriter(db, tickOf);
    for (const [sym, [lo, hi]] of ranges) writer.rebuildRange(sym, Math.floor(lo / 1000) * 1000, Math.floor(hi / 1000) * 1000 + 1000);
  });
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const file = process.argv[2];
  if (!file || file.startsWith('--')) throw new Error('Usage: node src/reclassify-dhan.js DATABASE [--apply]; stop the chart writer before applying');
  const apply = process.argv.includes('--apply');
  const db = new DatabaseSync(path.resolve(file), { readOnly: !apply, timeout: 10000 });
  try { console.log(JSON.stringify(reclassifyDhan(db, { apply }))); } finally { db.close(); }
}
