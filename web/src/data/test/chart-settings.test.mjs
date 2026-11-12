import test from 'node:test';
import assert from 'node:assert/strict';
import { createChartSettings, migrateChartSettings, switchChartSymbol, LayoutAutosave } from '../chart-settings.js';
import * as ChartSettings from '../chart-settings.js';
import { applyNiftyComparisonPreset } from '../nifty-preset.js';
import { store } from '../../util.js';
import { STUDY, studyInputs } from '../../chart/studies.js';

test('footprint zoom defaults to Auto candles without replacing saved row or display choices',()=>{
  const chart={root:'NIFTY',type:'footprint',studyInputs:{footprint:{rowTicks:19,mode:'Delta'}}};
  const before=structuredClone(chart),input=STUDY.footprint.inputs.find(input=>input.name==='zoomBehavior');
  assert.equal(studyInputs(chart,'footprint').zoomBehavior,'Auto candles');
  assert.deepEqual(input.options,['Auto candles','Always footprint']);
  assert.equal(input.label,'Zoom behavior');
  assert.equal(studyInputs(chart,'footprint').rowTicks,19);
  assert.equal(studyInputs(chart,'footprint').mode,'Delta');
  assert.deepEqual(chart,before,'resolving a default must not rewrite the saved chart');
});

test('an explicit footprint zoom preference survives autosave, reload and symbol changes independently per slot',()=>{
  const saved={root:'NIFTY',type:'footprint',tf:300,studyInputs:{footprint:{zoomBehavior:'Always footprint',rowTicks:25,mode:'Delta'}}};
  const chart=createChartSettings({},saved),other=createChartSettings({},saved);
  other.studyInputs.footprint.zoomBehavior='Auto candles';
  let encoded='';
  const saver=new LayoutAutosave({read:()=>({charts:[chart,other]}),write:value=>{encoded=JSON.stringify(value);return true;}});
  saver.save();saver.flush();saver.close();
  const reloaded=JSON.parse(encoded);
  switchChartSymbol(reloaded.charts[0],'FUT:RELIANCE');
  switchChartSymbol(reloaded.charts[0],'NIFTY');
  assert.equal(studyInputs(reloaded.charts[0],'footprint').zoomBehavior,'Always footprint');
  assert.equal(studyInputs(reloaded.charts[1],'footprint').zoomBehavior,'Auto candles');
  assert.equal(studyInputs(saved,'footprint').zoomBehavior,'Always footprint');
  assert.equal(studyInputs(reloaded.charts[0],'footprint').mode,'Delta');
  assert.equal(studyInputs(reloaded.charts[0],'footprint').rowTicks,25);
  assert.equal(reloaded.charts[0].tf,300);
});

function configuredChart() {
  return {
    root:'EQ:SBIN',tf:900,type:'footprint',spacing:137,cvd:true,svp:false,bubbles:false,
    studyInputs:{footprint:{rowTicks:19,mode:'Delta'},svp:{va:68,width:31},bubbles:{min:77,scale:1.7}},
    studyHidden:{bubbles:true},indicators:[{id:'sessiontpo',visible:true,inputs:{rowTicks:17,vaMethod:'One row',showCandles:true}}],
    drawings:[{id:'kept-drawing',kind:'line',points:[[1,100],[2,102]]}],
    stockDefaultsApplied:true,stockAutoRowPending:true,
  };
}
function userSettings(chart) {
  const {root,stockAutoRowPending,stockDefaultsApplied,symbolPresets,...settings}=chart;
  return settings;
}
function fakeClock(firstId=1) {
  let next=firstId;
  const jobs=new Map(),delays=[];
  return {
    schedule(fn,delay){const id=next++;jobs.set(id,fn);delays.push(delay);return id;},
    cancel(id){jobs.delete(id);},
    run(){for(const [id,fn]of [...jobs]){jobs.delete(id);fn();}},
    get pending(){return jobs.size;},delays,
  };
}

test('chart setup carries across new and previously configured EQ, FUT, CME and Nifty symbols',()=>{
  const chart=configuredChart();
  chart.symbolPresets={'EQ:RELIANCE':{tf:60,type:'candles',indicators:[]},NIFTY:{tf:300,studyInputs:{footprint:{rowTicks:25}}}};
  const expected=structuredClone(userSettings(chart));
  for(const symbol of ['EQ:RELIANCE','FUT:RELIANCE','EQ:M&M','FUT:BAJAJ-AUTO','NQ','NIFTY','GC','EQ:SBIN']){
    assert.equal(switchChartSymbol(chart,symbol),true);
    assert.equal(chart.root,symbol);
    assert.deepEqual(userSettings(chart),expected,`chart settings retained for ${symbol}`);
    assert.equal(chart.stockAutoRowPending,false,'a delayed old-symbol baseline cannot replace the chosen row size');
    if(symbol.startsWith('EQ:')||symbol.startsWith('FUT:'))assert.equal(chart.stockDefaultsApplied,true);
  }
});

