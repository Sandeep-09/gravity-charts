// Local fixed-rule plain-words alert parser.
// Deterministic grammar only (no AI, no network). Every parsed result is returned as a draft
// for explicit user confirmation before creating an alert.
import { PRIMARY_PERIOD_INPUT } from './indicator-eval.js';

const TF_MAP = {
  '1s': 1, '5s': 5, '10s': 10, '15s': 15, '30s': 30,
  '1m': 60, '2m': 120, '3m': 180, '5m': 300, '10m': 600, '15m': 900, '30m': 1800,
  '1h': 3600, '2h': 7200, '4h': 14400, '1d': 86400, 'd': 86400, 'daily': 86400,
};

const INDICATOR_ALIASES = {
  rsi: { indId: 'rsi', plotId: 'rsi' },
  ema: { indId: 'ema', plotId: 'ema' },
  sma: { indId: 'sma', plotId: 'sma' },
  wma: { indId: 'wma', plotId: 'wma' },
  hma: { indId: 'hma', plotId: 'hma' },
  vwma: { indId: 'vwma', plotId: 'vwma' },
  vwap: { indId: 'vwap', plotId: 'vwap' },
  macd: { indId: 'macd', plotId: 'macd' },
  'macd signal': { indId: 'macd', plotId: 'signal' },
  signal: { indId: 'macd', plotId: 'signal' },
  'macd histogram': { indId: 'macd', plotId: 'histogram' },
  histogram: { indId: 'macd', plotId: 'histogram' },
  bb: { indId: 'bb', plotId: 'basis' },
  'bb upper': { indId: 'bb', plotId: 'upper' },
  'bb lower': { indId: 'bb', plotId: 'lower' },
  'bb basis': { indId: 'bb', plotId: 'basis' },
  'bollinger upper': { indId: 'bb', plotId: 'upper' },
  'bollinger lower': { indId: 'bb', plotId: 'lower' },
  'bollinger middle': { indId: 'bb', plotId: 'basis' },
  stoch: { indId: 'stoch', plotId: 'k' },
  'stoch k': { indId: 'stoch', plotId: 'k' },
  'stoch d': { indId: 'stoch', plotId: 'd' },
  cci: { indId: 'cci', plotId: 'cci' },
  atr: { indId: 'atr', plotId: 'atr' },
  adx: { indId: 'adx', plotId: 'adx' },
  mfi: { indId: 'mfi', plotId: 'mfi' },
  roc: { indId: 'roc', plotId: 'roc' },
  cmf: { indId: 'cmf', plotId: 'cmf' },
  obv: { indId: 'obv', plotId: 'obv' },
  cvd: { indId: 'cvd', plotId: 'cvd' },
  delta: { indId: 'delta', plotId: 'delta' },
  supertrend: { indId: 'supertrend', plotId: 'up' },
  psar: { indId: 'psar', plotId: 'psar' },
  ao: { indId: 'ao', plotId: 'ao' },
};

const LEVEL_ALIASES = {
  'prior high': 'priorHigh',
  'prev high': 'priorHigh',
  'previous high': 'priorHigh',
  'pdh': 'priorHigh',
  'prior low': 'priorLow',
  'prev low': 'priorLow',
  'previous low': 'priorLow',
  'pdl': 'priorLow',
  'poc': 'poc',
  'point of control': 'poc',
  'vah': 'vah',
  'value area high': 'vah',
  'val': 'val',
  'value area low': 'val',
};

const EXAMPLES = 'Try: "NQ crosses above 30000", "RSI(14) below 30 on 5m close", or "NQ up 1.5% over 5 bars".';

function parseNumber(str) {
  const clean = String(str || '').replace(/,/g, '').trim();
  if (!clean) return NaN;
  const n = Number(clean);
  return Number.isFinite(n) ? n : NaN;
}

