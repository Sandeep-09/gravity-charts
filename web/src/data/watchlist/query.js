// Watchlist catalog normalization, filtering, sorting, grouping, virtualization math and summary calculations.
import {
  BUILTIN_LIST_ALL,
  BUILTIN_LIST_FNO,
  FLAG_COLORS,
  canonicalSymbolId,
  collapseKey,
  getListById,
  getSectionBucket,
  isStockId,
} from './state.js';

export const ASSET_TYPE_LABELS = {
  EQ: 'Cash equity',
  FUT: 'Futures',
  INDEX: 'Index',
  OTHER: 'Other',
};

const ASSET_TYPE_ORDER = ['EQ', 'FUT', 'INDEX', 'OTHER'];
const FLAG_RANK = Object.fromEntries(FLAG_COLORS.map((c, i) => [c, i]));

export function inferAssetKind(meta = {}, watchRow = null) {
  const id = watchRow?.id || meta?.id || meta?.root || '';
  const kind = watchRow?.kind || meta?.kind;
  if (kind === 'EQ' || /^EQ:[^\s:]+$/.test(id)) return 'EQ';
  if (kind === 'INDEX' || id === 'NIFTY_SPOT') return 'INDEX';
  if (kind === 'FUT' || id === 'NIFTY' || meta?.pointValue != null) return 'FUT';
  if (['CME', 'COMEX', 'NYMEX', 'CBOT'].includes(meta?.exchange)) return 'FUT';
  return 'OTHER';
}

export function inferQuantityUnit(kind, meta = {}, exchange = '') {
  if (kind === 'INDEX' || meta?.volumeAvailable === false) return null;
  if (kind === 'EQ') return 'shares';
  if (meta?.quantityUnit) return meta.quantityUnit;
  if (exchange === 'NSE' || meta?.provider === 'Dhan') return 'lots';
  return 'contracts';
}

export function normalizeCatalogRow(meta = {}, watchRow = null, symState = null) {
  const id = watchRow?.id || meta?.id || meta?.root || '';
  if (!id || /^FUT:[^\s:]+$/.test(id)) return null;
  const kind = inferAssetKind(meta, watchRow);
  const exchange = (watchRow?.exchange || meta?.exchange || (meta?.provider === 'Dhan' ? 'NSE' : '') || '').trim();
  const rawSector = watchRow?.sector ?? meta?.sector ?? null;
  const sector = typeof rawSector === 'string' && rawSector.trim() ? rawSector.trim() : null;
  const volumeAvailable = kind !== 'INDEX' && meta?.volumeAvailable !== false;
  const quantityUnit = inferQuantityUnit(kind, meta, exchange);

  const ltp = firstFinite(watchRow?.ltp, symState?.lastPrice, meta?.lastPrice);
  const prevClose = firstFinite(watchRow?.prevClose, meta?.prevClose);
  const chg = firstFinite(
    watchRow?.chg,
    ltp != null && prevClose != null ? ltp - prevClose : null,
  );
  const chgPct = firstFinite(
    watchRow?.chgPct,
    ltp != null && prevClose != null && prevClose > 0 ? ((ltp - prevClose) / prevClose) * 100 : null,
  );
  const dayVolume = volumeAvailable
    ? firstFinite(watchRow?.dayVolume, meta?.dayVolume)
    : null;
  const dayDelta = volumeAvailable
    ? firstFinite(watchRow?.dayDelta, meta?.dayDelta)
    : null;
  const oi = volumeAvailable
    ? firstFinite(watchRow?.oi, meta?.oi)
    : null;

  const underlying = watchRow?.underlying || meta?.underlying || (id.startsWith('EQ:') ? id.slice(3) : id === 'NIFTY_SPOT' ? 'NIFTY 50' : id);
  const name = watchRow?.name || meta?.name || ASSET_TYPE_LABELS[kind];
  const decimals = Number.isInteger(watchRow?.decimals) ? watchRow.decimals
    : Number.isInteger(meta?.decimals) ? meta.decimals
    : (id === 'GC' ? 1 : 2);
  const flowCoverage = watchRow?.flowCoverage || meta?.flowCoverage || (
    kind === 'INDEX' ? 'unavailable'
      : meta?.provider === 'Dhan' ? 'estimated'
      : ['CME', 'COMEX', 'NYMEX', 'CBOT'].includes(exchange) ? 'exact'
      : 'unavailable'
  );
  const depthLevels = watchRow?.depthLevels ?? meta?.depthLevels ?? (
    kind === 'INDEX' ? 0
      : id === 'NIFTY' ? 200
      : kind === 'EQ' ? 5
      : ['CME', 'COMEX', 'NYMEX', 'CBOT'].includes(exchange) ? 400
      : null
  );

  return {
    id,
    symbol: watchRow?.symbol || meta?.symbol || id,
    underlying,
    name,
    kind,
    assetType: ASSET_TYPE_LABELS[kind] || 'Other',
    exchange: exchange || null,
    sector,
    provider: watchRow?.provider || meta?.provider || (['CME', 'COMEX', 'NYMEX', 'CBOT'].includes(exchange) ? 'Probe' : null),
    decimals,
    tick: firstFinite(watchRow?.tick, meta?.tick),
    lotSize: firstFinite(watchRow?.lotSize, meta?.lotSize),
    pointValue: firstFinite(watchRow?.pointValue, meta?.pointValue),
    quantityUnit,
    volumeAvailable,
    flowCoverage,
    depthLevels,
    session: meta?.session || null,
    ltp,
    prevClose,
    chg,
    chgPct,
    chgReference: watchRow?.chgReference || null,
    dayVolume,
    dayDelta,
    oi,
    lastQuoteAgeMs: firstFinite(watchRow?.lastQuoteAgeMs),
    lastTs: firstFinite(symState?.lastTs, meta?.lastTs),
    unavailable: false,
  };
}