test('selecting the current symbol leaves settings and initial auto-row state untouched',()=>{
  const chart=configuredChart(),before=structuredClone(chart);
  assert.equal(switchChartSymbol(chart,chart.root),false);assert.deepEqual(chart,before);
});

test('new workspace defaults and nested overrides cannot mutate another workspace or the defaults',()=>{
  const defaults={root:'NQ',tf:300,studyInputs:{footprint:{rowTicks:25}},studyHidden:{},indicators:[],drawings:[]};
  const override={root:'EQ:SBIN',indicators:[{id:'sessiontpo',inputs:{rowTicks:30}}]};
  const first=createChartSettings(defaults,override),second=createChartSettings(defaults,{root:'EQ:RELIANCE'});
  first.studyInputs.footprint.rowTicks=17;
  first.indicators[0].inputs.rowTicks=41;
  first.studyHidden.bubbles=true;
  first.drawings.push({id:'workspace-one'});
  assert.equal(second.studyInputs.footprint.rowTicks,25);
  assert.equal(defaults.studyInputs.footprint.rowTicks,25);
  assert.deepEqual(second.indicators,[]);
  assert.deepEqual(defaults.indicators,[]);
  assert.deepEqual(second.drawings,[]);
  assert.deepEqual(second.studyHidden,{});
  assert.equal(override.indicators[0].inputs.rowTicks,30);
});

test('saved workspace overrides are independent when mounted more than once',()=>{
  const saved=configuredChart(),defaults={root:'NQ',indicators:[],studyInputs:{}};
  const a=createChartSettings(defaults,saved),b=createChartSettings(defaults,saved);
  a.indicators[0].inputs.rowTicks=53;
  a.studyInputs.footprint.mode='Bid x Ask';
  assert.equal(b.indicators[0].inputs.rowTicks,17);
  assert.equal(saved.indicators[0].inputs.rowTicks,17);
  assert.equal(b.studyInputs.footprint.mode,'Delta');
});

test('two workspaces on the same symbol retain different order-flow thresholds',()=>{
  const a=createChartSettings({},configuredChart()),b=createChartSettings({},configuredChart());
  a.studyInputs.bubbles.min=120;b.studyInputs.bubbles.min=35;
  switchChartSymbol(a,'EQ:RELIANCE');switchChartSymbol(a,'EQ:SBIN');
  assert.equal(a.studyInputs.bubbles.min,120);assert.equal(b.studyInputs.bubbles.min,35);
  assert.equal(b.root,'EQ:SBIN');
});

test('applying the Nifty preset cannot add its stats or settings to another workspace',()=>{
  const defaults={root:'NQ',tf:300,type:'candles',indicators:[],studyInputs:{},studyHidden:{}};
  const nq=createChartSettings(defaults),gc=createChartSettings(defaults,{root:'GC'}),nifty=createChartSettings(defaults,{root:'NIFTY'});
  const state={workspaces:[{charts:[nq]},{charts:[gc]},{charts:[nifty]}]};
  applyNiftyComparisonPreset(state);
  assert.deepEqual(nq.indicators,[]);assert.deepEqual(gc.indicators,[]);assert.deepEqual(defaults.indicators,[]);
  assert.equal(nq.type,'candles');assert.equal(gc.type,'candles');
  assert.equal(nifty.type,'footprint');assert.equal(nifty.studyInputs.footprint.rowTicks,25);
  assert.equal(nifty.indicators[0].id,'barstats');
});

test('per-symbol migration preserves current layouts, indicator settings and drawings while dropping stale caches',()=>{
  const chart=configuredChart();
  chart.symbolPresets={'EQ:SBIN':{tf:60,indicators:[]},NIFTY:{tf:300,type:'footprint'}};
  const expected=structuredClone(chart);delete expected.symbolPresets;
  const state={ws:0,panels:['book','watchlist'],niftyComparisonVersion:2,
    workspaces:[{id:8,name:'My orderflow',layout:'l2',active:0,charts:[chart,{root:'NIFTY',tf:300,type:'footprint',studyInputs:{footprint:{rowTicks:25}}}]}]};
  assert.strictEqual(migrateChartSettings(state),state);
  assert.equal(state.chartSettingsVersion,1);
  assert.deepEqual(state.workspaces[0].charts[0],expected);
  assert.equal(state.workspaces[0].charts[1].studyInputs.footprint.rowTicks,25);
  assert.equal(state.workspaces[0].id,8);assert.equal(state.workspaces[0].layout,'l2');
  assert.deepEqual(state.panels,['book','watchlist']);assert.equal(state.niftyComparisonVersion,2);
  const snapshot=structuredClone(state);migrateChartSettings(state);assert.deepEqual(state,snapshot);
});

