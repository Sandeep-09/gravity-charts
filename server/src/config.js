// Runtime configuration. Every value can be overridden with an environment variable.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.resolve(here, '..');
const env = process.env;
const num = (k, d) => (env[k] !== undefined && env[k] !== '' && Number.isFinite(+env[k]) ? +env[k] : d);

export const CONFIG = {
  host: env.GC_HOST || '127.0.0.1',
  port: num('GC_PORT', 8791),
  serverDir: SERVER_DIR,
  dataDir: env.GC_DATA_DIR || path.join(SERVER_DIR, 'data'),
  webDir: env.GC_WEB_DIR || path.resolve(SERVER_DIR, '..', 'web'),
  marketScope: env.GC_MARKET_SCOPE === 'nse' ? 'nse' : 'all',
  probeDir: env.GC_PROBE_DIR || '/home/hermes/MotiveWave Extensions/logs/DataProbe',
  contractsFile: env.GC_CONTRACTS_FILE || '/etc/probe-contracts.json',
  tradesDb: env.GC_TRADES_DB || '/home/hermes/orderflow/data/trades.db',
  extractedTradesDir: env.GC_EXTRACTED_TRADES || '/home/hermes/projects/bigtrades-tap/work/trades',
  retentionDays: num('GC_RETENTION_DAYS', 14),
  heatBackfillHours: num('GC_HEAT_BACKFILL_HOURS', 6),
  archiveDir: env.GC_ARCHIVE_DIR || '/home/hermes/probe-archive/events', // probe-zstd day packs (read-only)
  zstHeatDays: num('GC_ZST_HEAT_DAYS', 14),           // how many UTC days of packs to replay for heatmap history
  zstdBin: env.GC_ZSTD || '/usr/bin/zstd',
  backfillCpu: num('GC_BACKFILL_CPU', 0.35),         // fraction of one core the backfill process may use
  backfillEnabled: env.GC_BACKFILL !== '0',
  heatRangeTicks: num('GC_HEAT_RANGE', 400),         // stored heatmap half-range around mid, in ticks
  bookPostMs: num('GC_BOOK_POST_MS', 100),           // book frames at most 10 per second
  pollMs: num('GC_POLL_MS', 100),                    // live file polling
  tradePushMs: num('GC_TRADE_PUSH_MS', 50),         // how often buffered live trades are pushed to browsers
  mboEnabled: env.GC_MBO !== '0',                    // order-by-order engine (its own thread and database file)
  mboRetentionDays: Math.max(1, num('GC_MBO_RETENTION_DAYS', 7)),
  mboHeapMb: Math.max(64, num('GC_MBO_HEAP_MB', 384)), // the engine thread is stopped and restarted above this
  mboSettings: env.GC_MBO_SETTINGS || '',            // JSON threshold overrides, see src/mbo/settings.js
  dhanStocks: env.GC_DHAN_STOCKS !== '0',
  dhanCashOnly: env.GC_DHAN_CASH_ONLY === '1',
  dhanUniverseFile: env.GC_DHAN_UNIVERSE_FILE || path.join(env.GC_DATA_DIR || path.join(SERVER_DIR, 'data'), 'dhan-universe.json'),
  dhanUniverseLimit: Math.max(0, num('GC_DHAN_UNIVERSE_LIMIT', 0)),
  dhanMaxSockets: Math.max(1, Math.min(4, num('GC_DHAN_MAX_SOCKETS', 4))),
  dhanDepth20Max: Math.max(0, Math.min(50, num('GC_DHAN_DEPTH20_MAX', 50))),
  dhanHistoryRps: Math.max(.1, Math.min(3, num('GC_DHAN_HISTORY_RPS', 3))),
  dhanStockHistoryDays: Math.max(1, Math.min(90, num('GC_DHAN_STOCK_HISTORY_DAYS', 7))),
  retentionDaysDhanStocks: num('GC_RETENTION_DAYS_DHAN_STOCKS', 14),
  dhanEnabled: env.GC_DHAN_ENABLED === '1',
  dhanSpotEnabled: env.GC_DHAN_SPOT_ENABLED !== '0',
  dhanClassification: env.GC_DHAN_CLASSIFICATION === 'quote-tick' ? 'quote-tick' : 'tick',
  dhanCredentials: env.GC_DHAN_CREDENTIALS || path.join(os.homedir(), '.config/dhan-mcp/credentials'),
  dhanInstrumentFile: env.GC_DHAN_INSTRUMENT || path.join(env.GC_DATA_DIR || path.join(SERVER_DIR, 'data'), 'dhan-nifty.json'),
};