function firstFinite(...vals) {
  for (const v of vals) {
    if (v != null && Number.isFinite(v)) return v;
  }
  return null;
}

export function buildCatalog(symbolsIterable, watchlistMap, statesMap = null) {
  const byId = new Map();
  for (const meta of symbolsIterable || []) {
    if (!meta) continue;
    const id = meta.id || meta.root;
    if (!id || /^FUT:[^\s:]+$/.test(id)) continue;
    const watchRow = watchlistMap?.get?.(id) || null;
    const symState = statesMap?.get?.(id) || null;
    const row = normalizeCatalogRow(meta, watchRow, symState);
    if (row) byId.set(row.id, row);
  }
  if (watchlistMap) {
    for (const [id, watchRow] of watchlistMap.entries()) {
      if (byId.has(id) || /^FUT:[^\s:]+$/.test(id)) continue;
      const row = normalizeCatalogRow({ id, root: id }, watchRow, statesMap?.get?.(id) || null);
      if (row) byId.set(row.id, row);
    }
  }
  return [...byId.values()];
}

export function placeholderRow(id) {
  const cid = canonicalSymbolId(id);
  const kind = inferAssetKind({ id: cid });
  return {
    id: cid,
    symbol: cid,
    underlying: cid.startsWith('EQ:') ? cid.slice(3) : cid,
    name: 'Not in current directory',
    kind,
    assetType: ASSET_TYPE_LABELS[kind] || 'Other',
    exchange: null,
    sector: null,
    provider: null,
    decimals: 2,
    tick: null,
    lotSize: null,
    pointValue: null,
    quantityUnit: null,
    volumeAvailable: false,
    flowCoverage: 'unavailable',
    depthLevels: null,
    session: null,
    ltp: null,
    prevClose: null,
    chg: null,
    chgPct: null,
    chgReference: null,
    dayVolume: null,
    dayDelta: null,
    oi: null,
    lastQuoteAgeMs: null,
    lastTs: null,
    unavailable: true,
  };
}

export function rowsForList(catalogRows, state, listId = state.activeListId) {
  if (listId === BUILTIN_LIST_ALL) {
    return catalogRows.filter(r => !/^FUT:[^\s:]+$/.test(r.id || ''));
  }
  if (listId === BUILTIN_LIST_FNO) {
    return catalogRows.filter(r => r.kind === 'EQ' && /^EQ:[^\s:]+$/.test(r.id || ''));
  }
  const list = getListById(state, listId);
  if (!list || list.builtin) return catalogRows;
  const byId = new Map(catalogRows.map(r => [r.id, r]));
  return list.symbols.map(id => byId.get(id) || placeholderRow(id));
}