test('legacy big-print thresholds migrate into existing charts without replacing an explicit chart preference',()=>{
  const state={bigMin:{'EQ:SBIN':120},workspaces:[{charts:[
    {root:'EQ:SBIN',studyInputs:{footprint:{rowTicks:9}}},
    {root:'EQ:SBIN',studyInputs:{bubbles:{min:35,scale:1.7}}},
  ]}]};
  migrateChartSettings(state);
  assert.equal(state.workspaces[0].charts[0].studyInputs.bubbles?.min,120);
  assert.equal(state.workspaces[0].charts[0].studyInputs.footprint.rowTicks,9);
  assert.deepEqual(state.workspaces[0].charts[1].studyInputs.bubbles,{min:35,scale:1.7});
});

test('autosave coalesces changes and writes the latest state rather than the first scheduled snapshot',()=>{
  const clock=fakeClock(),writes=[];let state={tf:300};
  const saver=new LayoutAutosave({read:()=>state,write:value=>{writes.push(structuredClone(value));return true;},schedule:clock.schedule,cancel:clock.cancel});
  saver.save();state={tf:900,type:'footprint'};saver.save();
  assert.equal(writes.length,0);assert.equal(clock.pending,1);assert.deepEqual(clock.delays,[300,300]);
  clock.run();assert.deepEqual(writes,[{tf:900,type:'footprint'}]);assert.equal(clock.pending,0);
});

test('a zero-valued timer handle is still cancelled before rescheduling or flushing',()=>{
  const clock=fakeClock(0),writes=[];
  const saver=new LayoutAutosave({read:()=>({tf:900}),write:value=>{writes.push(value);return true;},schedule:clock.schedule,cancel:clock.cancel});
  saver.save();saver.save();assert.equal(clock.pending,1);
  saver.flush();assert.equal(clock.pending,0);clock.run();assert.equal(writes.length,1);
});

test('page-hide flush saves immediately even before the debounce timer could fire',()=>{
  const clock=fakeClock(),writes=[];const state={workspaces:[{charts:[configuredChart()]}]};
  const saver=new LayoutAutosave({read:()=>state,write:value=>{writes.push(JSON.stringify(value));return true;},schedule:clock.schedule,cancel:clock.cancel});
  saver.save();state.workspaces[0].charts[0].studyInputs.footprint.rowTicks=27;
  saver.flush();assert.equal(writes.length,1);assert.equal(clock.pending,0);
  assert.equal(JSON.parse(writes[0]).workspaces[0].charts[0].studyInputs.footprint.rowTicks,27);
  clock.run();assert.equal(writes.length,1,'an old timer cannot overwrite the flushed layout');
});

test('failed local storage writes are reported and remain retryable after storage recovers',()=>{
  const clock=fakeClock(),errors=[],writes=[];let fail=true;
  const saver=new LayoutAutosave({read:()=>({tf:900}),write:value=>{if(fail)return false;writes.push(value);return true;},onError:error=>errors.push(error),schedule:clock.schedule,cancel:clock.cancel});
  saver.save();clock.run();assert.equal(errors.length,1);assert.equal(writes.length,0);
  fail=false;saver.flush();assert.deepEqual(writes,[{tf:900}]);
});

test('throwing storage errors do not escape a settings action or discard the pending layout',()=>{
  const clock=fakeClock(),errors=[];let fail=true,written=null;
  const saver=new LayoutAutosave({read:()=>({type:'footprint'}),write:value=>{if(fail)throw new Error('quota exceeded');written=value;return true;},onError:error=>errors.push(error),schedule:clock.schedule,cancel:clock.cancel});
  saver.save();assert.doesNotThrow(()=>saver.flush());assert.equal(errors.length,1);
  fail=false;saver.flush();assert.deepEqual(written,{type:'footprint'});
});

test('the real browser storage adapter exposes quota failures to autosave and recovers',()=>{
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage'),saved=new Map(),errors=[];
  let blocked=true;
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{setItem(key,value){if(blocked)throw new Error('quota exceeded');saved.set(key,value);}}});
  try{
    const saver=new LayoutAutosave({read:()=>({tf:900}),write:state=>store.set('state',state),onError:error=>errors.push(error)});
    saver.save();assert.equal(saver.flush(),false);assert.equal(errors.length,1);assert.equal(saved.size,0);
    blocked=false;assert.equal(saver.flush(),true);assert.deepEqual(JSON.parse(saved.get('gravity.state')),{tf:900});saver.close();
  }finally{
    if(descriptor)Object.defineProperty(globalThis,'localStorage',descriptor);else delete globalThis.localStorage;
  }
});

