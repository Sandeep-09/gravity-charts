// Market data model: normalizes /api/symbols + watchlist feed rows into a unified
// market universe, computes rankings (most active, gainers, losers, breadth),
// sector groupings (only when a sector map is passed in), screener filtering/sorting,
// and measure extraction without ever inventing market data.
import { isNseSymbol } from '../../util.js';
import { isNseFutures } from '../../data/nse-hours.js';
import { computePeriodReturn } from './periods.js';

export const MEASURES = Object.freeze([
  { id: 'volume', label: 'Volume', shortLabel: 'Vol', description: 'Session or 24h traded volume (exact).' },
  { id: 'estValue', label: 'Est. traded value', shortLabel: 'Est. val', estimate: true, description: 'Last price × volume (or reported turnover when present). Estimated when turnover is absent.' },
  { id: 'absChange', label: '|Change %|', shortLabel: '|Chg %|', description: 'Absolute percentage move for the selected period. Includes price-only indices.' },
  { id: 'absDelta', label: '|Captured delta|', shortLabel: '|Delta|', estimate: true, description: 'Absolute captured session delta (trade side estimated on NSE).' },
  { id: 'equal', label: 'Equal weight', shortLabel: 'Equal', description: 'Equal tile area for every symbol in view.' },
]);

export const COLUMN_SETS = Object.freeze({
  overview: {
    id: 'overview',
    label: 'Overview',
    columns: ['pin', 'symbol', 'exchange', 'last', 'chg', 'chgPct', 'volume', 'estValue'],
  },
  performance: {
    id: 'performance',
    label: 'Performance',
    columns: ['pin', 'symbol', 'last', 'chgPct', 'ret1H', 'ret1W', 'ret1M', 'retYTD'],
  },
  orderflow: {
    id: 'orderflow',
    label: 'Flow & Depth',
    columns: ['pin', 'symbol', 'last', 'chgPct', 'volume', 'dayDelta', 'depthLevels', 'flowMode', 'oi'],
  },
  contract: {
    id: 'contract',
    label: 'Contract',
    columns: ['pin', 'symbol', 'contract', 'exchange', 'kind', 'tick', 'unitSpec', 'decimals', 'dataMode'],
  },
});

export const COLUMN_DEFS = Object.freeze({
  pin: { id: 'pin', label: '★', title: 'Pinned', align: 'center', sortable: true },
  symbol: { id: 'symbol', label: 'Symbol', title: 'Symbol and name', align: 'left', sortable: true },
  contract: { id: 'contract', label: 'Contract', title: 'Exchange contract code', align: 'left', sortable: true },
  exchange: { id: 'exchange', label: 'Exchange', title: 'Exchange', align: 'left', sortable: true },
  kind: { id: 'kind', label: 'Type', title: 'Instrument type', align: 'left', sortable: true },
  sector: { id: 'sector', label: 'Sector', title: 'Sector (from supplied sector map)', align: 'left', sortable: true },
  last: { id: 'last', label: 'Last', title: 'Last traded price', align: 'right', sortable: true },
  chg: { id: 'chg', label: 'Chg', title: 'Session price change', align: 'right', sortable: true },
  chgPct: { id: 'chgPct', label: 'Chg %', title: 'Change % for active period', align: 'right', sortable: true },
  volume: { id: 'volume', label: 'Volume', title: 'Session / 24h volume', align: 'right', sortable: true },
  estValue: { id: 'estValue', label: 'Value (est.)', title: 'Turnover or estimated traded value', align: 'right', sortable: true },
  ret1H: { id: 'ret1H', label: '1H %', title: '1-hour return (when bar history supports it)', align: 'right', sortable: true, period: '1H' },
  ret1W: { id: 'ret1W', label: '1W %', title: '1-week return (when bar history supports it)', align: 'right', sortable: true, period: '1W' },
  ret1M: { id: 'ret1M', label: '1M %', title: '1-month return (when bar history supports it)', align: 'right', sortable: true, period: '1M' },
  retYTD: { id: 'retYTD', label: 'YTD %', title: 'Year-to-date return (when bar history reaches year start)', align: 'right', sortable: true, period: 'YTD' },
  dayDelta: { id: 'dayDelta', label: 'Delta', title: 'Captured session delta (estimated on NSE)', align: 'right', sortable: true },
  depthLevels: { id: 'depthLevels', label: 'Depth', title: 'Order book depth levels', align: 'right', sortable: true },
  flowMode: { id: 'flowMode', label: 'Order flow', title: 'Order flow capability', align: 'left', sortable: true },
  oi: { id: 'oi', label: 'Open Int.', title: 'Open interest (when carried)', align: 'right', sortable: true },
  tick: { id: 'tick', label: 'Tick', title: 'Minimum price increment', align: 'right', sortable: true },
  unitSpec: { id: 'unitSpec', label: 'Lot / Pt Val', title: 'Lot size or point value', align: 'right', sortable: false },
  decimals: { id: 'decimals', label: 'Dec', title: 'Price decimals', align: 'right', sortable: true },
  dataMode: { id: 'dataMode', label: 'Feed', title: 'Data fidelity', align: 'left', sortable: true },
});

