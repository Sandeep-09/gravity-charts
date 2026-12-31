// Pure indicator alert evaluation: indicator catalog, plot extraction and causal closed-bar evaluation.
// Closed-bar checks strictly slice bars[0..closedIdx] so a forming bar can never influence or repaint a closed bar.

// Common plot descriptors used when indicator definitions are inspected before compute() runs on real bars.
const KNOWN_PLOTS = {
  sma: [{ id: 'sma', title: 'SMA' }],
  ema: [{ id: 'ema', title: 'EMA' }],
  wma: [{ id: 'wma', title: 'WMA' }],
  hma: [{ id: 'hma', title: 'HMA' }],
  vwma: [{ id: 'vwma', title: 'VWMA' }],
  bb: [{ id: 'upper', title: 'Upper Band' }, { id: 'basis', title: 'Middle Band' }, { id: 'lower', title: 'Lower Band' }],
  keltner: [{ id: 'upper', title: 'KC Upper' }, { id: 'basis', title: 'KC Basis' }, { id: 'lower', title: 'KC Lower' }],
  donchian: [{ id: 'upper', title: 'DC Upper' }, { id: 'basis', title: 'DC Basis' }, { id: 'lower', title: 'DC Lower' }],
  rsi: [{ id: 'rsi', title: 'RSI' }],
  stochrsi: [{ id: 'k', title: 'K' }, { id: 'd', title: 'D' }],
  stoch: [{ id: 'k', title: 'K Value' }, { id: 'd', title: 'D Value' }],
  williamsr: [{ id: 'wr', title: '%R' }],
  cci: [{ id: 'cci', title: 'CCI' }],
  momentum: [{ id: 'mom', title: 'MOM' }],
  roc: [{ id: 'roc', title: 'ROC' }],
  ao: [{ id: 'ao', title: 'AO' }],
  macd: [{ id: 'macd', title: 'MACD' }, { id: 'signal', title: 'Signal' }, { id: 'histogram', title: 'Histogram' }],
  aroon: [{ id: 'up', title: 'Aroon Up' }, { id: 'down', title: 'Aroon Down' }],
  adx: [{ id: 'adx', title: 'ADX' }, { id: 'plusDi', title: '+DI' }, { id: 'minusDi', title: '-DI' }],
  atr: [{ id: 'atr', title: 'ATR' }],
  volume: [{ id: 'volume', title: 'Volume' }, { id: 'ma', title: 'Volume MA' }],
  obv: [{ id: 'obv', title: 'OBV' }],
  adl: [{ id: 'adl', title: 'ADL' }],
  cmf: [{ id: 'cmf', title: 'CMF' }],
  mfi: [{ id: 'mfi', title: 'MFI' }],
  cvd: [{ id: 'cvd', title: 'CVD' }],
  delta: [{ id: 'delta', title: 'Delta' }],
  vwap: [{ id: 'vwap', title: 'VWAP' }, { id: 'upper1', title: 'Upper Band #1' }, { id: 'lower1', title: 'Lower Band #1' }],
  psar: [{ id: 'psar', title: 'PSAR' }],
  supertrend: [{ id: 'up', title: 'Up Trend' }, { id: 'down', title: 'Down Trend' }],
  ichimoku: [{ id: 'tenkan', title: 'Tenkan' }, { id: 'kijun', title: 'Kijun' }, { id: 'spanA', title: 'Span A' }, { id: 'spanB', title: 'Span B' }],
};

// Primary length/period input key for concise labels and plain-words parameters like RSI(14) or EMA(20).
export const PRIMARY_PERIOD_INPUT = {
  sma: 'period', ema: 'period', wma: 'period', hma: 'period', vwma: 'period',
  bb: 'period', keltner: 'period', donchian: 'period', rsi: 'period', cci: 'period',
  adx: 'period', atr: 'period', mfi: 'period', supertrend: 'atrPeriod',
  williamsr: 'length', momentum: 'length', roc: 'length', aroon: 'length', cmf: 'length',
  stoch: 'kPeriod', volume: 'maLength',
};

const VOLUME_INDICATOR_IDS = new Set(['volume', 'obv', 'adl', 'cmf', 'mfi', 'vwma', 'vwap', 'cvd', 'delta', 'deltapercent', 'sessiondelta', 'footprintpoc', 'imbalancecount', 'volratio']);

