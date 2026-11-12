import test from 'node:test';
import assert from 'node:assert/strict';
import { drawLVNZones } from '../lvn-overlay.js';

function canvas() {
  const rects = [], labels = [], calls = [];
  const ctx = { save: () => calls.push('save'), restore: () => calls.push('restore'), setLineDash() {},
    fillRect: (...args) => rects.push(args), beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    measureText: s => ({ width: s.length * 5 }), fillText: s => labels.push(s) };
  return { ctx, rects, labels, calls };
}

test('a locked zone spans its inclusive tick edges from the lock bar to the right edge', () => {
  const { ctx, rects, labels, calls } = canvas();
  const ch = { tick: .25, decimals: 2, plotW: 500, bars: [{ t: 1000 }], spacing: 10,
    xAtTime: t => (t === 4000 ? 120 : 10), y: (p, value) => 100 - value,
    lvnLayer: { status: 'ready', range: { sessionEnd: 1e12 }, label: () => '1 today',
      zones: () => [{ lo: 25, hi: 25.75, from: 4000 }] },
    studyIn: () => ({ opacity: .15, showLabels: true }) };
  drawLVNZones(ch, ctx, { top: 0, h: 100 });
  assert.equal(rects.length, 1);
  assert.deepEqual(rects[0], [120, 74.125, 380, 1]);
  assert.ok(labels.some(s => s.includes('25.00') && s.includes('25.75')));
  assert.ok(labels.includes('LVN · 1 today'));
  assert.equal(calls[0], 'save'); assert.equal(calls.at(-1), 'restore');
});

test('zones stop at the session end when later sessions are on screen', () => {
  const { ctx, rects } = canvas();
  const ch = { tick: .1, decimals: 1, plotW: 500, bars: [{ t: 1000 }, { t: 9000 }], spacing: 10,
    xAtTime: t => (t === 5000 ? 300 : 50), y: (p, value) => 100 - value,
    lvnLayer: { status: 'ready', range: { sessionEnd: 5000 }, label: () => '', zones: () => [{ lo: 10, hi: 10.5, from: 2000 }] },
    studyIn: () => ({ opacity: .15, showLabels: false }) };
  drawLVNZones(ch, ctx, { top: 0, h: 100 });
  assert.equal(rects[0][0], 50); assert.equal(rects[0][2], 250);
});