function parseOp(phrase) {
  const p = phrase.trim().toLowerCase().replace(/\s+/g, ' ');
  if (/^(?:crosses above|cross above|breaks above|rises above|goes above|moves above|above|>=|>)$/.test(p)) return 'above';
  if (/^(?:crosses below|cross below|breaks below|drops below|falls below|goes below|moves below|under|below|<=|<)$/.test(p)) return 'below';
  if (/^(?:crosses|cross|touches|hits|reaches|at)$/.test(p)) return 'cross';
  return null;
}

function parseIndicatorToken(raw) {
  const s = raw.trim();
  // Match forms like "RSI", "RSI(14)", "EMA 20", "BB upper", "MACD signal", "EMA(21)"
  let m = /^([a-zA-Z][a-zA-Z ]*?)\s*\(\s*(\d+(?:\.\d+)?)\s*\)(?:\s+([a-zA-Z]+))?$/.exec(s);
  if (m) {
    const base = m[1].trim().toLowerCase();
    const param = Number(m[2]);
    const sub = m[3]?.trim().toLowerCase();
    const spec = (sub && INDICATOR_ALIASES[`${base} ${sub}`]) || INDICATOR_ALIASES[base];
    if (!spec || !(param > 0)) return null;
    const pk = PRIMARY_PERIOD_INPUT[spec.indId];
    const inputs = pk ? { [pk]: param } : {};
    return { source: 'indicator', indId: spec.indId, plotId: spec.plotId, inputs };
  }
  // Match "EMA 20" or "RSI 14" (word + positive integer)
  m = /^([a-zA-Z]+)\s+(\d+)$/.exec(s);
  if (m) {
    const base = m[1].toLowerCase(), param = Number(m[2]);
    const spec = INDICATOR_ALIASES[base];
    if (spec && param > 0 && PRIMARY_PERIOD_INPUT[spec.indId]) {
      return { source: 'indicator', indId: spec.indId, plotId: spec.plotId, inputs: { [PRIMARY_PERIOD_INPUT[spec.indId]]: param } };
    }
  }
  const spec = INDICATOR_ALIASES[s.toLowerCase()];
  if (spec) return { source: 'indicator', indId: spec.indId, plotId: spec.plotId, inputs: {} };
  return null;
}

function resolveSymbolToken(token, ctx) {
  const raw = token.trim().toUpperCase();
  if (!raw) return null;
  const known = ctx.knownSymbols || [];
  const norm = raw.replace(/1!$/, '');
  if (norm === 'NIFTY INDEX' || norm === 'NIFTY SPOT' || norm === 'NIFTY50' || norm === 'NIFTY_SPOT') return 'NIFTY_SPOT';
  for (const sym of known) {
    const root = typeof sym === 'string' ? sym : sym.root;
    const contract = typeof sym === 'string' ? '' : (sym.symbol || '');
    const underlying = typeof sym === 'string' ? '' : (sym.underlying || '');
    const shortRoot = root.replace(/^EQ:/, '');
    if (norm === root.toUpperCase() || norm === contract.toUpperCase() || norm === shortRoot.toUpperCase() || (underlying && norm === underlying.toUpperCase())) {
      return root;
    }
  }
  // Contract root heuristic (e.g. NQZ6 -> NQ, GCZ6 -> GC)
  const rootMatch = /^([A-Z]{2,6})[FGHJKMNQUVXZ]\d{1,2}$/.exec(norm);
  if (rootMatch && known.some(s => (typeof s === 'string' ? s : s.root) === rootMatch[1])) return rootMatch[1];
  // If no knownSymbols list was supplied, accept plausible ticker symbols directly (useful for pure unit tests)
  if (!known.length && /^(?:EQ:)?[A-Z][A-Z0-9_&-]{0,15}$/.test(norm) && !INDICATOR_ALIASES[norm.toLowerCase()] && !LEVEL_ALIASES[norm.toLowerCase()]) {
    return norm;
  }
  return null;
}

