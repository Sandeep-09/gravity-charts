// The drawing catalogue: 99 tools in 10 groups, each builder pure and hit-testable.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOOL_GROUPS, TOOLS, TOOL_LIST, TOOL_COUNT, MEASURE, LEVEL_TOOLS,
  toolDef, groupOf, toolLevels, defaultItem, defaultLevels,
} from '../drawings/types.js';
import { shapeDistance } from '../drawings/hit.js';
import { normalizeLevels } from '../drawings/levels.js';

const ctx = () => ({
  W: 800, H: 600, barW: 8, tick: 0.25, pointValue: 20, decimals: 2, symbol: 'NQ',
  priceAt: y => 20000 + (600 - y) * 0.5,
  yAtPrice: p => 600 - (p - 20000) / 0.5,
  xAtTime: () => 100,
  timeLabel: () => '12:00:00',
  upColor: '#23a26d', downColor: '#d9534f',
  profile: { rows: [[80000, 5, 9], [80001, 3, 2], [80002, 7, 4]], poc: 80000, vah: 80002, val: 80000, total: 30, tick: 0.25 },
  vwap: { points: [[0, 300], [10, 290], [20, 280]], sd: [4, 4, 4] },
});

const anchorsFor = def => def.anchors === 'free' ? 5
  : typeof def.anchors === 'number' ? def.anchors
    : Math.max(def.minAnchors || 3, 3) + 1;

const samplePts = n => Array.from({ length: n }, (_, i) => [40 + i * 90, 60 + i * 70]);

const itemFor = def => ({
  text: 'Sample', qty: 2, bands: 2, src: '', icon: 'star',
  levels: def.levels ? defaultLevels(def.id) : undefined,
});

test('the catalogue has the 99 tools of the spec, in ten groups', () => {
  assert.equal(TOOL_COUNT, 99);
  assert.equal(TOOL_GROUPS.length, 10);
  assert.deepEqual(TOOL_GROUPS.map(g => g.tools.length), [13, 5, 11, 14, 16, 17, 12, 7, 2, 2]);
  assert.deepEqual(TOOL_GROUPS.map(g => g.id), ['lines', 'pitchforks', 'shapes', 'fib', 'patterns', 'arrows', 'text', 'projection', 'volume', 'brushes']);
  assert.deepEqual(TOOL_GROUPS.map(g => g.name), ['Lines', 'Pitchforks', 'Shapes', 'Fib and Gann', 'Patterns', 'Arrows and marks', 'Text and notes', 'Projection and measure', 'Volume based', 'Brushes']);
  assert.equal(TOOL_LIST.length, 100);      // plus the measure tool
});

test('every tool id is unique and every definition is complete', () => {
  const ids = TOOL_LIST.map(t => t.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const def of TOOL_LIST) {
    assert.ok(def.id, 'id');
    assert.ok(def.name, def.id + ' name');
    assert.ok(def.icon, def.id + ' icon');
    assert.ok(def.anchors === 'n' || def.anchors === 'free' || def.anchors >= 1, def.id + ' anchors');
    assert.equal(typeof def.build, 'function', def.id + ' build');
    assert.equal(toolDef(def.id), def);
    assert.ok(groupOf(def.id) === def.group || def.id === 'measure');
  }
  assert.equal(toolDef('nope'), null);
  assert.equal(groupOf('nope'), null);
});

