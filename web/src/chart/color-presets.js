// App-wide appearance preference, independent of theme and chart-slot settings.
export const COLOR_PRESETS = Object.freeze([
  Object.freeze({ id: 'gocharting', label: 'Standard footprint & stats' }),
  Object.freeze({ id: 'previous', label: 'Classic footprint & stats' }),
]);

let selected = 'gocharting';
export const isPreviousColors = () => selected === 'previous';
export const currentColorPreset = () => selected;
export function applyColorPreset(value, root = globalThis.document?.documentElement) {
  selected = value === 'previous' ? 'previous' : 'gocharting';
  if (root) root.dataset.colorPreset = selected;
  return selected;
}
