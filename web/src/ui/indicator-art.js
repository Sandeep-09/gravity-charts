// Original, illustrative chart artwork. These are not screenshots or computed results.
import { escapeHTML } from '../util.js';

const FAMILIES = new Set([
  'moving-average', 'bands', 'oscillator', 'macd', 'volume', 'profile', 'tpo',
  'footprint', 'heatmap', 'delta', 'bubbles', 'zones', 'structure', 'depth',
  'forecast', 'exposure', 'trend',
]);

export function indicatorArtworkFamily(def = {}) {
  const id = String(def.id || '').toLowerCase();
  const text = `${id} ${def.title || ''} ${def.group || ''}`.toLowerCase();
  if (/kronos|forecast/.test(text)) return 'forecast';
  if (/heatmap/.test(text)) return 'heatmap';
  if (/footprint|imbalancecount/.test(text)) return 'footprint';
  if (/bubbles|bigtrades|big trades/.test(text)) return 'bubbles';
  if (['gex', 'absgex', 'dex', 'optionsoi'].includes(id) || /exposure|options open interest/.test(text)) return 'exposure';
  if (/orderbook|order book/.test(text) && !/profile/.test(text)) return 'depth';
  if (/sdzones|zones/.test(text)) return 'zones';
  if (['initialbalance', 'previoussession', 'keylevels'].includes(id)) return 'structure';
  if (/tpo|market.?profile/.test(text)) return 'tpo';
  if (['svp', 'vvp', 'dsp', 'dprof', 'obprof'].includes(id) || /volume profile|delta profile/.test(text)) return 'profile';
  if (/cvd|cumulative volume delta|sessiondelta|deltapercent|^delta\b/.test(text)) return 'delta';
  if (id === 'macd' || id === 'ao') return 'macd';
  if (/moving averages|vwap/.test(text)) return 'moving-average';
  if (/bands|channels|ichimoku/.test(text)) return 'bands';
  if (/zigzag|pivots|structure|initialbalance|previoussession|keylevels/.test(text)) return 'structure';
  if (/momentum|oscillator|volatility|adx|aroon|mfi|cmf|volratio/.test(text)) return 'oscillator';
  if (/volume|obv|adl|barstats|openinterest|cot/.test(text)) return 'volume';
  return def.position === 'pane' ? 'oscillator' : 'trend';
}

export function indicatorArtworkURL(def = {}) {
  const family = indicatorArtworkFamily(def);
  // The path is selected from a fixed set; registry input cannot choose a URL.
  return new URL(`../../assets/indicators/${FAMILIES.has(family) ? family : 'trend'}.svg`, import.meta.url).href;
}

/** Small list image by default; a captioned preview for indicator detail pages. */
export function indicatorArtwork(def = {}, { detail = false } = {}) {
  const title = escapeHTML(def.title || def.shortTitle || 'Indicator');
  const img = `<img class="ind-art" src="${indicatorArtworkURL(def)}" width="240" height="144" alt="${title}: illustrative preview" loading="lazy" decoding="async">`;
  return detail ? `<figure class="indicator-preview">${img}<figcaption>Illustrative preview</figcaption></figure>` : img;
}
