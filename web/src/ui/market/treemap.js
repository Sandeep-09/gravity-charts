// Squarified treemap layout (Bruls, Huizing, van Wijk 2000), hit-testing,
// keyboard directional navigation, and theme-token heatmap colour mapping.
import { T, isLightTheme } from '../../chart/theme.js';
import { parseColor } from '../../indicators/lib/color.js';

/**
 * Worst aspect ratio of a row of normalized areas laid out along `sideLength`.
 */
export function worstAspectRatio(areas, sideLength) {
  if (!areas.length || !(sideLength > 0)) return Infinity;
  let sum = 0, maxA = -Infinity, minA = Infinity;
  for (const a of areas) {
    sum += a;
    if (a > maxA) maxA = a;
    if (a < minA) minA = a;
  }
  if (!(sum > 0) || !(minA > 0)) return Infinity;
  const s2 = sum * sum;
  const w2 = sideLength * sideLength;
  return Math.max((w2 * maxA) / s2, s2 / (w2 * minA));
}

/**
 * Squarified treemap over positive-value items inside `rect = { x, y, width, height }`.
 * Guarantees exact area conservation: sum(tile.w * tile.h) === rect.width * rect.height
 * (within floating-point epsilon) and zero overlap.
 */
export function layoutTreemap(items, rect) {
  const x0 = rect?.x ?? 0, y0 = rect?.y ?? 0;
  const width = rect?.width ?? 0, height = rect?.height ?? 0;
  if (!(width > 0) || !(height > 0) || !Array.isArray(items) || !items.length) return [];

  const valid = items
    .filter(it => it && typeof it.value === 'number' && Number.isFinite(it.value) && it.value > 0)
    .sort((a, b) => (b.value - a.value) || String(a.id ?? '').localeCompare(String(b.id ?? '')));
  if (!valid.length) return [];

  const totalValue = valid.reduce((s, it) => s + it.value, 0);
  const totalArea = width * height;
  const scale = totalArea / totalValue;
  const scaled = valid.map(it => ({ item: it, area: it.value * scale }));

  const out = [];
  let rx = x0, ry = y0, rw = width, rh = height;
  let idx = 0;

  while (idx < scaled.length) {
    const shortSide = Math.min(rw, rh);
    const row = [scaled[idx]];
    const rowAreas = [scaled[idx].area];
    let rowSum = scaled[idx].area;
    let bestWorst = worstAspectRatio(rowAreas, shortSide);
    idx++;

    while (idx < scaled.length) {
      const next = scaled[idx];
      rowAreas.push(next.area);
      const nextWorst = worstAspectRatio(rowAreas, shortSide);
      if (nextWorst <= bestWorst) {
        row.push(next);
        rowSum += next.area;
        bestWorst = nextWorst;
        idx++;
      } else {
        rowAreas.pop();
        break;
      }
    }

    const isLast = idx >= scaled.length;
    if (rw >= rh) {
      // Lay strip vertically along the left edge (height = rh).
      const stripW = isLast ? rw : Math.min(rw, rowSum / rh);
      let cy = ry;
      for (let i = 0; i < row.length; i++) {
        const h = i === row.length - 1 ? Math.max(0, ry + rh - cy) : (row[i].area / rowSum) * rh;
        out.push({
          ...row[i].item,
          x: rx,
          y: cy,
          w: stripW,
          h,
          area: stripW * h,
          share: row[i].item.value / totalValue,
        });
        cy += h;
      }
      rx += stripW;
      rw = Math.max(0, rw - stripW);
    } else {
      // Lay strip horizontally along the top edge (width = rw).
      const stripH = isLast ? rh : Math.min(rh, rowSum / rw);
      let cx = rx;
      for (let i = 0; i < row.length; i++) {
        const w = i === row.length - 1 ? Math.max(0, rx + rw - cx) : (row[i].area / rowSum) * rw;
        out.push({
          ...row[i].item,
          x: cx,
          y: ry,
          w,
          h: stripH,
          area: w * stripH,
          share: row[i].item.value / totalValue,
        });
        cx += w;
      }
      ry += stripH;
      rh = Math.max(0, rh - stripH);
    }
  }

  return out;
}

