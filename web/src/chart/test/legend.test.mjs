import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { icon } from '../../icons.js';
import * as util from '../../util.js';
import * as studies from '../studies.js';
import * as visibility from '../indicator-visibility.js';
import * as contract from '../../data/contract-expiry.js';

// Supply the network-owning hub at the module boundary; exercise the real legend
// DOM output without creating a browser WebSocket or its perpetual timers.
function legendFixture({ view = 'candles', hidden = false, zoomBehavior = 'Auto candles' } = {}) {
  const source=fs.readFileSync(new URL('../legend.js',import.meta.url),'utf8')
    .replace(/^import .*;\n/gm,'').replace('export class Legend','class Legend');
  const meta={root:'NIFTY',symbol:'NIFTYV6',provider:'Dhan',exchange:'NSE',decimals:2,lotSize:65};
  const hub={meta:()=>meta,watchlist:new Map(),feed:{state:'open'},status:null};
  const Legend=vm.runInNewContext(source+'\nLegend;',{
    ...util,...studies,...visibility,...contract,icon,hub,
    chartFeedStatus:()=>({cls:'stale',text:'Stale 4m',detail:'No fresh chart updates'}),
  });
  const ch={
    s:{root:'NIFTY',type:'footprint',tf:300,studyHidden:{footprint:hidden},studyInputs:{footprint:{zoomBehavior}}},
    sym:{meta,lastTs:Date.now()},app:{marketOpen:true},inds:{list:[],hidesPrice:()=>false},panes:[],
    activeStudies:()=>[],invalidate:()=>{},footprintView:()=>view,
  };
  const el={innerHTML:'',querySelector:()=>null},panesEl={innerHTML:''};
  const legend=Object.assign(Object.create(Legend.prototype),{
    ch,el,panesEl,update:()=>{},liveState:()=>({cls:'stale',text:'Stale 4m',detail:'No fresh chart updates'}),
  });
  return {legend,ch,el,Legend,hub};
}

test('legend renders the Auto candle state while retaining the stale feed chip',()=>{
  const {legend,el}=legendFixture();
  legend.render();
  assert.match(el.innerHTML,/Auto · Candles/);
  assert.match(el.innerHTML,/Stale 4m/);
  assert.match(el.innerHTML,/data-tip="No fresh chart updates"/);
  assert.doesNotMatch(el.innerHTML,/lg-fp-hint/);
});

test('legend updates its resolved footprint mode without rebuilding the chart settings',()=>{
  const {legend,ch,el}=legendFixture({view:'footprint'});
  const label={textContent:'Auto · Candles'},chip={dataset:{}};
  const elements={'.lg-fp':chip,'.lg-fp-label':label};
  chip.querySelector=selector=>elements[selector]||null;
  el.querySelector=selector=>elements[selector]||null;
  ch.bars=[];
  legend.ohlcEl={innerHTML:''};legend.volEl={innerHTML:''};
  delete legend.update;
  const before=structuredClone(ch.s);
  legend.update();
  assert.equal(label.textContent,'Auto · Footprint');
  assert.match(chip.dataset.tip,/without recorded flow/i);
  assert.deepEqual(ch.s,before);
});

test('a hidden footprint study does not advertise an active Auto view',()=>{
  const {legend,el}=legendFixture({hidden:true,view:'off'});
  legend.render();
  assert.doesNotMatch(el.innerHTML,/lg-fp/);
});

test('Always footprint keeps the compact-cell hint in the rendered chip',()=>{
  const {legend,ch,el}=legendFixture({view:'compact',zoomBehavior:'Always footprint'});
  ch._fpHint=true;
  legend.render();
  assert.match(el.innerHTML,/lg-fp-label">Footprint</);
  assert.match(el.innerHTML,/lg-fp-hint">· Zoom in for numbers/);
  assert.doesNotMatch(el.innerHTML,/Auto ·/);
});

test('legend delegates feed status to the same resolver used by the status bar',()=>{
  const {legend}=legendFixture();
  delete legend.liveState;
  const state=legend.liveState();
  assert.equal(state.cls,'stale');
  assert.equal(state.text,'Stale 4m');
  assert.equal(state.detail,'No fresh chart updates');
});

test('feed status and its diagnostic tooltip update even while the chart has no bars',()=>{
  const {legend,ch,el}=legendFixture();
  const chip={dataset:{},className:'chip lg-live off',classList:{contains:()=>false},textContent:'Connecting',innerHTML:''};
  el.querySelector=selector=>selector==='.lg-live'?chip:null;
  ch.bars=[];legend.ohlcEl={innerHTML:''};legend.volEl={innerHTML:''};
  delete legend.update;
  legend.update();
  assert.equal(chip.className,'chip lg-live stale');
  assert.equal(chip.innerHTML,'<i></i>Stale 4m');
  assert.equal(chip.dataset.tip,'No fresh chart updates');
});