test('the tool names match the spec wording', () => {
  const expected = {
    lines: ['Trend Line', 'Ray', 'Info Line', 'Extended Line', 'Trend Angle', 'Horizontal Line', 'Horizontal Ray', 'Vertical Line', 'Cross Line', 'Parallel Line', 'Regression Trend', 'Flat Top/Bottom', 'Disjoint Channel'],
    pitchforks: ['Pitchfork', 'Schiff Pitchfork', 'Modified Schiff', 'Inside Pitchfork', 'Pitchfan'],
    shapes: ['Rectangle', 'Rotated Rectangle', 'Ellipse', 'Circle', 'Triangle', 'Polyline', 'Path', 'Arc', 'Curve', 'Double Curve', 'Sector'],
    fib: ['Fib Retracement', 'Trend-based Fib Extension', 'Fib Channel', 'Fib Circles', 'Speed-resistance Arcs', 'Speed-resistance Fan', 'Fib Spiral', 'Fib Time Zone', 'Trend-based Fib Time', 'Fib Wedge', 'Gann Box', 'Gann Fan', 'Gann Square', 'Gann Square Fixed'],
    patterns: ['ABCD', 'XABCD', 'Cypher', 'Head & Shoulders', 'Triangle Pattern', 'Three Drives', 'Elliott Impulse', 'Elliott Correction', 'Elliott Triangle', 'Elliott Double Combo', 'Elliott Triple Combo', 'Cyclic Lines', 'Time Cycles', 'Sine Line', 'Bar Pattern', 'Ghost Feed'],
    arrows: ['Arrow', 'Arrow Marker', 'Arrow Mark Up', 'Arrow Mark Down', 'Arrow Mark Left', 'Arrow Mark Right', 'Flag', 'Momentum Arrow', 'Flow Arrow', 'Emphasis Arrow', 'Whisper Arrow', 'Subtle Arrow', 'Divergence', 'Journey', 'Fork Arrow', 'Tower', 'Three Paths'],
    text: ['Text', 'Anchored Text', 'Note', 'Anchored Note', 'Callout', 'Price Label', 'Price Note', 'Signpost', 'Comment', 'Image', 'Emoji', 'Icon'],
    projection: ['Long Position', 'Short Position', 'Position Forecast', 'Price Range', 'Date Range', 'Date & Price Range', 'Ruler'],
    volume: ['Fixed Range Volume Profile', 'Anchored VWAP'],
    brushes: ['Pencil', 'Highlighter'],
  };
  for (const g of TOOL_GROUPS) assert.deepEqual(g.tools.map(t => t.name), expected[g.id], g.id);
});

test('every builder returns drawable shapes for its anchor count', () => {
  const kinds = new Set(['poly', 'rect', 'ellipse', 'arc', 'dot', 'arrow', 'text', 'badge', 'image']);
  for (const def of TOOL_LIST) {
    const pts = samplePts(anchorsFor(def));
    const shapes = def.build(pts, ctx(), itemFor(def));
    assert.ok(Array.isArray(shapes) && shapes.length, def.id + ' returned no shapes');
    for (const s of shapes) assert.ok(kinds.has(s.k), def.id + ' produced an unknown shape ' + s.k);
    // and at least one shape is hittable somewhere near the anchors
    assert.ok(shapes.some(s => Number.isFinite(shapeDistance(s, pts[0])) || s.k === 'text' || s.k === 'badge'), def.id + ' is not hit-testable');
  }
});

test('every builder survives missing optional data', () => {
  const bare = { W: 500, H: 400, barW: 6, tick: 0.25, decimals: 2 };
  for (const def of TOOL_LIST) {
    const shapes = def.build(samplePts(anchorsFor(def)), bare, {});
    assert.ok(Array.isArray(shapes), def.id);
  }
});

test('horizontal lines span the plot and show their price', () => {
  const h = TOOLS.hline.build([[120, 300]], ctx(), {});
  assert.equal(h[0].pts[0][0], 0);
  assert.equal(h[0].pts[1][0], 800);
  assert.equal(h[1].k, 'badge');
  assert.equal(h[1].text, '20150.00');
  const hr = TOOLS.hray.build([[120, 300]], ctx(), {});
  assert.equal(hr[0].pts[0][0], 120);
  assert.equal(hr[0].pts[1][0], 800);
});

test('the trend line keeps both anchors and the ray extends past them', () => {
  const t = TOOLS.trend.build([[0, 0], [100, 100]], ctx(), {});
  assert.deepEqual(t[0].pts, [[0, 0], [100, 100]]);
  const r = TOOLS.ray.build([[0, 0], [10, 0]], ctx(), {});
  assert.equal(r[0].pts[1][0], 50);       // 10 + 4 × 10
  assert.equal(r[0].pts[1][1], 0);
});