const EXCLUDED_GROUPS = new Set(['Market Profile', 'Options / GEX', 'Institutional', 'Macro']);
const EXCLUDED_IDS = new Set(['zigzag', 'pivots', 'sdZones', 'barstats', 'bigtrades', 'volumebubbles', 'keylevels', 'orderbookdepth', 'orderbookpressure', 'volindex', 'cot', 'openinterest', 'economic', 'maribbon']);

export function indicatorRequiresVolume(indId, def = null) {
  if (VOLUME_INDICATOR_IDS.has(indId)) return true;
  const needs = def?.needs || [];
  return needs.includes('trades') || needs.includes('footprint') || needs.includes('orders');
}

export function isAlertableIndicatorDef(def) {
  if (!def || typeof def.compute !== 'function') return false;
  if (def.display === 'table') return false;
  if (EXCLUDED_GROUPS.has(def.group) || EXCLUDED_IDS.has(def.id)) return false;
  const needs = def.needs || ['bars'];
  if (needs.some(n => n !== 'bars' && n !== 'trades' && n !== 'footprint')) return false;
  return Boolean(KNOWN_PLOTS[def.id] || def.position === 'pane' || def.position === 'overlay');
}

export function listAlertableIndicators(registry = {}, meta = null) {
  const noVolume = meta && (meta.kind === 'INDEX' || meta.volumeAvailable === false);
  const out = [];
  for (const def of Object.values(registry)) {
    if (!isAlertableIndicatorDef(def)) continue;
    const disabled = Boolean(noVolume && indicatorRequiresVolume(def.id, def));
    out.push({
      id: def.id,
      title: def.title || def.id,
      group: def.group || 'Other',
      position: def.position || 'pane',
      plots: KNOWN_PLOTS[def.id] || [{ id: def.id, title: def.title || def.id }],
      periodInput: PRIMARY_PERIOD_INPUT[def.id] || null,
      disabled,
      reason: disabled ? 'Symbol has price only (no volume)' : '',
    });
  }
  return out;
}

export function indicatorPlotsFor(indId, registry = {}, sampleResult = null) {
  if (sampleResult && Array.isArray(sampleResult.plots)) {
    const visible = sampleResult.plots.filter(p => p && p.visible !== false && p.values);
    if (visible.length) return visible.map(p => ({ id: p.id, title: p.title || p.id }));
  }
  if (KNOWN_PLOTS[indId]) return KNOWN_PLOTS[indId];
  const def = registry[indId];
  return def ? [{ id: def.id, title: def.title || def.id }] : [];
}

export function cleanOperand(raw, side = 'lhs') {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.source === 'price') return { source: 'price' };
  if (raw.source === 'value') {
    const value = Number(raw.value);
    if (!Number.isFinite(value)) return null;
    return { source: 'value', value };
  }
  if (raw.source === 'indicator') {
    const indId = typeof raw.indId === 'string' ? raw.indId.trim() : '';
    if (!indId) return null;
    const plotId = typeof raw.plotId === 'string' && raw.plotId.trim() ? raw.plotId.trim() : (KNOWN_PLOTS[indId]?.[0]?.id || indId);
    const inputs = {};
    if (raw.inputs && typeof raw.inputs === 'object') {
      for (const [k, v] of Object.entries(raw.inputs)) {
        if (typeof v === 'number' && Number.isFinite(v)) inputs[k] = v;
        else if (typeof v === 'string' || typeof v === 'boolean') inputs[k] = v;
      }
    }
    const out = { source: 'indicator', indId, plotId, inputs };
    if (Number.isInteger(raw.indUid) && raw.indUid > 0) out.indUid = raw.indUid;
    if (typeof raw.label === 'string' && raw.label.trim()) out.label = raw.label.trim().slice(0, 60);
    return out;
  }
  void side;
  return null;
}

