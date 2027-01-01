import { categories, categoryFor } from './categories.js';
import { searchIndicators } from './synonyms.js';
import { checkIndicatorAvailability, entryKey } from './state.js';

export function recentWith(previous, key) {
  return [key, ...previous.filter(k => k !== key)].slice(0, 10);
}

// Count against the same filtered pool as the list, before selecting a sidebar view.
export function browserResults(catalog, {
  query = '', tab = 'All', position = '', availableOnly = false, symbol,
  active = { indicators: [], studies: [] }, favourites = [], recent = [], templates = 0,
} = {}) {
  const onChart = new Set([
    ...active.indicators.map(i => entryKey(i.id)),
    ...active.studies.map(id => entryKey(id, true)),
  ]);
  const entries = catalog.map(entry => ({ ...entry, ...categoryFor(entry) }));
  const used = new Set(entries.map(e => e.category));
  const names = [...new Set([...Object.keys(categories), ...used])].filter(name => used.has(name));
  const hits = searchIndicators(query, entries).filter(({ entry }) =>
    (!position || (entry.position === 'pane' ? 'pane' : 'price') === position)
    && (!availableOnly || checkIndicatorAvailability(entry, symbol).available));
  const views = new Map([
    ['All', hits],
    ['On this chart', hits.filter(h => onChart.has(h.entry.key))],
    ['Favourites', hits.filter(h => favourites.includes(h.entry.key))],
    ['Recent', recent.map(key => hits.find(h => h.entry.key === key)).filter(Boolean)],
    ['Templates', []],
  ]);
  for (const name of names) views.set(name, hits.filter(h => h.entry.category === name));
  const counts = new Map([...views].map(([name, rows]) => [name, rows.length]));
  counts.set('Templates', templates);

  const rows = views.get(tab) || hits;
  if (tab !== 'Recent') {
    // Preserve relevance between search sections and within each section.
    const order = query.trim() ? [...new Set(rows.map(h => h.entry.category))] : names;
    rows.sort(({ entry: a }, { entry: b }) => {
      if (a.category !== b.category) return order.indexOf(a.category) - order.indexOf(b.category);
      if (query.trim()) return 0;
      const sections = Object.keys(categories[a.category] || {});
      return sections.indexOf(a.subheading) - sections.indexOf(b.subheading) || a.subheading.localeCompare(b.subheading);
    });
  }
  return { rows, counts };
}
