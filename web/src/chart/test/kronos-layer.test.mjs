import test from 'node:test';
import assert from 'node:assert/strict';
import { drawKronos } from '../kronos-layer.js';

function canvas() {
  const calls = [];
  const rec = (name) => (...args) => calls.push([name, ...args]);
  const ctx = {
    calls,
    save: rec('save'), restore: rec('restore'), clip: rec('clip'), rect: rec('rect'),
    beginPath: rec('beginPath'), closePath: rec('closePath'), moveTo: rec('moveTo'),
    lineTo: rec('lineTo'), fill: rec('fill'), stroke: rec('stroke'),
    fillText: rec('fillText'), setLineDash: rec('setLineDash'),
  };
  return { ctx, calls };
}

function chart(overrides = {}) {
  const bars = [{ t: 0, c: 100 }, { t: 60000, c: 101 }];
  return {
    bars, tick: .25, decimals: 2, plotW: 500,
    xAtTime: (t) => t / 60000 * 10,
    y: (pane, v) => 100 - v,
    studyIn: () => ({ opacity: .12 }),
    kronos: {
      status: 'ready',
      band: { low: 99, high: 103 },
      forecast: [
        { t: 120000, close: 102, high: 103, low: 100 },
        { t: 180000, close: 104, high: 105, low: 101 },
      ],
    },
    ...overrides,
  };
}

test('draws nothing unless the forecast is ready', () => {
  const { ctx, calls } = canvas();
  drawKronos(chart({ kronos: { status: 'loading' } }), ctx, { top: 0, h: 100 });
  assert.equal(calls.length, 0);
});

test('draws a filled band and a dashed close path', () => {
  const { ctx, calls } = canvas();
  drawKronos(chart(), ctx, { top: 0, h: 100 });
  const names = calls.map((c) => c[0]);
  assert.equal(names[0], 'save');
  assert.equal(names.at(-1), 'restore');
  assert.equal(calls.filter((c) => c[0] === 'fill').length, 1);
  assert.equal(calls.filter((c) => c[0] === 'stroke').length, 1);
  const dash = calls.find((c) => c[0] === 'setLineDash');
  assert.ok(dash && dash[1].length > 0, 'close path must be dashed');
});

test('maps ISO timestamps from the API to epoch ms before drawing', () => {
  const { ctx } = canvas();
  const ch = chart();
  const seen = [];
  ch.xAtTime = (t) => { seen.push(t); return 0; };
  ch.kronos.forecast = [
    { t: '2026-11-03T02:25:00', close: 102, high: 103, low: 100 },
    { t: '2026-11-03T02:30:00', close: 104, high: 105, low: 101 },
  ];
  drawKronos(ch, ctx, { top: 0, h: 100 });
  assert.ok(seen.length > 0);
  assert.ok(seen.every((t) => typeof t === 'number' && Number.isFinite(t)),
    'every xAtTime call must receive a finite epoch-ms number');
});

test('parses a naive ISO timestamp as UTC, not local time', () => {
  const { ctx } = canvas();
  const ch = chart();
  const seen = [];
  ch.xAtTime = (t) => { seen.push(t); return 0; };
  ch.kronos.forecast = [{ t: '2026-11-03T02:25:00', close: 1, high: 2, low: 0 }];
  drawKronos(ch, ctx, { top: 0, h: 100 });
  assert.equal(seen[0], Date.UTC(2026, 10, 3, 2, 25));
});

test('shows an unavailable label when the forecast errored', () => {
  const { ctx, calls } = canvas();
  drawKronos(chart({ kronos: { status: 'error', error: 'kronos service unreachable' } }),
    ctx, { top: 0, h: 100 });
  const texts = calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
  assert.ok(texts.some((t) => /unavailable/i.test(t)), JSON.stringify(texts));
});

test('clips to the plot rect before drawing', () => {
  const { ctx, calls } = canvas();
  drawKronos(chart(), ctx, { top: 10, h: 80 });
  const rect = calls.find((c) => c[0] === 'rect');
  assert.deepEqual(rect.slice(1), [0, 10, 500, 80]);
  assert.ok(calls.findIndex((c) => c[0] === 'clip') < calls.findIndex((c) => c[0] === 'fill'));
});