export function formatOperand(op, registry = {}) {
  if (!op) return '';
  if (op.source === 'price') return 'Price';
  if (op.source === 'value') return Number.isFinite(op.value) ? String(+op.value.toFixed(4)) : '—';
  if (op.source === 'indicator') {
    if (op.label) return op.label;
    const def = registry[op.indId];
    const title = def?.title || op.indId.toUpperCase();
    const pk = PRIMARY_PERIOD_INPUT[op.indId];
    const pval = pk && op.inputs?.[pk] != null ? op.inputs[pk] : (pk ? def?.inputs?.find(i => i.name === pk)?.default : null);
    const plots = KNOWN_PLOTS[op.indId];
    const plot = plots?.find(p => p.id === op.plotId);
    const showPlot = plots && plots.length > 1 && plot && plot.title.toLowerCase() !== title.toLowerCase();
    const base = pval != null ? `${title}(${pval})` : title;
    return showPlot ? `${base} ${plot.title}` : base;
  }
  return '';
}

export function indicatorAlertSummary(alert, opText, registry = {}) {
  return `${formatOperand(alert.lhs, registry)} ${opText.toLowerCase()} ${formatOperand(alert.rhs, registry)}`;
}

function readPlotAt(result, plotId, barIndex, barCount) {
  if (!result || !Array.isArray(result.plots) || barIndex < 0 || barIndex >= barCount) return NaN;
  const pl = result.plots.find(p => p.id === plotId) || result.plots.find(p => p.visible !== false && p.values);
  if (!pl || !pl.values) return NaN;
  const off = barCount - pl.values.length;
  const v = pl.values[barIndex - off];
  return Number.isFinite(v) ? v : NaN;
}

function computeIndicatorPlot(operand, bars, ctx, registry, cache) {
  const def = registry?.[operand.indId];
  if (!def || typeof def.compute !== 'function') return null;
  const key = operand.indId + '|' + bars.length + '|' + (bars.at(-1)?.t ?? 0) + '|' + (bars.at(-1)?.c ?? 0) + '|' + JSON.stringify(operand.inputs || {});
  if (cache && cache.has(key)) return cache.get(key);
  let res = null;
  try {
    res = def.compute({
      bars,
      inputs: operand.inputs || {},
      tick: ctx.tick ?? 0.25,
      trades: ctx.trades || [],
      symbol: ctx.symbol || ctx.root || '',
      chartTf: ctx.tf ?? 300,
    });
  } catch {
    res = null;
  }
  if (cache) {
    if (cache.size > 64) cache.clear();
    cache.set(key, res);
  }
  return res;
}

/**
 * Evaluate `lhs` and `rhs` for an indicator alert on a specific bar index `barIndex`.
 * When `strictCausal` is true (required for closed-bar alerts), indicators are computed strictly on
 * `bars.slice(0, barIndex + 1)` so no forming or future bar can affect or repaint the result.
 * Returns `{ lhs, rhs, diff }` or `null` if either side is non-finite / unavailable.
 */
export function evaluateIndicatorAt(alert, bars, barIndex, ctx = {}, registry = {}, cache = null, { strictCausal = true, livePrice = null } = {}) {
  if (!alert || !Array.isArray(bars) || barIndex < 0 || barIndex >= bars.length) return null;
  const slice = strictCausal && barIndex < bars.length - 1 ? bars.slice(0, barIndex + 1) : bars;
  const idx = strictCausal ? slice.length - 1 : barIndex;

  const evalSide = (operand) => {
    if (!operand) return NaN;
    if (operand.source === 'value') return Number.isFinite(operand.value) ? operand.value : NaN;
    if (operand.source === 'price') {
      if (!strictCausal && livePrice != null && Number.isFinite(livePrice) && idx === slice.length - 1) return livePrice;
      const c = slice[idx]?.c;
      return Number.isFinite(c) ? c : NaN;
    }
    if (operand.source === 'indicator') {
      // Allow reusing a live chart's already-computed result for touch updates only (never for strict closed-bar slicing).
      if (!strictCausal && ctx.chartResultFor) {
        const reused = ctx.chartResultFor(operand);
        if (reused) return readPlotAt(reused, operand.plotId, idx, slice.length);
      }
      const res = computeIndicatorPlot(operand, slice, ctx, registry, cache);
      return readPlotAt(res, operand.plotId, idx, slice.length);
    }
    return NaN;
  };

  const lhs = evalSide(alert.lhs);
  const rhs = evalSide(alert.rhs);
  if (!Number.isFinite(lhs) || !Number.isFinite(rhs)) return null;
  return { lhs, rhs, diff: lhs - rhs };
}
