// Colour helpers. `alpha(color, pct)` returns the colour at pct% opacity as an rgba() string.

const NAMED = {
  red: [255, 0, 0], green: [0, 128, 0], blue: [0, 0, 255], white: [255, 255, 255], black: [0, 0, 0],
  orange: [255, 165, 0], yellow: [255, 255, 0], purple: [128, 0, 128], gray: [128, 128, 128], grey: [128, 128, 128],
};

export function parseColor(c) {
  if (typeof c !== "string") return null;
  const s = c.trim().toLowerCase();
  if (s[0] === "#") {
    let h = s.slice(1);
    if (h.length === 3 || h.length === 4) h = [...h].map((x) => x + x).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    const v = parseInt(h, 16);
    if (Number.isNaN(v)) return null;
    if (h.length === 8) return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, (v & 255) / 255];
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 1];
  }
  const m = s.match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const p = m[1].split(",").map((x) => parseFloat(x));
    if (p.length >= 3 && p.slice(0, 3).every((x) => !Number.isNaN(x))) return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  }
  if (NAMED[s]) return [...NAMED[s], 1];
  return null;
}

const alphaCache = new Map();

export function alpha(c, pct) {
  const key = `${c}|${pct}`;
  let out = alphaCache.get(key);
  if (out === undefined) {
    const rgb = parseColor(c);
    if (!rgb) out = c;
    else {
      const a = Math.max(0, Math.min(1, (pct / 100) * rgb[3]));
      out = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${+a.toFixed(3)})`;
    }
    if (alphaCache.size > 4096) alphaCache.clear();
    alphaCache.set(key, out);
  }
  return out;
}

/** colors[i] with the reference's fallback to colors[0]. */
export const pick = (colors, i) => (Array.isArray(colors) && colors.length > i ? colors[i] : Array.isArray(colors) ? colors[0] : colors);

export const LEVEL_COLOR = alpha("#787B86", 70);
export const CLEAR = "rgba(0, 0, 0, 0)";
