// Storage/API quantities stay in lots. This boundary projects only Nifty's chart
// quantities into the reference's units / 10, identically for REST and live data.
export const NIFTY_DIVISOR = 10;
let niftyLotSize = 65;
const isNifty = value => value === 'NIFTY' || /^NIFTY[FGHJKMNQUVXZ]\d{1,2}$/.test(value || '');
const scaledRows = (rows, columns, scale) => (rows || []).map(row => row.map((v, i) => columns.includes(i) ? v * scale : v));

export const canonicalQuantity = (symbol,value) => isNifty(symbol)?value*NIFTY_DIVISOR/niftyLotSize:value;

export function projectResponse(kind, value) {
  if (kind === 'symbols' && Array.isArray(value)) return value.map(m => {
    if (!isNifty(m.root || m.symbol)) return m;
    if (Number.isFinite(m.lotSize) && m.lotSize > 0) niftyLotSize = m.lotSize;
    if (m.displayVolumeDivisor === NIFTY_DIVISOR) return m;
    return { ...m, displayVolumeDivisor: NIFTY_DIVISOR, quantityUnit: 'units/10',
      dayVolume: m.dayVolume == null ? m.dayVolume : m.dayVolume * niftyLotSize / NIFTY_DIVISOR };
  });
  if (kind === 'init' && value?.symbols) {
    const symbols = projectResponse('symbols', value.symbols);
    if (value.displayVolumeDivisor === NIFTY_DIVISOR) return value;
    return { ...value, symbols, ...(isNifty(value.symbol) ? { displayVolumeDivisor: NIFTY_DIVISOR } : {}),
      bars: projectResponse('bars', value.bars), profile: projectResponse('profile', value.profile),
      bigtrades: projectResponse('bigtrades', value.bigtrades), heatmap: projectResponse('heatmap', value.heatmap) };
  }
  if (!value || value.displayVolumeDivisor === NIFTY_DIVISOR || !isNifty(value.symbol)) return value;
  const scale = niftyLotSize / NIFTY_DIVISOR;
  const result = { ...value, displayVolumeDivisor: NIFTY_DIVISOR };
  if (kind === 'bars') result.bars = (value.bars || []).map(b => ({ ...b,
    v: b.v * scale, bv: b.bv * scale, sv: b.sv * scale, fp: scaledRows(b.fp, [1, 2], scale) }));
  if (kind === 'trades' || kind === 'bigtrades') result.trades = scaledRows(value.trades, [2], scale);
  if (kind === 'profile') { result.rows = scaledRows(value.rows, [1, 2], scale); result.total = value.total * scale; }
  if (kind === 'book') { result.bids = scaledRows(value.bids, [1], scale); result.asks = scaledRows(value.asks, [1], scale); }
  if (kind === 'heatmap') result.cols = (value.cols || []).map(c => ({ ...c, b: scaledRows(c.b, [1], scale), a: scaledRows(c.a, [1], scale) }));
  return result;
}

export function projectFrame(value) {
  if (value?.ch === 'hello') return { ...value, symbols: projectResponse('symbols', value.symbols) };
  if (value?.ch === 'status' && Array.isArray(value.symbols)) return { ...value, symbols: projectResponse('symbols', value.symbols) };
  if (!value || value.displayVolumeDivisor === NIFTY_DIVISOR || !isNifty(value.symbol)) return value;
  if (value.ch === 'trades') return { ...value, displayVolumeDivisor: NIFTY_DIVISOR, data: scaledRows(value.data, [2], niftyLotSize / NIFTY_DIVISOR) };
  if (value.ch === 'book') return projectResponse('book', value);
  if (value.ch === 'heat') return { ...value, displayVolumeDivisor: NIFTY_DIVISOR,
    b: scaledRows(value.b, [1], niftyLotSize / NIFTY_DIVISOR), a: scaledRows(value.a, [1], niftyLotSize / NIFTY_DIVISOR) };
  return value;
}
