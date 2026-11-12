const ID = /^[a-z][a-z0-9_-]{2,63}$/;
const COLOR = /^(#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/i;
const RESERVED = new Set(['constructor', 'prototype', '__proto__']);

async function rejectBuiltinId(value) {
  if (RESERVED.has(value?.id)) throw new Error('This extension id is reserved. Choose a custom id.');
  const [{ TOOLS }, { INDICATORS }, { OF_INDICATORS }] = await Promise.all([
    import('../web/src/chart/drawings/types.js'), import('../web/src/indicators/index.js'), import('../web/src/chart/of-indicators.js'),
  ]);
  if ([TOOLS, INDICATORS, OF_INDICATORS].some(map => Object.hasOwn(map, value?.id))) throw new Error('This extension id belongs to a built-in tool or indicator. Choose a custom id.');
}

export function validateDrawingExtension(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('An extension must be a JSON object.');
  if (value.schemaVersion !== 1 || value.kind !== 'drawing') throw new Error('Expected a drawing extension with schemaVersion 1.');
  if (!ID.test(value.id)) throw new Error('Extension id must be 3–64 lowercase letters, numbers, underscores or hyphens, starting with a letter.');
  if (RESERVED.has(value.id)) throw new Error('This extension id is reserved. Choose a custom id.');
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80) throw new Error('Extension name must contain 1–80 characters.');
  // A known base keeps installation declarative: generated packages cannot execute JavaScript.
  if (value.base !== 'rect') throw new Error('Drawing extensions currently support the rect base.');
  const style = {};
  if (value.style != null && (typeof value.style !== 'object' || Array.isArray(value.style))) throw new Error('Drawing style must be an object.');
  for (const key of ['color', 'fill']) if (value.style?.[key] != null) {
    if (typeof value.style[key] !== 'string' || !COLOR.test(value.style[key])) throw new Error(`Invalid ${key} color.`);
    style[key] = value.style[key];
  }
  if (value.style?.width != null) {
    if (!Number.isFinite(value.style.width) || value.style.width < 0.5 || value.style.width > 12) throw new Error('Drawing width must be between 0.5 and 12.');
    style.width = value.style.width;
  }
  if (value.style?.fillAlpha != null) {
    if (!Number.isFinite(value.style.fillAlpha) || value.style.fillAlpha < 0 || value.style.fillAlpha > 1) throw new Error('Drawing fillAlpha must be between 0 and 1.');
    style.fillAlpha = value.style.fillAlpha;
  }
  for (const key of ['extendLeft', 'extendRight']) if (value[key] != null && typeof value[key] !== 'boolean') throw new Error(`${key} must be boolean.`);
  return { schemaVersion: 1, id: value.id, name: value.name.trim(), kind: 'drawing', base: 'rect', style,
    extendLeft: value.extendLeft === true, extendRight: value.extendRight === true };
}

export async function validateManifest(value) {
  await rejectBuiltinId(value);
  if (value?.kind === 'drawing') return validateDrawingExtension(value);
  if (value?.kind === 'indicator') {
    const { validateIndicatorExtension } = await import('../web/src/indicators/extensions.js');
    return validateIndicatorExtension(value);
  }
  throw new Error('Extension kind must be drawing or indicator.');
}

export function parseManifestOutput(output) {
  const text = String(output).trim();
  const candidates = [text, ...[...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map(m => m[1].trim())];
  // Provider JSON envelopes and JSONL event formats keep the model's text inside known fields.
  for (const line of text.split('\n')) {
    try {
      const event = JSON.parse(line);
      for (const value of [event.result, event.response, event.text, event.part?.text, event.item?.text, event.structured_output]) {
        if (typeof value === 'string') candidates.push(value.trim());
        else if (value?.kind) return value;
      }
      if (event.kind) return event;
    } catch { /* A provider can also produce plain JSON or fenced JSON. */ }
  }
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index];
    try { const parsed = JSON.parse(candidate); if (parsed?.kind) return parsed; } catch { /* Try a fenced payload below. */ }
    if (index > 0) for (const match of candidate.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) {
      try { const parsed = JSON.parse(match[1]); if (parsed?.kind) return parsed; } catch { /* Ignore malformed blocks. */ }
    }
  }
  throw new Error('The agent did not return a valid extension JSON object.');
}
