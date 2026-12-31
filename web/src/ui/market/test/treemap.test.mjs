import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTheme, THEMES } from '../../../chart/theme.js';
import {
  changeTileColors,
  contrastRatio,
  hitTestTreemap,
  layoutGroupedTreemap,
  layoutTreemap,
  navigateTreemap,
  worstAspectRatio,
} from '../treemap.js';

const approx = (actual, expected, eps = 1e-6, msg = '') => {
  assert.ok(Math.abs(actual - expected) <= eps, `${msg} expected ${expected} ± ${eps}, got ${actual}`);
};

test('squarified treemap reproduces hand-worked Bruls-Huizing-van Wijk 600x400 geometry', () => {
  // Classic example: values [6, 6, 4, 3, 2, 2, 1], sum = 24, rect = 600x400 (area = 240000 -> 10000 px^2 per unit).
  // First row: [6, 6] along height 400 -> width = 120000 / 400 = 300; heights = 200, 200.
  // Remaining: (300, 0, 300, 400). Second row: [4, 3] along width 300 -> height = 70000 / 300 = 233.333333...
  //   item 4 width = 300 * 4/7 = 171.428571..., item 3 width = 300 * 3/7 = 128.571429...
  // Remaining: (300, 700/3, 300, 500/3), shortSide = 500/3.
  //   [2] alone: worst = (500/3)^2 / 20000 = 1.38889; [2, 2] worst = 2.88 -> commit [2] alone -> (300, 700/3, 120, 500/3).
  // Remaining: (420, 700/3, 180, 500/3), shortSide = 500/3.
  //   [2] alone: worst = 1.38889; [2, 1] worst = 3.24 -> commit [2] alone -> (420, 700/3, 120, 500/3).
  // Remaining: (540, 700/3, 60, 500/3) -> commit [1] -> (540, 700/3, 60, 500/3).
  const items = [
    { id: 'A', value: 6 },
    { id: 'B', value: 6 },
    { id: 'C', value: 4 },
    { id: 'D', value: 3 },
    { id: 'E', value: 2 },
    { id: 'F', value: 2 },
    { id: 'G', value: 1 },
  ];
  const tiles = layoutTreemap(items, { x: 0, y: 0, width: 600, height: 400 });
  assert.equal(tiles.length, 7);

  const byId = Object.fromEntries(tiles.map(t => [t.id, t]));
  approx(byId.A.x, 0); approx(byId.A.y, 0); approx(byId.A.w, 300); approx(byId.A.h, 200);
  approx(byId.B.x, 0); approx(byId.B.y, 200); approx(byId.B.w, 300); approx(byId.B.h, 200);
  approx(byId.C.x, 300); approx(byId.C.y, 0); approx(byId.C.w, 1200 / 7); approx(byId.C.h, 700 / 3);
  approx(byId.D.x, 300 + 1200 / 7); approx(byId.D.y, 0); approx(byId.D.w, 900 / 7); approx(byId.D.h, 700 / 3);
  approx(byId.E.x, 300); approx(byId.E.y, 700 / 3); approx(byId.E.w, 120); approx(byId.E.h, 500 / 3);
  approx(byId.F.x, 420); approx(byId.F.y, 700 / 3); approx(byId.F.w, 120); approx(byId.F.h, 500 / 3);
  approx(byId.G.x, 540); approx(byId.G.y, 700 / 3); approx(byId.G.w, 60); approx(byId.G.h, 500 / 3);

  // Every tile's exact pixel area equals value * 10000
  for (const it of items) {
    const t = byId[it.id];
    approx(t.w * t.h, it.value * 10000, 1e-4, `area of ${it.id}`);
    approx(t.share, it.value / 24, 1e-9, `share of ${it.id}`);
  }
});