test('fib retracement draws one labelled row per visible level', () => {
  const levels = defaultLevels('fibRetracement');
  assert.equal(levels.length, 9);
  const shapes = TOOLS.fibRetracement.build([[0, 100], [100, 200]], ctx(), { levels });
  const rows = shapes.filter(s => s.k === 'poly' && s.pts[0][1] === s.pts[1][1]);
  assert.equal(rows.length, levels.length);
  // 0% sits on the first anchor, 100% on the second, 161.8% beyond it
  assert.equal(rows[0].pts[0][1], 100);
  assert.equal(rows[6].pts[0][1], 200);
  assert.equal(rows[levels.length - 1].pts[0][1], 261.8);
  const labels = shapes.filter(s => s.k === 'text').map(s => s.text);
  assert.ok(labels.some(t => t.startsWith('61.8%')));
  assert.ok(labels.every(t => t.includes('.')));   // every label carries a price
  // hidden levels are skipped
  const hidden = levels.map((l, i) => ({ ...l, on: i !== 2 }));
  const fewer = TOOLS.fibRetracement.build([[0, 100], [100, 200]], ctx(), { levels: hidden });
  assert.equal(fewer.filter(s => s.k === 'poly' && s.pts[0][1] === s.pts[1][1]).length, levels.length - 1);
});

test('level tools expose their default level lists', () => {
  for (const id of LEVEL_TOOLS) {
    const def = TOOLS[id];
    assert.ok(def.levels, id + ' should declare levels');
    const list = toolLevels(id, null);
    assert.ok(list.length, id + ' has no default levels');
    assert.ok(list.every(l => Number.isFinite(l.v) && l.label && l.color), id + ' level fields');
  }
  assert.ok(LEVEL_TOOLS.has('speedArcs'));
  assert.ok(!LEVEL_TOOLS.has('trend'));
  assert.ok(normalizeLevels([], 'fibCircles').length > 0);
});

test('pitchfork draws three parallel tines through the median', () => {
  const shapes = TOOLS.pitchfork.build([[0, 0], [100, 0], [100, 100]], ctx(), {});
  assert.equal(shapes.length, 3);
  // median through p0 and the midpoint of p1..p2
  assert.deepEqual(shapes[0].pts[0], [0, 0]);
  const slope = (s) => (s.pts[1][1] - s.pts[0][1]) / (s.pts[1][0] - s.pts[0][0]);
  assert.ok(Math.abs(slope(shapes[0]) - slope(shapes[1])) < 1e-9);
  assert.ok(Math.abs(slope(shapes[0]) - slope(shapes[2])) < 1e-9);
});

test('the long position shows target, stop and the risk-reward ratio', () => {
  const item = { qty: 2 };
  const shapes = TOOLS.longPosition.build([[0, 300], [200, 100], [200, 400]], ctx(), item);
  const texts = shapes.filter(s => s.k === 'text').map(s => s.text).join(' ');
  assert.match(texts, /Target/);
  assert.match(texts, /Stop/);
  assert.match(texts, /R:R 2\.00/);
  assert.match(texts, /2 × NQ/);
  // 200 px = 100 points = 400 ticks at 0.25, $20 a point, 2 lots = $4,000
  assert.match(texts, /400t · \$4000/);
  const short = TOOLS.shortPosition.build([[0, 300], [200, 500], [200, 100]], ctx(), item);
  assert.match(short.filter(s => s.k === 'text').map(s => s.text).join(' '), /R:R/);
});

test('the ruler reports price, percent, ticks, dollars and bars', () => {
  const shapes = TOOLS.ruler.build([[0, 300], [80, 200]], ctx(), { qty: 1 });
  const badge = shapes.find(s => s.k === 'badge');
  assert.match(badge.text, /\+50\.00/);
  assert.match(badge.text, /200t/);
  assert.match(badge.text, /10 bars/);
  assert.match(badge.text, /\$1000/);
});

test('the fixed range profile explains a missing or pending profile', () => {
  const pending = TOOLS.fixedRangeProfile.build([[0, 300], [200, 100]], { ...ctx(), profile: null }, {});
  assert.ok(pending.some(s => s.k === 'text' && /Loading/.test(s.text)));
  const failed = TOOLS.fixedRangeProfile.build([[0, 300], [200, 100]], { ...ctx(), profile: { rows: [] } }, { profileError: 'Volume profile unavailable' });
  assert.ok(failed.some(s => s.k === 'text' && /unavailable/.test(s.text)));
  const ok = TOOLS.fixedRangeProfile.build([[0, 300], [200, 100]], ctx(), {});
  assert.ok(ok.some(s => s.k === 'text' && /POC/.test(s.text)));
  assert.ok(ok.some(s => s.k === 'text' && /30 contracts/.test(s.text)));
});