/**
 * Strip and extract trailing modifiers from the raw phrase:
 * - expiry: "expires in 2h", "for 30m", "expires in 1d"
 * - repeat: "repeating", "repeat", "every time", "once"
 * - line: "hide line", "no line", "hidden line", "show line"
 * - check & tf: "on 5m close", "on 15m bar close", "on bar close", "on close", "at close", "on 5m", "on touch", "live"
 */
function extractModifiers(input, now) {
  let text = input.trim();
  let check = null;
  let tf = null;
  let repeat = false;
  let expiresAt = null;
  let showLine = true;

  // Run multiple passes so modifiers in any order are all captured cleanly; restart from the
  // highest-priority rule after each match so "expires in 2h" is never split into a timeframe.
  for (let pass = 0; pass < 10; pass++) {
    let next = text;

    // 1. Expiry: "expires in 2h" / "expire in 30m" / "for 4 hours" / "for 1 day"
    next = text.replace(/\s*,?\s*\b(?:expires?\s+in|for)\s+(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|week|weeks)\b\s*$/i, (_, n, unit) => {
      const num = Number(n);
      const u = unit.toLowerCase();
      const mult = u.startsWith('m') ? 60000 : u.startsWith('h') ? 3600000 : u.startsWith('w') ? 7 * 86400000 : 86400000;
      if (num > 0) expiresAt = Math.round(now + num * mult);
      return '';
    }).trim();
    if (next !== text) { text = next; continue; }

    // 2. Line visibility
    next = text.replace(/\s*,?\s*\b(?:hide\s+line|no\s+line|hidden\s+line)\b\s*$/i, () => { showLine = false; return ''; }).trim();
    if (next !== text) { text = next; continue; }
    next = text.replace(/\s*,?\s*\b(?:show\s+line|with\s+line)\b\s*$/i, () => { showLine = true; return ''; }).trim();
    if (next !== text) { text = next; continue; }

    // 3. Repeat / once
    next = text.replace(/\s*,?\s*\b(?:repeating|repeat|every\s+time)\b\s*$/i, () => { repeat = true; return ''; }).trim();
    if (next !== text) { text = next; continue; }
    next = text.replace(/\s*,?\s*\b(?:once|one\s+time)\b\s*$/i, () => { repeat = false; return ''; }).trim();
    if (next !== text) { text = next; continue; }

    // 4. Bar close with optional timeframe: "on 5m close", "on 15m bar close", "on bar close", "at close"
    next = text.replace(/\s*,?\s*\b(?:on|at)\s+(?:(\d+[smhd]|daily)\s+)?(?:bar\s+|candle\s+)?close\b\s*$/i, (_, t) => {
      check = 'close';
      if (t) { const parsed = TF_MAP[t.toLowerCase()]; if (parsed) tf = parsed; }
      return '';
    }).trim();
    if (next !== text) { text = next; continue; }

    // 5. Touch / live
    next = text.replace(/\s*,?\s*\b(?:on\s+touch|live)\b\s*$/i, () => { check = 'touch'; return ''; }).trim();
    if (next !== text) { text = next; continue; }

    // 6. Standalone timeframe: "on 5m", "on 1h", "15m chart" (never preceded by "in" or "for")
    next = text.replace(/\s*,?\s*(?<!\b(?:in|for)\s+)\b(?:on\s+)?(\d+[smhd]|daily)(?:\s+(?:chart|bars?|tf))?\b\s*$/i, (full, t) => {
      const parsed = TF_MAP[t.toLowerCase()];
      if (parsed) { tf = parsed; return ''; }
      return full;
    }).trim();
    if (next !== text) { text = next; continue; }

    break;
  }

  return { text, check, tf, repeat, expiresAt, showLine };
}

/**
 * Parse a plain-words alert sentence locally using fixed deterministic rules.
 * Always returns a draft object for confirmation; never mutates state.
 */