let niftyCache = null, niftyReadAt = 0;
export function niftyInstrument() {
  if (Date.now() - niftyReadAt > 2000) {
    niftyReadAt = Date.now();
    try { niftyCache = JSON.parse(fs.readFileSync(CONFIG.dhanInstrumentFile, 'utf8')); } catch { /* resolution pending */ }
  }
  return niftyCache;
}
export function saveNiftyInstrument(instrument) {
  fs.mkdirSync(path.dirname(CONFIG.dhanInstrumentFile), { recursive: true });
  fs.writeFileSync(CONFIG.dhanInstrumentFile + '.tmp', JSON.stringify(instrument) + '\n', { mode: 0o644 });
  fs.renameSync(CONFIG.dhanInstrumentFile + '.tmp', CONFIG.dhanInstrumentFile);
  niftyCache = instrument; niftyReadAt = Date.now();
}

// Public NSE INDEX row verified in Dhan's official compact master on 2026-11-12.
// INDEX ticks are already in index points, unlike the derivative tick column.
// https://images.dhan.co/api-data/api-scrip-master.csv
export const NIFTY_SPOT_INSTRUMENT = Object.freeze({
  id: 'NIFTY_SPOT', symbol: 'NIFTY_SPOT', root: 'NIFTY_SPOT', name: 'Nifty 50 Index',
  underlying: 'NIFTY', kind: 'INDEX', segment: 'IDX_I', securityId: '13',
  tradingSymbol: 'NIFTY', tick: .05, lotSize: 1, expiry: null,
});

// Static instrument metadata, keyed by root.
export const META = {
  NQ: { name: 'E-mini Nasdaq-100', exchange: 'CME', tick: 0.25, pointValue: 20, decimals: 2, rthOpen: '09:30', rthClose: '16:00' },
  GC: { name: 'Gold', exchange: 'COMEX', tick: 0.1, pointValue: 100, decimals: 1, rthOpen: '08:20', rthClose: '13:30' },
  NIFTY: { name: 'Nifty 50 Futures', exchange: 'NSE', get tick() { return niftyInstrument()?.tick || .1; },
    get pointValue() { return niftyInstrument()?.lotSize || 65; }, get lotSize() { return niftyInstrument()?.lotSize || 65; },
    decimals: 2, rthOpen: '09:15', rthClose: '15:30', tz: 'Asia/Kolkata', open: '09:15', close: '15:30',
    currency: 'INR', provider: 'Dhan', quantityUnit: 'lots', orderFlow: 'estimated', bookType: 'MBP' },
  NIFTY_SPOT: { ...NIFTY_SPOT_INSTRUMENT, exchange: 'NSE', pointValue: 1, decimals: 2,
    rthOpen: '09:15', rthClose: '15:30', tz: 'Asia/Kolkata', open: '09:15', close: '15:30',
    currency: 'INR', provider: 'Dhan', quantityUnit: 'unavailable', orderFlow: 'unavailable',
    volumeAvailable: false, oiAvailable: false, depthAvailable: false, footprintAvailable: false,
    bookType: 'unavailable', depthLevels: 0 },
};

export const TFS = [1, 5, 10, 15, 30, 60, 120, 180, 300, 600, 900, 1800, 3600, 7200, 14400, 86400];

export { rootOf, isContract, tickOf } from './registry.js';