/**
 * Group items by `sector` when `grouped` is true and at least one item carries a sector.
 * Items without a sector in a grouped layout go into "Unassigned" (never invented).
 * Returns `{ grouped: boolean, groups: [{ name, x, y, w, h, headerH, value, share, tiles }], tiles: [...] }`.
 */
export function layoutGroupedTreemap(items, rect, { grouped = false, headerHeight = 20, groupPadding = 3 } = {}) {
  const x0 = rect?.x ?? 0, y0 = rect?.y ?? 0;
  const width = rect?.width ?? 0, height = rect?.height ?? 0;
  const valid = (Array.isArray(items) ? items : []).filter(it => it && Number.isFinite(it.value) && it.value > 0);
  if (!(width > 0) || !(height > 0) || !valid.length) return { grouped: false, groups: [], tiles: [] };

  const anySector = valid.some(it => typeof it.sector === 'string' && it.sector.trim());
  if (!grouped || !anySector) {
    const tiles = layoutTreemap(valid, { x: x0, y: y0, width, height });
    return { grouped: false, groups: [], tiles };
  }

  const bySector = new Map();
  for (const it of valid) {
    const name = (typeof it.sector === 'string' && it.sector.trim()) ? it.sector.trim() : 'Unassigned';
    let list = bySector.get(name);
    if (!list) bySector.set(name, list = []);
    list.push(it);
  }

  const groupNodes = [...bySector.entries()].map(([name, members]) => ({
    id: name,
    name,
    members,
    value: members.reduce((s, it) => s + it.value, 0),
  }));

  const groupRects = layoutTreemap(groupNodes, { x: x0, y: y0, width, height });
  const groups = [];
  const tiles = [];

  for (const g of groupRects) {
    const pad = g.w > groupPadding * 4 && g.h > groupPadding * 4 ? groupPadding : 0;
    const hdr = g.h > headerHeight + 18 && g.w > 44 ? headerHeight : 0;
    const inner = {
      x: g.x + pad,
      y: g.y + pad + hdr,
      width: Math.max(0, g.w - pad * 2),
      height: Math.max(0, g.h - pad * 2 - hdr),
    };
    const memberTiles = layoutTreemap(g.members, inner).map(t => ({ ...t, group: g.name }));
    groups.push({
      name: g.name,
      x: g.x,
      y: g.y,
      w: g.w,
      h: g.h,
      headerH: hdr,
      pad,
      value: g.value,
      share: g.share,
      count: g.members.length,
      tiles: memberTiles,
    });
    tiles.push(...memberTiles);
  }

  return { grouped: true, groups, tiles };
}

/**
 * Hit-test point (px, py) against laid-out tiles.
 */
export function hitTestTreemap(tiles, px, py) {
  if (!Array.isArray(tiles)) return null;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    if (px >= t.x && px <= t.x + t.w && py >= t.y && py <= t.y + t.h) return t;
  }
  return null;
}

/**
 * Keyboard directional navigation between treemap tiles.
 * Picks the nearest tile whose centre lies in the requested arrow direction,
 * preferring orthogonal overlap along the perpendicular axis.
 */
export function navigateTreemap(tiles, currentId, key) {
  if (!Array.isArray(tiles) || !tiles.length) return null;
  if (key === 'Home') return tiles[0];
  if (key === 'End') return tiles[tiles.length - 1];
  const cur = tiles.find(t => t.id === currentId);
  if (!cur) return tiles[0];

  const cx = cur.x + cur.w / 2, cy = cur.y + cur.h / 2;
  let best = null, bestScore = Infinity;

  for (const t of tiles) {
    if (t.id === cur.id) continue;
    const tx = t.x + t.w / 2, ty = t.y + t.h / 2;
    const dx = tx - cx, dy = ty - cy;
    let primary = 0, secondary = 0;
    if (key === 'ArrowRight') { if (dx <= 1) continue; primary = dx; secondary = Math.abs(dy); }
    else if (key === 'ArrowLeft') { if (dx >= -1) continue; primary = -dx; secondary = Math.abs(dy); }
    else if (key === 'ArrowDown') { if (dy <= 1) continue; primary = dy; secondary = Math.abs(dx); }
    else if (key === 'ArrowUp') { if (dy >= -1) continue; primary = -dy; secondary = Math.abs(dx); }
    else return cur;

    const score = primary + secondary * 2.2;
    if (score < bestScore) { bestScore = score; best = t; }
  }
  return best || cur;
}

