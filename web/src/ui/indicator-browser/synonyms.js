// Local plain-word synonym dictionary and indicator search engine (100% local, no AI, no network).
import { getGuide } from './guides.js';

/**
 * Plain-word concept groups: searching any phrase or word in a group expands to the related
 * concepts and indicator IDs so beginners and experienced users can search in plain English.
 */
export const SYNONYM_GROUPS = Object.freeze([
  {
    label: 'Overbought / oversold',
    terms: ['overbought', 'oversold', 'stretched', 'exhaustion', 'mean reversion', 'oscillator', 'bounce', 'pullback'],
    ids: ['rsi', 'stoch', 'stochrsi', 'williamsr', 'cci', 'mfi', 'bb'],
  },
  {
    label: 'Trend direction',
    terms: ['trend', 'uptrend', 'downtrend', 'trend direction', 'trend following', 'regime', 'bullish', 'bearish', 'direction'],
    ids: ['supertrend', 'psar', 'ichimoku', 'ema', 'sma', 'hma', 'maribbon', 'adx', 'aroon'],
  },
  {
    label: 'Trend strength / choppy',
    terms: ['trend strength', 'choppy', 'sideways', 'ranging', 'flat market', 'consolidation', 'trending', 'no trend'],
    ids: ['adx', 'aroon', 'bb', 'atr', 'donchian'],
  },
  {
    label: 'Average price / moving average',
    terms: ['average price', 'moving average', 'smooth', 'mean', 'fair value', 'benchmark', 'ma', 'hull', 'exponential', 'weighted'],
    ids: ['sma', 'ema', 'wma', 'hma', 'vwma', 'vwap', 'maribbon'],
  },
  {
    label: 'Volatility & squeeze',
    terms: ['volatility', 'squeeze', 'wide swings', 'range size', 'bar size', 'expansion', 'quiet', 'compression', 'envelope', 'bands', 'channel', 'vix', 'fear'],
    ids: ['atr', 'bb', 'keltner', 'donchian', 'volindex'],
  },
  {
    label: 'Big orders & whales',
    terms: ['whale', 'whales', 'big orders', 'large orders', 'block trades', 'large prints', 'sweeps', 'sweep', 'institutional orders', 'heavy print', 'big trades'],
    ids: ['bigtrades', 'volumebubbles', 'cvdsize', 'largeprints', 'study:bubbles'],
  },
  {
    label: 'Buyers vs sellers / order flow',
    terms: ['buyers vs sellers', 'buying pressure', 'selling pressure', 'aggressor', 'order flow', 'orderflow', 'delta', 'absorption', 'initiative', 'market orders', 'net buying', 'net selling'],
    ids: ['cvd', 'delta', 'deltapercent', 'sessiondelta', 'cvddominance', 'cvdsize', 'barstats', 'bsratio', 'study:cvd', 'study:footprint', 'study:dprof'],
  },
  {
    label: 'Order book & resting liquidity',
    terms: ['order book', 'orderbook', 'resting liquidity', 'liquidity', 'depth', 'limit orders', 'bid ask', 'liquidity walls', 'spoofing', 'dom', 'bookmap', 'heat'],
    ids: ['orderbookdepth', 'orderbookpressure', 'study:heatmap', 'study:obprof'],
  },
  {
    label: 'Support, resistance & key levels',
    terms: ['support', 'resistance', 'support and resistance', 'key levels', 'supply and demand', 'order blocks', 'zones', 'yesterday', 'prior day', 'opening range', 'overnight', 'pivots', 'floor'],
    ids: ['pivots', 'sdZones', 'keylevels', 'previoussession', 'initialbalance', 'donchian', 'zigzag', 'study:lvn'],
  },
  {
    label: 'Market profile & volume profile',
    terms: ['market profile', 'volume profile', 'time at price', 'volume by price', 'bell curve', 'value area', 'poc', 'point of control', 'vah', 'val', 'single prints', 'tpo', 'lvn'],
    ids: ['tpo', 'sessiontpo', 'marketprofile', 'footprintpoc', 'study:svp', 'study:vvp', 'study:dsp', 'study:lvn', 'study:dprof'],
  },
  {
    label: 'Footprint & imbalances',
    terms: ['footprint', 'imbalance', 'imbalances', 'stacked imbalance', 'diagonal', 'cluster', 'bid x ask'],
    ids: ['imbalancecount', 'footprintpoc', 'barstats', 'study:footprint'],
  },
  {
    label: 'Unusual volume & participation',
    terms: ['unusual volume', 'volume spike', 'rvol', 'relative volume', 'participation', 'activity', 'accumulation', 'distribution', 'money flow'],
    ids: ['volume', 'volratio', 'volumebubbles', 'obv', 'adl', 'cmf', 'mfi', 'barstats'],
  },
  {
    label: 'Momentum & speed',
    terms: ['momentum', 'speed', 'velocity', 'acceleration', 'divergence', 'percent change', 'intraday return', 'session performance'],
    ids: ['rsi', 'macd', 'momentum', 'roc', 'ao', 'stoch', 'cci', 'sessionreturns'],
  },
  {
    label: 'Options & gamma',
    terms: ['options', 'option chain', 'gamma', 'gex', 'dex', 'hedging', 'max pain', 'call wall', 'put wall', 'strikes', 'greeks', 'expiry'],
    ids: ['gex', 'absgex', 'optionsoi', 'dex', 'gexProfile', 'strikeLanes', 'expectedMove', 'gexCurve', 'greekExposure', 'strikeBreakdown', 'optionsHeatmap', 'optionsDashboard'],
  },
  {
    label: 'Macro & institutional positioning',
    terms: ['macro', 'economy', 'inflation', 'cpi', 'interest rates', 'yields', 'fed', 'gdp', 'jobs', 'unemployment', 'fred', 'cot', 'cftc', 'hedge funds', 'commercials', 'positioning', 'open interest'],
    ids: ['economic', 'cot', 'openinterest', 'volindex'],
  },
  {
    label: 'Swings & structure',
    terms: ['swings', 'swing high', 'swing low', 'waves', 'turning points', 'reversals', 'structure', 'zigzag'],
    ids: ['zigzag', 'psar', 'donchian', 'sdZones'],
  },
  {
    label: 'Bar table & stats',
    terms: ['table', 'stats', 'statistics', 'candle stats', 'numbers', 'summary', 'matrix'],
    ids: ['barstats'],
  },
]);