export function extractFacets(rows) {
  const assetTypes = new Set();
  const venues = new Set();
  const sectors = new Set();
  let hasUnspecifiedSector = false;
  for (const r of rows) {
    assetTypes.add(r.kind || 'OTHER');
    if (r.exchange) venues.add(r.exchange);
    if (r.sector) sectors.add(r.sector);
    else hasUnspecifiedSector = true;
  }
  return {
    assetTypes: ASSET_TYPE_ORDER.filter(k => assetTypes.has(k)),
    venues: [...venues].sort((a, b) => a.localeCompare(b)),
    sectors: [...sectors].sort((a, b) => a.localeCompare(b)),
    hasSectorData: sectors.size > 0,
    hasUnspecifiedSector,
  };
}

export function filterWatchlistRows(rows, controls = {}, { pins = [], flags = {}, notes = {} } = {}) {
  const pinSet = new Set(pins);
  const query = (controls.search || '').trim().toLocaleLowerCase();
  const filter = controls.filter || 'All';
  const flagFilter = controls.flagFilter || null;
  const assetFilter = controls.assetFilter || 'All';
  const venueFilter = controls.venueFilter || 'All';
  const sectorFilter = controls.sectorFilter || 'All';

  return rows.filter(r => {
    if (assetFilter !== 'All' && r.kind !== assetFilter) return false;
    if (venueFilter !== 'All' && (r.exchange || '') !== venueFilter) return false;
    if (sectorFilter === '__none__' && r.sector) return false;
    if (sectorFilter !== 'All' && sectorFilter !== '__none__' && r.sector !== sectorFilter) return false;
    if (flagFilter && flags[r.id] !== flagFilter) return false;

    if (filter === 'Pinned' && !pinSet.has(r.id)) return false;
    if (filter === 'Gainers' && !(Number.isFinite(r.chgPct) && r.chgPct > 0)) return false;
    if (filter === 'Losers' && !(Number.isFinite(r.chgPct) && r.chgPct < 0)) return false;
    if (filter === 'Flagged' && !flags[r.id]) return false;
    if (filter === 'Notes' && !notes[r.id]) return false;

    if (query) {
      const hay = `${r.underlying || ''} ${r.symbol || ''} ${r.name || ''} ${r.exchange || ''} ${r.sector || ''} ${r.assetType || ''} ${notes[r.id] || ''}`.toLocaleLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

function sortValue(row, key, pinSet, flags, notes) {
  switch (key) {
    case 'pin': return pinSet.has(row.id) ? 1 : 0;
    case 'flag': return flags[row.id] != null ? FLAG_RANK[flags[row.id]] : null;
    case 'symbol': return row.underlying || row.id;
    case 'note': return notes[row.id] || null;
    case 'exchange': return row.exchange || null;
    case 'assetType': return row.assetType || null;
    case 'sector': return row.sector || null;
    default: return row[key] ?? null;
  }
}

export function sortWatchlistRows(rows, controls = {}, { pins = [], flags = {}, notes = {}, manualOrder = null } = {}) {
  const filter = controls.filter || 'All';
  const key = filter === 'Most active' ? 'dayVolume' : (controls.sort || 'symbol');
  const sign = filter === 'Most active' ? -1 : (controls.direction === -1 ? -1 : 1);

  if (key === 'manual' && manualOrder) {
    const orderMap = new Map(manualOrder.map((id, idx) => [id, idx]));
    return [...rows].sort((a, b) => {
      const ai = orderMap.has(a.id) ? orderMap.get(a.id) : Infinity;
      const bi = orderMap.has(b.id) ? orderMap.get(b.id) : Infinity;
      return ai - bi || (a.underlying || a.id).localeCompare(b.underlying || b.id);
    });
  }

  const pinSet = new Set(pins);
  return [...rows].sort((a, b) => {
    const av = sortValue(a, key, pinSet, flags, notes);
    const bv = sortValue(b, key, pinSet, flags, notes);
    const aNull = av == null || (typeof av === 'number' && !Number.isFinite(av));
    const bNull = bv == null || (typeof bv === 'number' && !Number.isFinite(bv));
    if (aNull && bNull) return (a.underlying || a.id).localeCompare(b.underlying || b.id);
    if (aNull) return 1;
    if (bNull) return -1;
    const cmp = typeof av === 'string'
      ? av.localeCompare(bv, undefined, { sensitivity: 'base' })
      : (key === 'flag' ? (av - bv) * -sign : av - bv);
    // Note: for flag descending (-1), red (rank 0) should appear first, so invert sign for rank.
    const ordered = key === 'flag' ? cmp : sign * cmp;
    return ordered || (a.underlying || a.id).localeCompare(b.underlying || b.id);
  });
}

function groupMiniStats(rows) {
  let advancers = 0;
  let decliners = 0;
  let sumChgPct = 0;
  let finiteChg = 0;
  for (const r of rows) {
    if (Number.isFinite(r.chgPct)) {
      sumChgPct += r.chgPct;
      finiteChg++;
      if (r.chgPct > 0) advancers++;
      else if (r.chgPct < 0) decliners++;
    }
  }
  return {
    count: rows.length,
    advancers,
    decliners,
    avgChgPct: finiteChg ? sumChgPct / finiteChg : null,
  };
}

export function groupWatchlistRows(rows, {
  groupBy = 'none',
  listId = BUILTIN_LIST_ALL,
  sections = [],
  sectionOf = {},
  collapsedGroups = {},
  showEmptySections = true,
} = {}) {
  if (groupBy === 'none') {
    return [{
      key: '__all__',
      label: '',
      rows,
      count: rows.length,
      collapsed: false,
      isCustomSection: false,
      sectionId: null,
      stats: groupMiniStats(rows),
    }];
  }

  const makeGroup = (key, label, groupRows, extra = {}) => ({
    key,
    label,
    rows: groupRows,
    count: groupRows.length,
    collapsed: Boolean(collapsedGroups[collapseKey(listId, groupBy, key)]),
    isCustomSection: Boolean(extra.isCustomSection),
    sectionId: extra.sectionId || null,
    stats: groupMiniStats(groupRows),
  });

  if (groupBy === 'section') {
    const bySec = new Map(sections.map(s => [s.id, []]));
    const unsectioned = [];
    for (const r of rows) {
      const sid = sectionOf[r.id];
      if (sid && bySec.has(sid)) bySec.get(sid).push(r);
      else unsectioned.push(r);
    }
    const groups = [];
    for (const sec of sections) {
      const list = bySec.get(sec.id);
      if (list.length || showEmptySections) {
        groups.push(makeGroup(sec.id, sec.name, list, { isCustomSection: true, sectionId: sec.id }));
      }
    }
    if (unsectioned.length || !groups.length) {
      groups.push(makeGroup('__unsectioned__', sections.length ? 'Unsectioned' : 'All symbols', unsectioned));
    }
    return groups;
  }

  if (groupBy === 'assetType') {
    const buckets = new Map(ASSET_TYPE_ORDER.map(k => [k, []]));
    for (const r of rows) {
      const k = buckets.has(r.kind) ? r.kind : 'OTHER';
      buckets.get(k).push(r);
    }
    return ASSET_TYPE_ORDER
      .filter(k => buckets.get(k).length > 0)
      .map(k => makeGroup(k, ASSET_TYPE_LABELS[k], buckets.get(k)));
  }

  if (groupBy === 'venue') {
    const buckets = new Map();
    const unknown = [];
    for (const r of rows) {
      if (r.exchange) {
        if (!buckets.has(r.exchange)) buckets.set(r.exchange, []);
        buckets.get(r.exchange).push(r);
      } else unknown.push(r);
    }
    const keys = [...buckets.keys()].sort((a, b) => a.localeCompare(b));
    const groups = keys.map(k => makeGroup(k, k, buckets.get(k)));
    if (unknown.length) groups.push(makeGroup('__unknown__', 'Unknown venue', unknown));
    return groups;
  }

  if (groupBy === 'sector') {
    const buckets = new Map();
    const unknown = [];
    for (const r of rows) {
      if (r.sector) {
        if (!buckets.has(r.sector)) buckets.set(r.sector, []);
        buckets.get(r.sector).push(r);
      } else unknown.push(r);
    }
    const keys = [...buckets.keys()].sort((a, b) => a.localeCompare(b));
    const groups = keys.map(k => makeGroup(k, k, buckets.get(k)));
    if (unknown.length) groups.push(makeGroup('__unspecified__', 'Unspecified sector', unknown));
    return groups;
  }

  return [makeGroup('__all__', '', rows)];
}

export function buildVirtualLayout(groups, { grouped = false, rowHeight = 40, groupHeight = 28 } = {}) {
  const items = [];
  const offsets = [];
  const heights = [];
  let y = 0;
  let rowIndex = 0;
  for (const g of groups) {
    if (grouped) {
      items.push({ type: 'group', group: g });
      offsets.push(y);
      heights.push(groupHeight);
      y += groupHeight;
      if (g.collapsed) continue;
    }
    for (const row of g.rows) {
      items.push({ type: 'row', row, rowIndex: rowIndex++ });
      offsets.push(y);
      heights.push(rowHeight);
      y += rowHeight;
    }
  }
  return { items, offsets, heights, totalHeight: y, rowCount: rowIndex };
}

export function visibleVirtualRange(layout, scrollTop, viewportHeight, overscan = 6) {
  const { items, offsets, heights } = layout;
  const n = items.length;
  if (!n) return { start: 0, end: 0, topOffset: 0 };
  const top = Math.max(0, scrollTop || 0);
  const bottom = top + Math.max(100, viewportHeight || 300);

  // Binary search first item whose bottom (offsets[i] + heights[i]) > top.
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid] + heights[mid] <= top) lo = mid + 1;
    else hi = mid;
  }
  const start = Math.max(0, lo - overscan);

  // Binary search first item whose top >= bottom.
  let eLo = lo;
  let eHi = n;
  while (eLo < eHi) {
    const mid = (eLo + eHi) >> 1;
    if (offsets[mid] < bottom) eLo = mid + 1;
    else eHi = mid;
  }
  const end = Math.min(n, eLo + overscan);
  return { start, end, topOffset: offsets[start] || 0 };
}

function aggregateByUnit(rows, field) {
  const byUnit = {};
  let units = 0;
  let onlyUnit = null;
  for (const r of rows) {
    const v = r[field];
    if (v == null || !Number.isFinite(v)) continue;
    const u = r.quantityUnit || 'units';
    if (!(u in byUnit)) {
      byUnit[u] = 0;
      units++;
      onlyUnit = u;
    }
    byUnit[u] += v;
  }
  if (units === 0) return { total: null, unit: null, byUnit };
  if (units === 1) return { total: byUnit[onlyUnit], unit: onlyUnit, byUnit };
  return { total: null, unit: 'mixed', byUnit };
}

export function computeWatchlistSummary(rows, { pins = [], flags = {}, notes = {} } = {}) {
  const pinSet = new Set(pins);
  const chgValues = [];
  let pinnedCount = 0;
  let flaggedCount = 0;
  let notedCount = 0;
  let advancers = 0;
  let decliners = 0;
  let unchanged = 0;
  let missingChange = 0;
  let topGainer = null;
  let topLoser = null;

  for (const r of rows) {
    if (pinSet.has(r.id)) pinnedCount++;
    if (flags[r.id]) flaggedCount++;
    if (notes[r.id]) notedCount++;
    if (r.chgPct != null && Number.isFinite(r.chgPct)) {
      chgValues.push(r.chgPct);
      if (r.chgPct > 0) advancers++;
      else if (r.chgPct < 0) decliners++;
      else unchanged++;
      if (!topGainer || r.chgPct > topGainer.chgPct || (r.chgPct === topGainer.chgPct && (r.underlying || r.id).localeCompare(topGainer.underlying || topGainer.id) < 0)) {
        topGainer = { id: r.id, underlying: r.underlying || r.id, chgPct: r.chgPct };
      }
      if (!topLoser || r.chgPct < topLoser.chgPct || (r.chgPct === topLoser.chgPct && (r.underlying || r.id).localeCompare(topLoser.underlying || topLoser.id) < 0)) {
        topLoser = { id: r.id, underlying: r.underlying || r.id, chgPct: r.chgPct };
      }
    } else {
      missingChange++;
    }
  }

  let avgChgPct = null;
  let medianChgPct = null;
  if (chgValues.length) {
    let sum = 0;
    for (const v of chgValues) sum += v;
    avgChgPct = sum / chgValues.length;
    chgValues.sort((a, b) => a - b);
    const mid = chgValues.length >> 1;
    medianChgPct = chgValues.length % 2 === 1
      ? chgValues[mid]
      : (chgValues[mid - 1] + chgValues[mid]) / 2;
  }

  const volAgg = aggregateByUnit(rows, 'dayVolume');
  const deltaAgg = aggregateByUnit(rows, 'dayDelta');
  const oiAgg = aggregateByUnit(rows, 'oi');

  return {
    count: rows.length,
    pinnedCount,
    flaggedCount,
    notedCount,
    advancers,
    decliners,
    unchanged,
    missingChange,
    avgChgPct,
    medianChgPct,
    topGainer,
    topLoser,
    totalVolume: volAgg.total,
    volumeUnit: volAgg.unit,
    volumeByUnit: volAgg.byUnit,
    totalDelta: deltaAgg.total,
    deltaUnit: deltaAgg.unit,
    deltaByUnit: deltaAgg.byUnit,
    totalOi: oiAgg.total,
    oiUnit: oiAgg.unit,
    oiByUnit: oiAgg.byUnit,
  };
}

export function quickAccessRows(catalogRows, state) {
  const byId = new Map(catalogRows.map(r => [r.id, r]));
  if (state.quickBarMode === 'flagged') {
    const flagged = [];
    for (const [id, color] of Object.entries(state.flags || {})) {
      const row = byId.get(id);
      if (row) flagged.push({ row, flag: color, pinned: state.pins.includes(id) });
    }
    flagged.sort((a, b) => (FLAG_RANK[a.flag] - FLAG_RANK[b.flag]) || (a.row.underlying || a.row.id).localeCompare(b.row.underlying || b.row.id));
    return flagged;
  }
  const out = [];
  for (const id of state.pins || []) {
    const row = byId.get(id);
    if (row) out.push({ row, flag: state.flags?.[id] || null, pinned: true });
  }
  return out;
}

export function buildWatchlistView(catalogRows, state, { rowHeight = 40, groupHeight = 28 } = {}) {
  const listId = state.activeListId;
  const list = getListById(state, listId);
  const listRows = rowsForList(catalogRows, state, listId);
  const facets = extractFacets(listRows);
  const filtered = filterWatchlistRows(listRows, state.controls, {
    pins: state.pins,
    flags: state.flags,
    notes: state.notes,
  });
  const sorted = sortWatchlistRows(filtered, state.controls, {
    pins: state.pins,
    flags: state.flags,
    notes: state.notes,
    manualOrder: list.builtin ? null : list.symbols,
  });

  const bucket = getSectionBucket(state, listId);
  const hasActiveFilter = Boolean(
    state.controls.search.trim()
    || state.controls.filter !== 'All'
    || state.controls.flagFilter
    || state.controls.assetFilter !== 'All'
    || state.controls.venueFilter !== 'All'
    || state.controls.sectorFilter !== 'All'
  );
  const effectiveGroupBy = state.controls.groupBy === 'sector' && !facets.hasSectorData
    ? 'sector'
    : state.controls.groupBy;
  const grouped = effectiveGroupBy !== 'none';
  const groups = groupWatchlistRows(sorted, {
    groupBy: effectiveGroupBy,
    listId,
    sections: bucket.sections,
    sectionOf: bucket.sectionOf,
    collapsedGroups: state.collapsedGroups,
    showEmptySections: !hasActiveFilter,
  });
  const layout = buildVirtualLayout(groups, { grouped, rowHeight, groupHeight });
  const summary = computeWatchlistSummary(sorted, {
    pins: state.pins,
    flags: state.flags,
    notes: state.notes,
  });

  return {
    list,
    listRows,
    totalInList: listRows.length,
    filteredRows: sorted,
    facets,
    groups,
    grouped,
    layout,
    summary,
    hasActiveFilter,
  };
}

export { isStockId };