// ---------- Theme-aware colour scale using T from web/src/chart/theme.js

function srgbToLinear(c) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(rgb) {
  return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
}

export function contrastRatio(rgbA, rgbB) {
  const l1 = relativeLuminance(rgbA), l2 = relativeLuminance(rgbB);
  const hi = Math.max(l1, l2), lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function rgbTuple(color, fallback) {
  if (Array.isArray(color)) return [color[0], color[1], color[2]];
  const parsed = parseColor(color);
  return parsed ? [parsed[0], parsed[1], parsed[2]] : fallback;
}

function mixRgb(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

const toRgbStr = rgb => `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;

/**
 * Compute fill, text, subtext and border colours for a heatmap tile from active theme `T`.
 * Uses `T.statsPositive`, `T.statsNegative`, `T.statsBase`, `T.border`, `T.text`, `T.text2`
 * and dynamically chooses high-contrast text (WCAG AA >= 4.5:1) in both dark and light modes.
 */
export function changeTileColors(chgPct, { scaleCap = 3, theme = T } = {}) {
  const light = theme.bg === '#ffffff' || (theme === T && isLightTheme());
  const base = rgbTuple(theme.statsBase || theme.bg, light ? [255, 255, 255] : [18, 18, 20]);
  const neutral = light
    ? rgbTuple(theme.neutralCell, [243, 245, 247])
    : mixRgb(base, rgbTuple(theme.border, [34, 34, 34]), 0.85);
  // Light mode uses T.up (#119d7d) & T.down (#e93c32) as soft-to-medium tints on the light surface
  // so every tile keeps crisp dark ink (T.text) at >= 5:1 contrast without crossing a mid-luminance dead zone.
  // Dark mode uses T.statsPositive & T.statsNegative on the dark surface with crisp light ink (T.blockText).
  const pos = rgbTuple(light ? theme.up : (theme.statsPositive || theme.up), light ? [17, 157, 125] : [16, 121, 45]);
  const neg = rgbTuple(light ? theme.down : (theme.statsNegative || theme.down), light ? [233, 60, 50] : [186, 38, 57]);

  let fillRgb = neutral;
  if (chgPct != null && Number.isFinite(chgPct) && chgPct !== 0) {
    const cap = scaleCap > 0 ? scaleCap : 3;
    const norm = Math.min(1, Math.abs(chgPct) / cap);
    const intensity = light ? (0.14 + 0.46 * Math.pow(norm, 0.78)) : (0.20 + 0.72 * Math.pow(norm, 0.78));
    fillRgb = mixRgb(neutral, chgPct > 0 ? pos : neg, intensity);
  }

  const darkInk = rgbTuple(theme.text, [37, 41, 46]);
  const lightInk = light ? rgbTuple(theme.tagText, [255, 255, 255]) : rgbTuple(theme.blockText || theme.text, [242, 244, 248]);
  const darkAlt = [20, 23, 28];
  const lightAlt = [250, 251, 253];

  const cDark = contrastRatio(fillRgb, darkInk);
  const cLight = contrastRatio(fillRgb, lightInk);
  const useLightText = cLight >= cDark;
  let textRgb = useLightText ? lightInk : darkInk;
  if (contrastRatio(fillRgb, textRgb) < 4.5) {
    const alt = useLightText ? lightAlt : darkAlt;
    if (contrastRatio(fillRgb, alt) > contrastRatio(fillRgb, textRgb)) textRgb = alt;
  }

  const subRgb = mixRgb(textRgb, fillRgb, 0.20);
  const borderRgb = light ? rgbTuple(theme.bg, [255, 255, 255]) : rgbTuple(theme.bg, [18, 18, 20]);

  return {
    fill: toRgbStr(fillRgb),
    fillRgb,
    text: toRgbStr(textRgb),
    textRgb,
    subtext: toRgbStr(subRgb),
    border: toRgbStr(borderRgb),
    contrast: contrastRatio(fillRgb, textRgb),
  };
}