/** Simple deterministic singularizer/normalizer for plain-English search tokens. */
export function normalizeWord(word) {
  let w = String(word || '').toLowerCase().replace(/[^a-z0-9/%]+/g, '').trim();
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('es') && /(ches|shes|xes|zes|ses)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function tokenizePlain(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9/%]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Find synonym groups matching a raw query string.
 * Returns [{ label, matchedTerm, ids, exact }].
 */
export function matchSynonymGroups(rawQuery) {
  const q = String(rawQuery || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!q) return [];
  const qTokens = tokenizePlain(q);
  const qNorm = qTokens.map(normalizeWord);
  const hits = [];

  for (const group of SYNONYM_GROUPS) {
    let bestMatch = null;
    let bestExact = false;
    for (const term of group.terms) {
      const tLow = term.toLowerCase();
      if (tLow === q) {
        bestMatch = term;
        bestExact = true;
        break;
      }
      if (tLow.includes(q) && q.length >= 3) {
        if (!bestMatch) bestMatch = term;
        continue;
      }
      if (q.includes(tLow) && tLow.length >= 3) {
        if (!bestMatch) bestMatch = term;
        continue;
      }
      const tNorm = tokenizePlain(tLow).map(normalizeWord);
      if (tNorm.length > 0 && qNorm.length > 0) {
        const allTermsInQuery = tNorm.every(tw => qNorm.some(qw => qw === tw || (qw.length >= 3 && tw.startsWith(qw))));
        const allQueryInTerm = qNorm.every(qw => tNorm.some(tw => tw === qw || (qw.length >= 3 && tw.startsWith(qw))));
        if (allTermsInQuery || allQueryInTerm) {
          if (!bestMatch) bestMatch = term;
        }
      }
    }
    if (bestMatch) {
      hits.push({ label: group.label, matchedTerm: bestMatch, ids: group.ids, exact: bestExact });
    }
  }
  return hits;
}

/**
 * Score an indicator or built-in study entry against a plain-word query.
 * entry: { id, key?, isStudy?, title, group?, description?, desc? }
 * Returns { score, matchReason, matchedBy } where score === 0 means no match.
 */
export function scoreIndicator(rawQuery, entry, { synonymHits = null } = {}) {
  const q = String(rawQuery || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!q) return { score: 1, matchReason: '', matchedBy: 'all' };

  const id = String(entry.id || '').toLowerCase();
  const key = entry.isStudy ? `study:${entry.id}` : entry.id;
  const title = String(entry.title || '').toLowerCase();
  const group = String(entry.group || (entry.isStudy ? 'Order Flow' : '')).toLowerCase();
  const guide = getGuide(entry.id, { isStudy: !!entry.isStudy });
  const desc = String(entry.description || entry.desc || '').toLowerCase();
  const guideText = guide ? `${guide.shows} ${guide.howToRead} ${guide.dataNeeds}`.toLowerCase() : '';
  const plainWords = guide?.plainWords || [];

  let score = 0;
  let matchReason = '';
  let matchedBy = '';

  // 1. Direct exact / prefix / substring on title or id
  if (title === q || id === q) {
    score = Math.max(score, 150);
    matchedBy = 'title';
  } else if (title.startsWith(q) || id.startsWith(q)) {
    score = Math.max(score, 115);
    matchedBy = 'title';
  } else if (title.includes(q) || id.includes(q)) {
    score = Math.max(score, 90);
    matchedBy = 'title';
  }

  // 2. Category / group match
  const groups = [group, entry.category?.toLowerCase(), entry.subheading?.toLowerCase()].filter(Boolean);
  if (groups.includes(q)) {
    score = Math.max(score, 75);
    if (!matchedBy) { matchedBy = 'group'; matchReason = `Category: ${entry.group || 'Order Flow'}`; }
  } else if (q.length >= 2 && groups.some(name => name.includes(q))) {
    score = Math.max(score, 62);
    if (!matchedBy) { matchedBy = 'group'; matchReason = `Category: ${entry.group || 'Order Flow'}`; }
  }

  // 3. Indicator-specific plain words (exact, prefix, token overlap)
  const qTokens = tokenizePlain(q);
  const qNorm = qTokens.map(normalizeWord);
  for (const pw of plainWords) {
    const pwLow = pw.toLowerCase();
    const pwNorm = tokenizePlain(pwLow).map(normalizeWord);
    if (pwLow === q) {
      if (84 > score) { score = 84; matchedBy = 'plainWord'; matchReason = `Plain word: ${pw}`; }
    } else if (pwLow.includes(q) && q.length >= 3) {
      if (72 > score) { score = 72; matchedBy = 'plainWord'; matchReason = `Plain word: ${pw}`; }
    } else if (q.includes(pwLow) && pwLow.length >= 3) {
      if (70 > score) { score = 70; matchedBy = 'plainWord'; matchReason = `Plain word: ${pw}`; }
    } else if (qNorm.length > 0 && qNorm.every(qt => pwNorm.some(pt => pt === qt || (qt.length >= 3 && pt.startsWith(qt))))) {
      if (68 > score) { score = 68; matchedBy = 'plainWord'; matchReason = `Plain word: ${pw}`; }
    }
  }

  // 4. Local synonym group expansion
  const hits = synonymHits || matchSynonymGroups(q);
  for (const hit of hits) {
    const idx = hit.ids.indexOf(key);
    if (idx === -1 && hit.ids.indexOf(entry.id) === -1) continue;
    const rankPos = idx >= 0 ? idx : hit.ids.indexOf(entry.id);
    const synScore = (hit.exact ? 78 : 66) - Math.min(12, rankPos * 2);
    if (synScore > score) {
      score = synScore;
      matchedBy = 'synonym';
      matchReason = `Related: ${hit.label}`;
    }
  }

  // 5. Multi-word token match across title + group + plainWords + description + guide text
  if (score === 0 && qTokens.length > 0) {
    const haystack = `${title} ${id} ${group} ${plainWords.join(' ').toLowerCase()} ${desc} ${guideText}`;
    const hayTokens = new Set(tokenizePlain(haystack).map(normalizeWord));
    const allHit = qNorm.every(qt => {
      if (hayTokens.has(qt)) return true;
      if (qt.length >= 3) {
        for (const ht of hayTokens) if (ht.startsWith(qt)) return true;
      }
      return haystack.includes(qt);
    });
    if (allHit) {
      const inTitle = qTokens.every(t => title.includes(t) || id.includes(t));
      score = inTitle ? 85 : 42;
      matchedBy = inTitle ? 'title' : 'guide';
      if (!inTitle) matchReason = 'Matched in guide';
    }
  }

  return { score, matchReason, matchedBy };
}

/**
 * Search and rank a list of indicator/study entries using exact, prefix, plain-word and local synonym rules.
 */
export function searchIndicators(rawQuery, entries) {
  const q = String(rawQuery || '').trim();
  if (!q) return entries.map(entry => ({ entry, score: 1, matchReason: '', matchedBy: 'all' }));

  const synonymHits = matchSynonymGroups(q);
  const results = [];
  for (const entry of entries) {
    const res = scoreIndicator(q, entry, { synonymHits });
    if (res.score > 0) results.push({ entry, ...res });
  }
  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return String(a.entry.title || a.entry.id).localeCompare(String(b.entry.title || b.entry.id));
  });
  return results;
}
