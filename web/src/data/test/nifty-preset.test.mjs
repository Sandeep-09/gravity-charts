import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNiftyComparisonPreset } from '../nifty-preset.js';

test('saved Nifty charts adopt 5m fixed-row footprints once while CME workspaces retain their settings', () => {
  const nq = { id: 1, charts: [{ root: 'NQ', tf: 60, type: 'candles', spacing: 6 }] };
  const gc = { id: 2, charts: [{ root: 'GC', tf: 300, type: 'heatmap' }] };
  const state = { workspaces: [structuredClone(nq), structuredClone(gc), { id: 3, charts: [{ root: 'NIFTY', tf: 60, type: 'candles', indicators: [], studyInputs: {} }] }] };
  applyNiftyComparisonPreset(state);
  const chart = state.workspaces[2].charts[0];
  assert.equal(chart.tf, 300); assert.equal(chart.type, 'footprint'); assert.equal(chart.studyInputs.footprint.rowTicks, 25);
  assert.equal(chart.spacing, 180); assert.ok(chart.indicators.some(x => x.id === 'barstats'));
  assert.equal(chart.bubbles, false);
  assert.deepEqual(state.workspaces[0], nq); assert.deepEqual(state.workspaces[1], gc);
  chart.tf = 900; chart.studyInputs.footprint.rowTicks = 50;
  applyNiftyComparisonPreset(state);
  assert.equal(chart.tf, 900); assert.equal(chart.studyInputs.footprint.rowTicks, 50);
});

test('initial comparison zoom becomes readable without resetting customized charts', () => {
  const standard = { root: 'NIFTY', tf: 300, type: 'footprint', spacing: 90 };
  const customized = { root: 'NIFTY', tf: 900, type: 'footprint', spacing: 120 };
  const state = { niftyComparisonVersion: 1, workspaces: [{ charts: [standard, customized] }] };
  applyNiftyComparisonPreset(state);
  assert.equal(standard.spacing, 180);
  assert.equal(customized.spacing, 120);
  assert.equal(customized.tf, 900);
  standard.spacing = 80;
  applyNiftyComparisonPreset(state);
  assert.equal(standard.spacing, 80);
});
