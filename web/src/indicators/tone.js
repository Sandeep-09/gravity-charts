// Colour helpers for indicator definitions. Roles are described in web/src/chart/INDICATOR-UI.md.
import { alpha } from "./lib/color.js";
import { inp } from "./lib/common.js";

/** A colour at pct% opacity. alpha() cannot do this for a theme role, which has no value until it is drawn. */
export const fade = (color, pct) => (typeof color === "string" && color.startsWith("theme:") && !color.includes("/") ? `${color}/${pct}` : alpha(color, pct));

/** The `colors` input from [default colour, label] pairs. */
export function colorList(...entries) {
  return { ...inp.colors(entries.map((e) => e[0]), entries.length > 1 ? "Colors" : "Color"), labels: entries.map((e) => e[1]) };
}
