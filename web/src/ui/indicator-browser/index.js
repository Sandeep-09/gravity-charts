// Public entry point for the indicator browser (preview, favourites, local plain-word search, templates & guides).
export { INDICATOR_GUIDES, STUDY_GUIDES, getGuide } from './guides.js';
export {
  SYNONYM_GROUPS,
  normalizeWord,
  tokenizePlain,
  matchSynonymGroups,
  scoreIndicator,
  searchIndicators,
} from './synonyms.js';
export {
  FAVOURITES_STORAGE_KEY,
  TEMPLATES_STORAGE_KEY,
  STARTER_TEMPLATES,
  entryKey,
  checkIndicatorAvailability,
  IndicatorFavourites,
  IndicatorTemplates,
} from './state.js';
export { computePreviewResult, renderIndicatorPreview } from './preview.js';
export {
  buildIndicatorCatalog,
  guideHTML,
  indicatorRowHTML,
  templateCardHTML,
  mountIndicatorBrowser,
  openIndicatorBrowser,
} from './browser.js';
export { registerCategory } from './categories.js';