const finite = v => (typeof v === 'number' && Number.isFinite(v)) ? v : null;

export function inferKind(meta) {
  if (meta?.kind === 'EQ' || meta?.kind === 'FUT' || meta?.kind === 'INDEX') return meta.kind;
  const id = String(meta?.id || meta?.root || meta?.symbol || '');
  if (id === 'NIFTY_SPOT' || meta?.volumeAvailable === false) return 'INDEX';
  if (/^EQ:[^\s:]+$/.test(id)) return 'EQ';
  return 'FUT';
}

export function kindLabel(kind) {
  return kind === 'EQ' ? 'Cash equity' : kind === 'INDEX' ? 'Index' : 'Futures';
}

export function shortKindLabel(kind) {
  return kind === 'EQ' ? 'EQ' : kind === 'INDEX' ? 'IDX' : 'FUT';
}

export function lookupSector(sectorMap, item) {
  if (!sectorMap) return null;
  const get = sectorMap instanceof Map
    ? (k => sectorMap.get(k))
    : (typeof sectorMap === 'object' ? (k => (Object.hasOwn(sectorMap, k) ? sectorMap[k] : undefined)) : null);
  if (!get) return null;
  const candidates = [item.id, item.root, item.underlying, item.symbol, item.displaySymbol];
  for (const key of candidates) {
    if (!key) continue;
    const val = get(key);
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return null;
}

export function hasSectorMap(sectorMap) {
  if (!sectorMap) return false;
  if (sectorMap instanceof Map) return sectorMap.size > 0;
  if (typeof sectorMap === 'object') return Object.keys(sectorMap).length > 0;
  return false;
}

/**
 * Determine honest data capability & provenance from symbol metadata.
 * - CME NQ/GC: exact order-by-order (MBO)
 * - NSE futures & stocks: MBP sizes per price only, trade side estimated
 * - Index: price only (no volume, no flow, no depth)
 */
export function resolveDataCapabilities(meta, watch) {
  const kind = inferKind(meta);
  const isIndex = kind === 'INDEX' || meta?.volumeAvailable === false;
  const nse = isNseSymbol(meta) || meta?.provider === 'Dhan' || meta?.exchange === 'NSE';
  if (isIndex) {
    return {
      isIndex: true,
      volumeAvailable: false,
      flowMode: 'unavailable',
      flowLabel: 'Price only',
      flowEstimate: false,
      bookMode: 'unavailable',
      bookLabel: 'None (index)',
      depthLevels: 0,
      tradeSide: 'unavailable',
      providerLabel: nse ? 'Dhan · NSE Index' : `${meta?.exchange || 'Index'} · Index`,
    };
  }
  if (nse) {
    const rawFlow = watch?.flowCoverage ?? meta?.orderFlow ?? meta?.flowCoverage;
    const unavailable = rawFlow === 'unavailable';
    const depth = finite(watch?.depthLevels) ?? finite(meta?.depthLevels) ?? (isNseFutures(meta) ? 200 : 5);
    return {
      isIndex: false,
      volumeAvailable: meta?.volumeAvailable !== false,
      flowMode: unavailable ? 'unavailable' : 'estimate',
      flowLabel: unavailable ? 'Unavailable' : 'Estimate (MBP)',
      flowEstimate: !unavailable,
      bookMode: 'mbp',
      bookLabel: `MBP · Depth ${depth}`,
      depthLevels: depth,
      tradeSide: unavailable ? 'unavailable' : 'estimate',
      providerLabel: `Dhan · NSE ${kind === 'EQ' ? 'Cash' : 'F&O'}`,
    };
  }
  const depth = finite(watch?.depthLevels) ?? finite(meta?.depthLevels) ?? 100;
  return {
    isIndex: false,
    volumeAvailable: meta?.volumeAvailable !== false,
    flowMode: 'exact',
    flowLabel: 'Exact (MBO)',
    flowEstimate: false,
    bookMode: 'mbo',
    bookLabel: `MBO · Depth ${depth}`,
    depthLevels: depth,
    tradeSide: 'exact',
    providerLabel: `Rithmic · ${meta?.exchange || 'CME'}`,
  };
}

/**
 * Normalize one symbol from /api/symbols metadata + optional watchlist row + optional sectorMap.
 */
export function normalizeSymbol(meta, watch = null, { sectorMap = null, pins = null } = {}) {
  const src = { ...(meta || {}), ...(watch || {}) };
  const id = src.id || src.root || src.symbol || '';
  const root = meta?.root || src.root || id;
  const kind = inferKind({ ...meta, ...watch, id, root });
  const underlying = src.underlying || (kind === 'EQ' ? id.replace(/^EQ:/, '') : root);
  const displaySymbol = id === 'NIFTY_SPOT'
    ? 'NIFTY 50'
    : kind === 'EQ'
      ? underlying
      : (meta?.root || root);
  const contract = meta?.symbol || src.symbol || id;
  const exchange = src.exchange || (isNseSymbol(src) || kind === 'EQ' ? 'NSE' : 'CME');
  const decimals = Number.isInteger(src.decimals) ? src.decimals : (root === 'GC' ? 1 : 2);
  const tick = finite(src.tick) ?? (kind === 'INDEX' ? 0.05 : kind === 'EQ' ? 0.05 : root === 'GC' ? 0.1 : 0.25);

  const caps = resolveDataCapabilities({ ...meta, kind, id, root, exchange }, watch);
  const last = finite(watch?.ltp) ?? finite(src.ltp) ?? finite(src.lastPrice);
  const prevClose = finite(watch?.prevClose) ?? finite(src.prevClose);
  let chg = finite(watch?.chg) ?? finite(src.chg);
  let chgPct = finite(watch?.chgPct) ?? finite(src.chgPct);
  if (chg == null && last != null && prevClose != null) chg = last - prevClose;
  if (chgPct == null && last != null && prevClose != null && prevClose > 0) chgPct = ((last - prevClose) / prevClose) * 100;

  const chgReference = watch?.chgReference || src.chgReference || null;
  const changeIsEstimate = chgReference === 'broker_previous_session_close';

  const dayVolume = caps.volumeAvailable ? (finite(watch?.dayVolume) ?? finite(src.dayVolume)) : null;
  const dayDelta = caps.isIndex ? null : (finite(watch?.dayDelta) ?? finite(src.dayDelta));
  const oi = caps.isIndex ? null : (finite(watch?.oi) ?? finite(src.oi));
  const quantityUnit = caps.isIndex
    ? null
    : (src.quantityUnit || (kind === 'EQ' ? 'shares' : (isNseSymbol(src) ? 'lots' : 'contracts')));
  const pointValue = finite(src.pointValue);
  const lotSize = finite(src.lotSize);
  const displayVolumeDivisor = finite(src.displayVolumeDivisor);

  const turnover = caps.volumeAvailable ? (finite(watch?.turnover) ?? finite(src.turnover) ?? finite(src.tradedValue)) : null;
  let estValue = turnover;
  let estValueIsEstimate = false;
  if (estValue == null && caps.volumeAvailable && last != null && dayVolume != null && dayVolume >= 0) {
    let mult = 1;
    if (kind === 'FUT') {
      if (pointValue != null && pointValue > 0) mult = pointValue;
      else if (displayVolumeDivisor != null && displayVolumeDivisor > 0) mult = displayVolumeDivisor;
      else if (lotSize != null && lotSize > 0 && quantityUnit === 'lots') mult = lotSize;
    }
    estValue = last * dayVolume * mult;
    estValueIsEstimate = true;
  }

  const pinSet = pins instanceof Set ? pins : Array.isArray(pins) ? new Set(pins) : null;
  const item = {
    id,
    root,
    symbol: contract,
    underlying,
    displaySymbol,
    name: src.name || underlying || id,
    exchange,
    provider: src.provider || (exchange === 'NSE' ? 'Dhan' : 'Rithmic'),
    tz: src.tz || src.session?.tz || (exchange === 'NSE' ? 'Asia/Kolkata' : 'America/New_York'),
    kind,
    tick,
    decimals,
    pointValue,
    lotSize,
    displayVolumeDivisor,
    quantityUnit,
    expiry: src.expiry || null,
    session: src.session || null,
    mbo: src.mbo || null,
    last,
    lastTs: finite(watch?.lastTs) ?? finite(src.lastTs),
    lastQuoteAgeMs: finite(watch?.lastQuoteAgeMs) ?? finite(src.lastQuoteAgeMs),
    prevClose,
    dayOpen: finite(watch?.dayOpen) ?? finite(src.dayOpen) ?? finite(src.open),
    dayHigh: finite(watch?.dayHigh) ?? finite(src.dayHigh) ?? finite(src.high),
    dayLow: finite(watch?.dayLow) ?? finite(src.dayLow) ?? finite(src.low),
    chg,
    chgPct,
    chgReference,
    changeIsEstimate,
    dayVolume,
    dayDelta,
    oi,
    turnover,
    estValue,
    estValueIsEstimate,
    returns: src.returns && typeof src.returns === 'object' ? src.returns : null,
    pinned: pinSet ? (pinSet.has(id) || pinSet.has(root)) : Boolean(src.pinned),
    sector: null,
    ...caps,
    rawMeta: meta || null,
    rawWatch: watch || null,
  };
  item.sector = lookupSector(sectorMap, item);
  return item;
}

/**
 * Merge /api/symbols list and watchlist map/array into deduplicated normalized items.
 * Watchlist entries enrich matching /api/symbols entries or add cash EQ rows that only exist in watchlist.
 */
export function buildMarketUniverse({ symbols = [], watchlist = [], sectorMap = null, pins = [] } = {}) {
  const pinSet = new Set(Array.isArray(pins) ? pins : []);
  const symList = symbols instanceof Map ? [...symbols.values()] : Array.isArray(symbols) ? symbols : [];
  const watchMap = new Map();
  const watchEntries = watchlist instanceof Map ? [...watchlist.values()] : Array.isArray(watchlist) ? watchlist : [];
  for (const row of watchEntries) {
    if (!row) continue;
    const key = row.id || row.root || row.symbol;
    if (key) watchMap.set(key, row);
  }

  const byId = new Map();
  for (const meta of symList) {
    if (!meta) continue;
    const id = meta.id || meta.root || meta.symbol;
    if (!id) continue;
    const watch = watchMap.get(id) || watchMap.get(meta.root) || null;
    byId.set(id, normalizeSymbol(meta, watch, { sectorMap, pins: pinSet }));
  }
  for (const [id, watch] of watchMap) {
    if (byId.has(id)) continue;
    // Skip stock FUT:* duplicate rows when a cash EQ:* watchlist exists (matches watchlist.js convention).
    if (/^FUT:[^\s:]+$/.test(id)) continue;
    byId.set(id, normalizeSymbol(null, watch, { sectorMap, pins: pinSet }));
  }

  return [...byId.values()].sort((a, b) => a.displaySymbol.localeCompare(b.displaySymbol) || a.id.localeCompare(b.id));
}

/**
 * Return the numeric sizing measure value for a tile, plus whether it is an estimate
 * and a reason if unavailable.
 */
export function resolveMeasureValue(item, measureId, periodId = 'session', bars = null) {
  if (measureId === 'equal') return { value: 1, estimate: false, reason: null };
  if (measureId === 'volume') {
    if (item.isIndex || !item.volumeAvailable) return { value: null, estimate: false, reason: 'Index symbol (price only — no volume)' };
    if (item.dayVolume == null || item.dayVolume <= 0) return { value: null, estimate: false, reason: 'No volume reported' };
    return { value: item.dayVolume, estimate: false, reason: null };
  }
  if (measureId === 'estValue') {
    if (item.isIndex || !item.volumeAvailable) return { value: null, estimate: false, reason: 'Index symbol (price only — no traded value)' };
    if (item.estValue == null || item.estValue <= 0) return { value: null, estimate: false, reason: 'Missing price or volume' };
    return { value: item.estValue, estimate: item.estValueIsEstimate, reason: null };
  }
  if (measureId === 'absChange') {
    const pct = computePeriodReturn(item, periodId, bars).value;
    if (pct == null) return { value: null, estimate: false, reason: 'Change unavailable for this period' };
    // Avoid zero area for flat symbols while keeping strict ordering; flat items get tiny floor ONLY if none move,
    // otherwise flat items are excluded cleanly as 0% move? Wait: never invent values — 0 is 0 (omitted from |chg| sizing).
    if (Math.abs(pct) === 0) return { value: null, estimate: false, reason: '0.00% move (zero magnitude)' };
    return { value: Math.abs(pct), estimate: item.changeIsEstimate && periodId === 'session', reason: null };
  }
  if (measureId === 'absDelta') {
    if (item.isIndex) return { value: null, estimate: false, reason: 'Index symbol (price only)' };
    if (item.dayDelta == null || Math.abs(item.dayDelta) === 0) return { value: null, estimate: false, reason: 'No captured delta reported' };
    return { value: Math.abs(item.dayDelta), estimate: item.flowEstimate, reason: null };
  }
  return { value: null, estimate: false, reason: 'Unknown measure' };
}

/**
 * Check which tile sizing measures are usable for the given universe.
 */
export function evaluateMeasureSupport(items, periodId = 'session', barsById = null) {
  return MEASURES.map(m => {
    let available = 0;
    let hasEstimate = false;
    for (const item of items) {
      const bars = barsById?.get ? barsById.get(item.id) : barsById?.[item.id];
      const r = resolveMeasureValue(item, m.id, periodId, bars);
      if (r.value != null && r.value > 0) {
        available++;
        if (r.estimate) hasEstimate = true;
      }
    }
    const supported = available > 0;
    let reason = null;
    if (!supported) {
      if (m.id === 'volume') reason = 'No symbols in view carry volume data.';
      else if (m.id === 'estValue') reason = 'No symbols in view carry both price and volume.';
      else if (m.id === 'absDelta') reason = 'No symbols in view carry captured delta.';
      else if (m.id === 'absChange') reason = 'No non-zero changes available for the selected period.';
      else reason = 'No symbols available.';
    }
    return { ...m, supported, available, estimate: hasEstimate, reason };
  });
}

/**
 * Compute overview rankings (most active, gainers, losers) and market breadth.
 */
export function computeOverview(items, { periodId = 'session', barsById = null, limit = 8, activityBy = 'volume' } = {}) {
  const enriched = items.map(item => {
    const bars = barsById?.get ? barsById.get(item.id) : barsById?.[item.id];
    const ret = computePeriodReturn(item, periodId, bars);
    return { item, chgPct: ret.value, chgEstimate: ret.estimate };
  });

  let advancers = 0, decliners = 0, unchanged = 0, noChange = 0;
  const pctValues = [];
  let eqCount = 0, futCount = 0, idxCount = 0;
  for (const e of enriched) {
    if (e.item.kind === 'EQ') eqCount++;
    else if (e.item.kind === 'INDEX') idxCount++;
    else futCount++;
    if (e.chgPct == null) { noChange++; continue; }
    pctValues.push(e.chgPct);
    if (e.chgPct > 0) advancers++;
    else if (e.chgPct < 0) decliners++;
    else unchanged++;
  }
  pctValues.sort((a, b) => a - b);
  const medianPct = pctValues.length
    ? (pctValues.length % 2 === 1
      ? pctValues[(pctValues.length - 1) >> 1]
      : (pctValues[pctValues.length / 2 - 1] + pctValues[pctValues.length / 2]) / 2)
    : null;
  const avgPct = pctValues.length ? pctValues.reduce((s, v) => s + v, 0) / pctValues.length : null;

  const activityKey = activityBy === 'estValue' ? 'estValue' : 'dayVolume';
  const mostActive = enriched
    .filter(e => e.item.volumeAvailable && finite(e.item[activityKey]) != null && e.item[activityKey] > 0)
    .sort((a, b) => (b.item[activityKey] - a.item[activityKey]) || a.item.displaySymbol.localeCompare(b.item.displaySymbol))
    .slice(0, limit);

  const gainers = enriched
    .filter(e => e.chgPct != null && e.chgPct > 0)
    .sort((a, b) => (b.chgPct - a.chgPct) || a.item.displaySymbol.localeCompare(b.item.displaySymbol))
    .slice(0, limit);

  const losers = enriched
    .filter(e => e.chgPct != null && e.chgPct < 0)
    .sort((a, b) => (a.chgPct - b.chgPct) || a.item.displaySymbol.localeCompare(b.item.displaySymbol))
    .slice(0, limit);

  const futuresAndIndices = enriched.filter(e => e.item.kind === 'FUT' || e.item.kind === 'INDEX');
  const omittedFromActive = items.filter(it => !it.volumeAvailable || finite(it[activityKey]) == null || it[activityKey] <= 0).length;

  return {
    breadth: {
      total: items.length,
      advancers,
      decliners,
      unchanged,
      noChange,
      eqCount,
      futCount,
      idxCount,
      medianPct,
      avgPct,
    },
    mostActive,
    gainers,
    losers,
    futuresAndIndices,
    omittedFromActive,
    activityBy: activityKey === 'estValue' ? 'estValue' : 'volume',
  };
}

export function defaultScreenerState(saved = {}) {
  const s = {
    search: '',
    kind: 'ALL',
    exchange: 'ALL',
    mover: 'ALL',
    sector: 'ALL',
    minChg: '',
    maxChg: '',
    minVol: '',
    minPrice: '',
    maxPrice: '',
    columnSet: 'overview',
    viewMode: 'list',
    sort: 'volume',
    direction: -1,
    ...(saved && typeof saved === 'object' ? saved : {}),
  };
  if (typeof s.search !== 'string') s.search = '';
  if (!['ALL', 'EQ', 'FUT', 'INDEX'].includes(s.kind)) s.kind = 'ALL';
  if (typeof s.exchange !== 'string' || !s.exchange) s.exchange = 'ALL';
  if (!['ALL', 'GAINERS', 'LOSERS', 'FLAT', 'PINNED'].includes(s.mover)) s.mover = 'ALL';
  if (typeof s.sector !== 'string' || !s.sector) s.sector = 'ALL';
  if (!Object.hasOwn(COLUMN_SETS, s.columnSet)) s.columnSet = 'overview';
  if (!['list', 'charts', 'tiles'].includes(s.viewMode)) s.viewMode = 'list';
  if (!Object.hasOwn(COLUMN_DEFS, s.sort)) s.sort = 'volume';
  s.direction = s.direction === 1 ? 1 : -1;
  return s;
}

const parseBound = v => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Filter and sort symbols for the Screener table / small-chart / tile views.
 */
export function filterScreenerRows(items, state, { periodId = 'session', barsById = null, hasSectors = false } = {}) {
  const s = defaultScreenerState(state);
  const query = s.search.trim().toLocaleLowerCase();
  const minChg = parseBound(s.minChg), maxChg = parseBound(s.maxChg);
  const minVol = parseBound(s.minVol);
  const minPrice = parseBound(s.minPrice), maxPrice = parseBound(s.maxPrice);

  const rows = [];
  for (const item of items) {
    if (s.kind !== 'ALL' && item.kind !== s.kind) continue;
    if (s.exchange !== 'ALL' && item.exchange !== s.exchange) continue;
    if (hasSectors && s.sector !== 'ALL') {
      const sec = item.sector || 'Unassigned';
      if (sec !== s.sector) continue;
    }
    if (query) {
      const hay = `${item.displaySymbol} ${item.symbol} ${item.underlying} ${item.name} ${item.exchange} ${item.sector || ''}`.toLocaleLowerCase();
      if (!hay.includes(query)) continue;
    }

    const bars = barsById?.get ? barsById.get(item.id) : barsById?.[item.id];
    const activeRet = computePeriodReturn(item, periodId, bars);
    const chgPct = activeRet.value;

    if (s.mover === 'PINNED' && !item.pinned) continue;
    if (s.mover === 'GAINERS' && !(chgPct != null && chgPct > 0)) continue;
    if (s.mover === 'LOSERS' && !(chgPct != null && chgPct < 0)) continue;
    if (s.mover === 'FLAT' && !(chgPct != null && chgPct === 0)) continue;

    if (minChg != null && !(chgPct != null && chgPct >= minChg)) continue;
    if (maxChg != null && !(chgPct != null && chgPct <= maxChg)) continue;
    if (minVol != null && !(item.dayVolume != null && item.dayVolume >= minVol)) continue;
    if (minPrice != null && !(item.last != null && item.last >= minPrice)) continue;
    if (maxPrice != null && !(item.last != null && item.last <= maxPrice)) continue;

    rows.push({
      item,
      chgPct,
      chgEstimate: activeRet.estimate,
      ret1H: s.columnSet === 'performance' || s.sort === 'ret1H' ? computePeriodReturn(item, '1H', bars).value : null,
      ret1W: s.columnSet === 'performance' || s.sort === 'ret1W' ? computePeriodReturn(item, '1W', bars).value : null,
      ret1M: s.columnSet === 'performance' || s.sort === 'ret1M' ? computePeriodReturn(item, '1M', bars).value : null,
      retYTD: s.columnSet === 'performance' || s.sort === 'retYTD' ? computePeriodReturn(item, 'YTD', bars).value : null,
    });
  }

  const sortVal = (row, col) => {
    const it = row.item;
    switch (col) {
      case 'pin': return it.pinned ? 1 : 0;
      case 'symbol': return it.displaySymbol;
      case 'contract': return it.symbol;
      case 'exchange': return it.exchange;
      case 'kind': return it.kind;
      case 'sector': return it.sector;
      case 'last': return it.last;
      case 'chg': return it.chg;
      case 'chgPct': return row.chgPct;
      case 'volume': return it.dayVolume;
      case 'estValue': return it.estValue;
      case 'ret1H': return row.ret1H;
      case 'ret1W': return row.ret1W;
      case 'ret1M': return row.ret1M;
      case 'retYTD': return row.retYTD;
      case 'dayDelta': return it.dayDelta;
      case 'depthLevels': return it.depthLevels;
      case 'flowMode': return it.flowLabel;
      case 'oi': return it.oi;
      case 'tick': return it.tick;
      case 'decimals': return it.decimals;
      case 'dataMode': return it.providerLabel;
      default: return it.displaySymbol;
    }
  };

  const dir = s.direction;
  rows.sort((a, b) => {
    const av = sortVal(a, s.sort), bv = sortVal(b, s.sort);
    if (av == null && bv == null) return a.item.displaySymbol.localeCompare(b.item.displaySymbol);
    if (av == null) return 1;
    if (bv == null) return -1;
    const cmp = typeof av === 'string' ? av.localeCompare(bv) : (av - bv);
    return (dir * cmp) || a.item.displaySymbol.localeCompare(b.item.displaySymbol);
  });

  return rows;
}

export function activeColumnsForSet(columnSetId, hasSectors) {
  const base = (COLUMN_SETS[columnSetId] || COLUMN_SETS.overview).columns;
  if (!hasSectors || columnSetId !== 'overview') return base;
  // Insert sector column right after exchange when a sector map is explicitly supplied.
  const out = [...base];
  const idx = out.indexOf('exchange');
  out.splice(idx >= 0 ? idx + 1 : 2, 0, 'sector');
  return out;
}

export function collectFacets(items, hasSectors) {
  const exchanges = [...new Set(items.map(i => i.exchange).filter(Boolean))].sort();
  const kinds = [...new Set(items.map(i => i.kind))].sort();
  const sectors = hasSectors
    ? [...new Set(items.map(i => i.sector || 'Unassigned'))].sort((a, b) => (a === 'Unassigned' ? 1 : b === 'Unassigned' ? -1 : a.localeCompare(b)))
    : [];
  return { exchanges, kinds, sectors };
}

export function formatChangePct(v, estimate = false) {
  if (v == null || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : v < 0 ? '−' : '';
  return `${estimate ? '≈' : ''}${sign}${Math.abs(v).toFixed(2)}%`;
}

export function formatSignedPrice(v, decimals = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : v < 0 ? '−' : '';
  return `${sign}${Math.abs(v).toFixed(decimals)}`;
}

export function formatCompactCurrency(v, exchange = 'NSE') {
  if (v == null || !Number.isFinite(v)) return '—';
  const prefix = exchange === 'NSE' ? '₹' : '$';
  const a = Math.abs(v);
  if (a >= 1e12) return prefix + (v / 1e12).toFixed(2) + 'T';
  if (a >= 1e9) return prefix + (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return prefix + (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return prefix + (v / 1e3).toFixed(1) + 'K';
  return prefix + Math.round(v);
}
