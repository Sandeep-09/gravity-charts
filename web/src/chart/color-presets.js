// App-wide appearance preference, independent of theme and chart-slot settings.
let selected='gocharting';
export const isPreviousColors=()=>selected==='previous';
export function applyColorPreset(value,root=globalThis.document?.documentElement) {
  selected=value==='previous'?'previous':'gocharting';
  if(root)root.dataset.colorPreset=selected;
  return selected;
}
