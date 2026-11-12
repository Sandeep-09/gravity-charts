import test from 'node:test';
import assert from 'node:assert/strict';
import * as studies from '../studies.js';

test('Auto footprint labels follow the resolved renderer rather than the saved chart type',()=>{
  assert.equal(typeof studies.footprintDisplay,'function');
  const chart={root:'NIFTY',type:'footprint',studyInputs:{footprint:{mode:'Delta',rowTicks:25}}};
  const before=structuredClone(chart);
  const candles=studies.footprintDisplay(chart,'candles',true);
  const footprint=studies.footprintDisplay(chart,'footprint',true);
  assert.equal(candles.text,'Auto · Candles');
  assert.equal(footprint.text,'Auto · Footprint');
  assert.match(candles.tip,/zoom in/i);
  assert.match(footprint.tip,/without recorded flow/i);
  assert.equal(candles.hint,false);
  assert.equal(footprint.hint,false);
  assert.deepEqual(chart,before);
});

test('Always footprint retains its compact zoom hint and explicit label',()=>{
  const chart={root:'NQ',type:'footprint',studyInputs:{footprint:{zoomBehavior:'Always footprint'}}};
  const compact=studies.footprintDisplay(chart,'compact',true);
  const full=studies.footprintDisplay(chart,'footprint',false);
  assert.equal(compact.text,'Footprint');
  assert.equal(compact.hint,true);
  assert.equal(full.text,'Footprint');
  assert.equal(full.hint,false);
  assert.match(compact.tip,/compact/i);
});