export function parsePlainAlert(rawText, ctx = {}) {
  const input = String(rawText || '').trim();
  if (!input) return { ok: false, error: 'Enter an alert in plain words, e.g. "NQ crosses above 30000".' };

  const now = typeof ctx.now === 'function' ? ctx.now() : (Number.isFinite(ctx.now) ? ctx.now : Date.now());
  const defaultRoot = ctx.defaultRoot || 'NQ';
  const defaultTf = Number.isFinite(ctx.defaultTf) && ctx.defaultTf > 0 ? ctx.defaultTf : 300;
  const decimalsFor = typeof ctx.decimalsFor === 'function' ? ctx.decimalsFor : () => 2;

  const mods = extractModifiers(input, now);
  let body = mods.text.replace(/\s*(>=|<=|>|<)\s*/g, ' $1 ').replace(/\s+/g, ' ').trim();

  // Try stripping an optional leading symbol token (e.g. "NQ ...", "NIFTY INDEX ...", "GC ...", "EQ:SBIN ...")
  let root = defaultRoot;
  let explicitSymbol = false;

  const multiSym = /^(NIFTY\s+INDEX|NIFTY\s+SPOT)\s+(.+)$/i.exec(body);
  if (multiSym) {
    root = 'NIFTY_SPOT';
    explicitSymbol = true;
    body = multiSym[2].trim();
  } else {
    // Check if the first word is a symbol (but NOT an indicator or operator keyword)
    const firstWord = /^([A-Za-z0-9_:&-]+!?)(\s+.+)$/.exec(body);
    if (firstWord) {
      const cand = firstWord[1];
      const rest = firstWord[2].trim();
      const lower = cand.toLowerCase();
      const isKeyword = ['price', 'cross', 'crosses', 'above', 'below', 'under', 'touches', 'hits', 'reaches', 'breaks', 'rises', 'drops', 'falls', 'goes', 'moves', 'up', 'down', 'gains', 'loses', 'changes'].includes(lower);
      const isInd = Boolean(INDICATOR_ALIASES[lower]);
      const isLevel = Boolean(LEVEL_ALIASES[lower]);
      if (!isKeyword && !isInd && !isLevel && !/^\d/.test(cand)) {
        const resolved = resolveSymbolToken(cand, ctx);
        if (resolved) {
          root = resolved;
          explicitSymbol = true;
          body = rest;
        } else if (ctx.knownSymbols && ctx.knownSymbols.length && /^(?:crosses|cross|above|below|under|touches|hits|reaches|breaks|rises|drops|falls|goes|moves|up|down|gains|loses|changes|price|rsi|ema|sma|macd|vwap|bb|stoch|cci|atr|adx|mfi|cvd|delta|obv)\b/i.test(rest)) {
          return { ok: false, error: `Unknown symbol "${cand}". ${EXAMPLES}` };
        }
      }
    }
  }

  const decimals = decimalsFor(root);
  const tf = mods.tf ?? defaultTf;

  // 1. Percent move over N bars: "[up|down|moves|rises|drops|falls|gains|loses|changes] 1.5% [in|over] 5 bars"
  const pctRe = /^(?:price\s+)?(moves?\s+up|moves?\s+down|moves?|changes?|up|down|rises?|gains?|drops?|falls?|loses?|\+|-|±)?\s*(?:by\s+)?([+-]?\d+(?:\.\d+)?)\s*%\s+(?:in|over|within)\s+(\d+)\s+bars?$/i;
  const pctM = pctRe.exec(body);
  if (pctM) {
    const verb = (pctM[1] || '').trim().toLowerCase();
    const rawPct = Number(pctM[2]);
    const bars = Number(pctM[3]);
    let op = 'cross';
    if (/^(?:moves?\s+up|up|rises?|gains?|\+)$/.test(verb) || pctM[2].startsWith('+')) op = 'above';
    else if (/^(?:moves?\s+down|down|drops?|falls?|loses?|-)$/.test(verb) || pctM[2].startsWith('-')) op = 'below';
    const pct = Math.abs(rawPct);
    if (!(pct > 0) || pct > 1000) return { ok: false, error: 'Percent move must be between 0% and 1000%.' };
    if (!Number.isInteger(bars) || bars < 1 || bars > 500) return { ok: false, error: 'Bar count must be between 1 and 500.' };
    const draft = {
      kind: 'pct', root, decimals, op, pct: +pct.toFixed(4), bars, tf,
      check: mods.check || 'touch', repeat: mods.repeat, expiresAt: mods.expiresAt, showLine: mods.showLine,
    };
    return { ok: true, draft, explicitSymbol, summary: formatDraftSummary(draft) };
  }

  // 2. Binary condition: "<operator> <rhs>" (implicit lhs = price) or "<lhs> <operator> <rhs>"
  const opPattern = '(crosses\\s+above|cross\\s+above|breaks\\s+above|rises\\s+above|goes\\s+above|moves\\s+above|crosses\\s+below|cross\\s+below|breaks\\s+below|drops\\s+below|falls\\s+below|goes\\s+below|moves\\s+below|crosses|cross|touches|hits|reaches|above|below|under|>=|<=|>|<|at)';
  const leadingOpRe = new RegExp(`^(?:price\\s+)?${opPattern}\\s+(.+)$`, 'i');
  const binRe = new RegExp(`^(.+?)\\s+${opPattern}\\s+(.+)$`, 'i');
  let rawLhs = '', rawOp = '', rawRhs = '';
  const leadM = leadingOpRe.exec(body);
  if (leadM) {
    rawOp = leadM[1];
    rawRhs = leadM[2].trim();
  } else {
    const binM = binRe.exec(body);
    if (!binM) return { ok: false, error: `Could not understand "${input}". ${EXAMPLES}` };
    rawLhs = binM[1].trim();
    rawOp = binM[2];
    rawRhs = binM[3].trim();
  }
  const op = parseOp(rawOp);
  if (!op || !rawRhs) return { ok: false, error: `Could not understand "${input}". ${EXAMPLES}` };

  // Parse LHS: empty or "price" => price; else indicator token
  let lhs = { source: 'price' };
  if (rawLhs && rawLhs.toLowerCase() !== 'price') {
    const ind = parseIndicatorToken(rawLhs);
    if (!ind) return { ok: false, error: `Unrecognized condition subject "${rawLhs}". ${EXAMPLES}` };
    lhs = ind;
  }

  // Case 2a: Price vs suggested level ("prior high", "prior low", "POC", "VAH", "VAL")
  if (lhs.source === 'price') {
    const lvlId = LEVEL_ALIASES[rawRhs.toLowerCase()];
    if (lvlId) {
      const levels = Array.isArray(ctx.suggestedLevels) ? ctx.suggestedLevels : [];
      const found = levels.find(l => l.id === lvlId);
      if (!found || !found.available || !(found.price > 0)) {
        return { ok: false, error: `${found?.label || rawRhs} is not available for ${root}${found?.reason ? ` (${found.reason})` : ''}.` };
      }
      const draft = {
        kind: 'price', root, decimals, op, level: +found.price.toFixed(decimals),
        sourceLabel: found.label,
        check: mods.check || 'touch', tf: (mods.check === 'close' || mods.tf) ? tf : null,
        repeat: mods.repeat, expiresAt: mods.expiresAt, showLine: mods.showLine,
      };
      return { ok: true, draft, explicitSymbol, summary: formatDraftSummary(draft) };
    }
  }

  // Case 2b: RHS is a number
  const numRhs = parseNumber(rawRhs);
  if (Number.isFinite(numRhs)) {
    if (lhs.source === 'price') {
      if (!(numRhs > 0)) return { ok: false, error: 'Price level must be above zero.' };
      const level = +numRhs.toFixed(decimals);
      const draft = {
        kind: 'price', root, decimals, op, level,
        check: mods.check || 'touch', tf: (mods.check === 'close' || mods.tf) ? tf : null,
        repeat: mods.repeat, expiresAt: mods.expiresAt, showLine: mods.showLine,
      };
      return { ok: true, draft, explicitSymbol, summary: formatDraftSummary(draft) };
    }
    const draft = {
      kind: 'indicator', root, decimals, op, lhs, rhs: { source: 'value', value: numRhs }, tf,
      check: mods.check || 'touch', repeat: mods.repeat, expiresAt: mods.expiresAt, showLine: mods.showLine,
    };
    return { ok: true, draft, explicitSymbol, summary: formatDraftSummary(draft) };
  }

  // Case 2c: RHS is an indicator (e.g. "NQ crosses above EMA(20)", "MACD crosses above signal", "EMA(9) crosses above EMA(21)")
  const rhsInd = parseIndicatorToken(rawRhs);
  if (rhsInd) {
    // Disambiguate "signal" / "histogram" inheriting MACD inputs when LHS is MACD
    if (lhs.source === 'indicator' && lhs.indId === 'macd' && rhsInd.indId === 'macd' && !Object.keys(rhsInd.inputs).length) {
      rhsInd.inputs = { ...lhs.inputs };
    }
    const draft = {
      kind: 'indicator', root, decimals, op, lhs, rhs: rhsInd, tf,
      check: mods.check || 'touch', repeat: mods.repeat, expiresAt: mods.expiresAt, showLine: mods.showLine,
    };
    return { ok: true, draft, explicitSymbol, summary: formatDraftSummary(draft) };
  }

  return { ok: false, error: `Could not parse target "${rawRhs}". ${EXAMPLES}` };
}