test('treemap conserves area, stays in bounds and has zero overlap for varied sizes', () => {
  const rect = { x: 10, y: 20, width: 800, height: 500 };
  const items = Array.from({ length: 30 }, (_, i) => ({ id: `S${i}`, value: (i + 1) * (i + 1) * 13 }));
  const totalVal = items.reduce((s, x) => s + x.value, 0);
  const tiles = layoutTreemap(items, rect);
  assert.equal(tiles.length, 30);

  let areaSum = 0;
  for (const t of tiles) {
    assert.ok(t.w > 0 && t.h > 0);
    assert.ok(t.x >= rect.x - 1e-9 && t.y >= rect.y - 1e-9);
    assert.ok(t.x + t.w <= rect.x + rect.width + 1e-9);
    assert.ok(t.y + t.h <= rect.y + rect.height + 1e-9);
    const expectedArea = (t.value / totalVal) * rect.width * rect.height;
    approx(t.w * t.h, expectedArea, 1e-4, t.id);
    areaSum += t.w * t.h;
  }
  approx(areaSum, rect.width * rect.height, 1e-3, 'total area');

  // Pairwise non-overlap
  for (let i = 0; i < tiles.length; i++) {
    for (let j = i + 1; j < tiles.length; j++) {
      const a = tiles[i], b = tiles[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      assert.ok(ox <= 1e-6 || oy <= 1e-6, `overlap between ${a.id} and ${b.id}: ${ox}x${oy}`);
    }
  }
});

test('treemap filters non-positive / invalid values and handles empty or zero rects', () => {
  const items = [
    { id: 'zero', value: 0 },
    { id: 'neg', value: -5 },
    { id: 'nan', value: NaN },
    { id: 'inf', value: Infinity },
    { id: 'ok', value: 10 },
  ];
  const tiles = layoutTreemap(items, { x: 0, y: 0, width: 200, height: 100 });
  assert.equal(tiles.length, 1);
  assert.equal(tiles[0].id, 'ok');
  approx(tiles[0].w, 200);
  approx(tiles[0].h, 100);
  assert.deepEqual(layoutTreemap([], { x: 0, y: 0, width: 200, height: 100 }), []);
  assert.deepEqual(layoutTreemap(items, { x: 0, y: 0, width: 0, height: 100 }), []);
  assert.equal(worstAspectRatio([], 100), Infinity);
});

test('grouped treemap stays ungrouped without sectors and groups cleanly when sector map is supplied', () => {
  const noSectors = [
    { id: 'A', value: 60 },
    { id: 'B', value: 40 },
  ];
  const ungrouped = layoutGroupedTreemap(noSectors, { x: 0, y: 0, width: 500, height: 300 }, { grouped: true });
  assert.equal(ungrouped.grouped, false);
  assert.equal(ungrouped.groups.length, 0);
  assert.equal(ungrouped.tiles.length, 2);

  const withSectors = [
    { id: 'HDFCBANK', value: 60, sector: 'Financials' },
    { id: 'ICICIBANK', value: 40, sector: 'Financials' },
    { id: 'TCS', value: 50, sector: 'IT' },
    { id: 'OTHER', value: 50, sector: null },
  ];
  // Total = 200: Financials = 100 (50%), IT = 50 (25%), Unassigned = 50 (25%)
  const grouped = layoutGroupedTreemap(withSectors, { x: 0, y: 0, width: 400, height: 200 }, { grouped: true, headerHeight: 20, groupPadding: 2 });
  assert.equal(grouped.grouped, true);
  assert.equal(grouped.groups.length, 3);
  assert.equal(grouped.tiles.length, 4);

  const fin = grouped.groups.find(g => g.name === 'Financials');
  const it = grouped.groups.find(g => g.name === 'IT');
  const unassigned = grouped.groups.find(g => g.name === 'Unassigned');
  assert.ok(fin && it && unassigned);
  approx(fin.w * fin.h, 40000, 1e-4, 'Financials gets 50% of 80000');
  approx(it.w * it.h, 20000, 1e-4, 'IT gets 25% of 80000');
  approx(unassigned.w * unassigned.h, 20000, 1e-4, 'Unassigned gets 25% of 80000');

  // Every member tile stays strictly inside its group's inner area (below header).
  for (const g of grouped.groups) {
    for (const t of g.tiles) {
      assert.ok(t.x >= g.x + g.pad - 1e-9);
      assert.ok(t.y >= g.y + g.pad + g.headerH - 1e-9);
      assert.ok(t.x + t.w <= g.x + g.w - g.pad + 1e-9);
      assert.ok(t.y + t.h <= g.y + g.h - g.pad + 1e-9);
    }
  }
});

test('hit-test and keyboard arrow navigation move geometrically between tiles', () => {
  const tiles = layoutTreemap(
    [{ id: 'A', value: 1 }, { id: 'B', value: 1 }, { id: 'C', value: 1 }, { id: 'D', value: 1 }],
    { x: 0, y: 0, width: 200, height: 200 },
  );
  // 2x2 equal split: A=(0,0,100,100), B=(0,100,100,100), C=(100,0,100,100), D=(100,100,100,100)
  assert.equal(hitTestTreemap(tiles, 50, 50)?.id, 'A');
  assert.equal(hitTestTreemap(tiles, 150, 150)?.id, 'D');
  assert.equal(hitTestTreemap(tiles, -1, 50), null);

  assert.equal(navigateTreemap(tiles, 'A', 'ArrowRight')?.id, 'C');
  assert.equal(navigateTreemap(tiles, 'A', 'ArrowDown')?.id, 'B');
  assert.equal(navigateTreemap(tiles, 'D', 'ArrowLeft')?.id, 'B');
  assert.equal(navigateTreemap(tiles, 'D', 'ArrowUp')?.id, 'C');
  assert.equal(navigateTreemap(tiles, 'C', 'Home')?.id, 'A');
  assert.equal(navigateTreemap(tiles, 'A', 'End')?.id, 'D');
});

test('heatmap tile colours maintain >= 4.5:1 WCAG contrast across light and dark themes', () => {
  const samples = [-5, -3, -1.5, -0.25, 0, 0.25, 1.5, 3, 5, null];
  for (const mode of ['dark', 'light']) {
    applyTheme(mode, null);
    for (const pct of samples) {
      const c = changeTileColors(pct, { scaleCap: 3, theme: THEMES[mode] });
      assert.ok(c.contrast >= 4.5, `${mode} theme at ${pct}% contrast ${c.contrast.toFixed(2)} < 4.5`);
      approx(contrastRatio(c.fillRgb, c.textRgb), c.contrast, 1e-6);
    }
    // Positive, negative and flat tiles must have distinct fills.
    const up = changeTileColors(2.5, { theme: THEMES[mode] });
    const dn = changeTileColors(-2.5, { theme: THEMES[mode] });
    const flat = changeTileColors(0, { theme: THEMES[mode] });
    assert.notEqual(up.fill, dn.fill);
    assert.notEqual(up.fill, flat.fill);
    assert.notEqual(dn.fill, flat.fill);
  }
  applyTheme('dark', null);
});
