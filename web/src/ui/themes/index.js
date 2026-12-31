// Public entry point for D13 Themes: theme menu integration, Theme Studio editor,
// custom theme store, per-chart colour overrides, and WCAG/CVD utilities.
import { icon } from '../../icons.js';
import { escapeHTML } from '../../util.js';
import { sec, sep, item } from '../popover.js';
import { listThemes, activeThemeId } from '../../chart/theme.js';
import { themeStore } from './store.js';
import { openThemeEditor } from './editor.js';

export {
  BUILTIN_THEMES,
  BUILTIN_BY_ID,
  DARK_DEFAULT,
  LIGHT_DEFAULT,
  DARK_CSS_DEFAULT,
  LIGHT_CSS_DEFAULT,
  EDITABLE_FIELDS,
  PER_CHART_FIELDS,
  buildThemeTokens,
  extractEditableValues,
} from './palettes.js';

export {
  ThemeStore,
  themeStore,
  THEME_NAME_MAX,
  cleanThemeName,
  isCustomThemeId,
  sanitizeOverrides,
  sanitizeChartColors,
  readChartColors,
  writeChartColors,
  resolveCustomTheme,
} from './store.js';

export {
  CHART_COLOR_KEYS,
  hasChartColors,
  resolveChartTokens,
  withChartTheme,
  applyChartCellColors,
} from './per-chart.js';

export {
  relativeLuminance,
  contrastRatio,
  meetsWCAG_AA,
  simulateCVD,
  assessCVD,
  auditThemeContrast,
  CVD_TYPES,
  deltaE76,
  deltaL,
} from './color-math.js';

export { renderThemePreview, themeCardSwatchHTML, PREVIEW_BARS } from './preview.js';
export { mountThemeEditor, openThemeEditor, filterThemes, accessibilityMeterHTML } from './editor.js';

/**
 * Populate a compact Theme section inside Gravity's app menu popover (see Integration lines for main.js).
 */
export function buildThemeMenuSection(el, {
  activeTheme = activeThemeId(),
  onSelect,
  onOpenEditor,
  onOpenChartColors,
  hasChart = false,
  close,
  storeInst = themeStore,
} = {}) {
  sec(el, 'Theme');
  const themes = listThemes(storeInst);
  for (const def of themes) {
    const dot = `<span class="th-menu-dot" style="background:${escapeHTML(def.canvas.bg)};border-color:${escapeHTML(def.canvas.border)}"><i style="background:${escapeHTML(def.canvas.up)}"></i><i style="background:${escapeHTML(def.canvas.down)}"></i></span>`;
    item(el, {
      html: `${escapeHTML(def.label)}${def.colorBlindSafe ? ' <span class="th-menu-tag">CVD</span>' : !def.builtIn ? ' <span class="th-menu-tag">Custom</span>' : ''}`,
      ic: dot,
      sel: activeTheme === def.id,
      check: activeTheme === def.id,
      onClick: () => { onSelect?.(def.id); close?.(); },
    });
  }
  sep(el);
  item(el, {
    label: 'Theme editor & custom…',
    ic: `<span class="mi-glyph">${icon('paintbrush', 15, 1.6)}</span>`,
    onClick: () => { close?.(); onOpenEditor?.(); },
  });
  if (hasChart && onOpenChartColors) {
    item(el, {
      label: 'This chart colours…',
      ic: `<span class="mi-glyph">${icon('sliders-horizontal', 15, 1.6)}</span>`,
      onClick: () => { close?.(); onOpenChartColors?.(); },
    });
  }
}

/** Convenience launcher for opening the Theme Studio wired to a live Gravity App instance. */
export function openAppThemeEditor(app, initialTab = 'gallery') {
  const charts = (app?.charts || []).map((ch, idx) => ({
    id: `chart-${idx}`,
    label: `${ch.s.root} · Chart ${idx + 1}`,
    colors: ch.s.colors || null,
  }));
  const activeChartIndex = Math.max(0, (app?.charts || []).indexOf(app?.active));
  return openThemeEditor({
    initialTab,
    activeTheme: app?.state?.theme || activeThemeId(),
    charts,
    activeChartIndex,
    onPreview: ({ allChartColors }) => {
      if (!app) return;
      for (const panel of app.dock?.panels?.values?.() || []) panel.render?.();
      for (let i = 0; i < (app.charts || []).length; i++) {
        const ch = app.charts[i];
        if (allChartColors && i < allChartColors.length) {
          if (allChartColors[i]) ch.s.colors = allChartColors[i];
          else delete ch.s.colors;
        }
        ch.inds?.syncTheme?.();
        ch.invalidate?.();
        ch.legend?.render?.();
      }
    },
    onApply: ({ themeId, allChartColors }) => {
      if (!app) return;
      for (let i = 0; i < (app.charts || []).length; i++) {
        const ch = app.charts[i];
        if (allChartColors && allChartColors[i]) ch.s.colors = allChartColors[i];
        else delete ch.s.colors;
      }
      app.setTheme?.(themeId);
    },
  });
}