function tfShort(tf) {
  if (!tf) return '';
  if (tf < 60) return tf + 's';
  if (tf < 3600) return (tf / 60) + 'm';
  if (tf < 86400) return (tf / 3600) + 'h';
  return '1D';
}

export function formatDraftSummary(d) {
  const sym = d.root === 'NIFTY_SPOT' ? 'Nifty Index' : String(d.root).replace(/^EQ:/, '');
  const ops = { cross: 'crosses', above: 'crosses above', below: 'crosses below' };
  const how = d.check === 'close' ? `on ${tfShort(d.tf || 300)} bar close` : 'on touch';
  const freq = d.repeat ? 'repeating' : 'once';
  const parts = [how, freq];
  if (d.showLine === false) parts.push('line hidden');
  if (d.expiresAt) parts.push('with expiry');

  if (d.kind === 'price') {
    const px = Number(d.level).toLocaleString('en-US', { minimumFractionDigits: d.decimals ?? 2, maximumFractionDigits: d.decimals ?? 2 });
    const src = d.sourceLabel ? ` (${d.sourceLabel})` : '';
    return `${sym} ${ops[d.op] || 'crosses'} ${px}${src} · ${parts.join(', ')}`;
  }
  if (d.kind === 'pct') {
    const dirWord = d.op === 'above' ? 'moves up' : d.op === 'below' ? 'moves down' : 'moves';
    return `${sym} ${dirWord} ${d.pct}% over ${d.bars} ${d.bars === 1 ? 'bar' : 'bars'} (${tfShort(d.tf)}) · ${parts.join(', ')}`;
  }
  if (d.kind === 'indicator') {
    const fmtSide = (s) => {
      if (s.source === 'price') return 'Price';
      if (s.source === 'value') return String(s.value);
      const pk = PRIMARY_PERIOD_INPUT[s.indId];
      const p = pk && s.inputs?.[pk] != null ? `(${s.inputs[pk]})` : '';
      const plot = s.plotId && s.plotId !== s.indId ? ` ${s.plotId}` : '';
      return `${s.indId.toUpperCase()}${p}${plot}`;
    };
    return `${sym} ${fmtSide(d.lhs)} ${ops[d.op] || 'crosses'} ${fmtSide(d.rhs)} (${tfShort(d.tf)}) · ${parts.join(', ')}`;
  }
  return `${sym} alert`;
}