test('closing autosave flushes pending settings once and stops later writes',()=>{
  const clock=fakeClock(),writes=[];
  const saver=new LayoutAutosave({read:()=>({rowTicks:30}),write:value=>{writes.push(value);return true;},schedule:clock.schedule,cancel:clock.cancel});
  saver.save();saver.close();assert.deepEqual(writes,[{rowTicks:30}]);assert.equal(clock.pending,0);
  saver.save();clock.run();assert.equal(writes.length,1);assert.equal(clock.pending,0);
});

test('an autosaved chart keeps its setup through reload and another symbol switch, independent of a second workspace',()=>{
  const defaults={root:'NQ',tf:300,type:'candles',studyInputs:{},indicators:[]};
  const first=createChartSettings(defaults,configuredChart()),second=createChartSettings(defaults,{root:'GC'});
  switchChartSymbol(first,'EQ:M&M');
  let state={workspaces:[{charts:[first]},{charts:[second]}],ws:0};let stored='';
  const saver=new LayoutAutosave({read:()=>state,write:value=>{stored=JSON.stringify(value);return true;}});
  saver.save();saver.flush();saver.close();state=JSON.parse(stored);
  switchChartSymbol(state.workspaces[0].charts[0],'FUT:RELIANCE');
  assert.equal(state.workspaces[0].charts[0].tf,900);
  assert.equal(state.workspaces[0].charts[0].studyInputs.footprint.rowTicks,19);
  assert.equal(state.workspaces[0].charts[0].indicators[0].inputs.rowTicks,17);
  assert.equal(state.workspaces[1].charts[0].tf,300);
  assert.equal(state.workspaces[1].charts[0].type,'candles');
  assert.deepEqual(state.workspaces[1].charts[0].indicators,[]);
});

test('reload keeps the saved active chart in duplicate-symbol workspaces while a different deep link still opens',()=>{
  assert.equal(typeof ChartSettings.shouldApplyDeepLink,'function');
  const state={ws:1,workspaces:[
    {id:1,active:0,charts:[{root:'FUT:RELIANCE',tf:300}]},
    {id:2,active:1,charts:[{root:'NQ',tf:60},{root:'FUT:RELIANCE',tf:900,type:'footprint'}]},
  ]};
  const before=structuredClone(state);
  assert.equal(ChartSettings.shouldApplyDeepLink(state,'FUT:RELIANCE'),false);
  assert.equal(ChartSettings.shouldApplyDeepLink(state,null),false);
  assert.equal(ChartSettings.shouldApplyDeepLink(state,''),false);
  assert.equal(ChartSettings.shouldApplyDeepLink(state,'EQ:M&M'),true);
  assert.equal(ChartSettings.shouldApplyDeepLink(state,'NQ'),true,'the first pane does not override the saved active pane');
  assert.deepEqual(state,before,'deciding whether to apply a link must not select another workspace');
});

test('active-chart URLs preserve route, other parameters and hash while encoding the current scrip',()=>{
  assert.equal(typeof ChartSettings.chartSettingsUrl,'function');
  const href='http://127.0.0.1:8791/charts/?symbol=EQ%3ASBIN&view=two&label=a%20b#workspace-2';
  const output=ChartSettings.chartSettingsUrl(href,'EQ:M&M');
  assert.ok(output.startsWith('/charts/?'));assert.ok(!output.startsWith('http'));
  assert.match(output,/M%26M/);
  const parsed=new URL(output,'http://127.0.0.1:8791');
  assert.equal(parsed.searchParams.get('symbol'),'EQ:M&M');
  assert.equal(parsed.searchParams.get('view'),'two');assert.equal(parsed.searchParams.get('label'),'a b');
  assert.equal(parsed.hash,'#workspace-2');
  assert.equal(parsed.searchParams.getAll('symbol').length,1);
  const next=ChartSettings.chartSettingsUrl(parsed.href,'FUT:BAJAJ-AUTO');
  assert.equal(new URL(next,parsed).searchParams.get('symbol'),'FUT:BAJAJ-AUTO');
});

test('browser timers are invoked without binding them to the autosave instance',()=>{
  const originalSet=globalThis.setTimeout,originalClear=globalThis.clearTimeout;
  globalThis.setTimeout=function(){assert.equal(this,undefined);return 99;};
  globalThis.clearTimeout=function(){assert.equal(this,undefined);};
  try{const saver=new LayoutAutosave({read:()=>({tf:300}),write:()=>true});saver.save();saver.flush();saver.close();}
  finally{globalThis.setTimeout=originalSet;globalThis.clearTimeout=originalClear;}
});