test('anchored VWAP draws its line and optional sigma bands', () => {
  const one = TOOLS.anchoredVwap.build([[0, 300], [200, 100]], ctx(), { bands: 0 });
  assert.equal(one.filter(s => s.k === 'poly').length, 1);
  const three = TOOLS.anchoredVwap.build([[0, 300], [200, 100]], ctx(), { bands: 2 });
  assert.equal(three.filter(s => s.k === 'poly').length, 5);     // line + 2 × 2 bands
  const missing = TOOLS.anchoredVwap.build([[0, 300]], { ...ctx(), vwap: null }, {});
  assert.ok(missing.some(s => s.k === 'text' && /needs bars/.test(s.text)));
});

test('the icon tool builds an image shape, not an empty box', () => {
  const shapes = TOOLS.iconMark.build([[100, 100]], ctx(), { icon: 'star' });
  assert.equal(shapes[0].k, 'image');
  assert.equal(shapes[0].icon, 'star');
  assert.equal(shapes[0].w, 24);
});

test('defaultItem carries the tool defaults and a fresh id', () => {
  const a = defaultItem('trend', [{ t: 1, p: 2 }, { t: 3, p: 4 }]);
  assert.equal(a.type, 'trend');
  assert.equal(a.name, 'Trend Line');
  assert.equal(a.pts.length, 2);
  assert.ok(Number.isFinite(a.id));
  assert.equal(a.width, 1.5);
  assert.equal(a.locked, false);
  assert.equal(a.hidden, false);
  const b = defaultItem('trend', []);
  assert.notEqual(a.id, b.id);
  assert.equal(defaultItem('fibRetracement', []).levels.length, 9);
  assert.equal(defaultItem('anchoredVwap', []).bands, 0);
  assert.equal(defaultItem('longPosition', []).qty, 1);
  const custom = defaultItem('note', [], { text: 'Hello', name: 'Trade idea' });
  assert.equal(custom.text, 'Hello');
  assert.equal(custom.name, 'Trade idea');
});

test('the measure tool reports its numbers too', () => {
  const shapes = MEASURE.build([[0, 300], [80, 200]], ctx(), {});
  assert.equal(shapes[0].k, 'rect');
  const badge = shapes.find(s => s.k === 'badge');
  assert.match(badge.text, /\+50\.00/);
  assert.match(badge.text, /10 bars/);
  assert.equal(TOOLS.measure, MEASURE);
});

test('brushes build freehand paths from every point', () => {
  const pts = samplePts(6);
  const pencil = TOOLS.pencil.build(pts, ctx(), {});
  assert.equal(pencil[0].k, 'poly');
  assert.ok(pencil[0].pts.length >= pts.length);
  const hl = TOOLS.highlighter.build(pts, ctx(), {});
  assert.equal(hl[0].width, 9);
  assert.ok(hl[0].opacity < 1);
});

test('pattern tools label their pivots', () => {
  const abcd = TOOLS.abcd.build(samplePts(4), ctx(), {});
  assert.deepEqual(abcd.filter(s => s.k === 'text').map(s => s.text), ['A', 'B', 'C', 'D']);
  const hs = TOOLS.headShoulders.build(samplePts(5), ctx(), {});
  assert.deepEqual(hs.filter(s => s.k === 'text').map(s => s.text), ['LS', 'T', 'H', 'T', 'RS']);
});

test('short position labels quote target and stop at their own edges and preserve fractional cash', () => {
  const chart = { ...ctx(), tick: 0.25, priceAt: y => 110 - y / 4, pointValue: 50, decimals: 2 };
  const shapes = TOOLS.shortPosition.build([[0, 40], [200, 41], [200, 38]], chart, { qty: 1 });
  const [target, stop] = shapes.filter(s => s.k === 'text');
  assert.match(target.text, /\+1t · \$12\.5 · 99\.75/);
  assert.equal(target.baseline, 'bottom');
  assert.match(stop.text, /-2t · \$25 · 100\.50/);
  assert.equal(stop.baseline, 'top');
});
