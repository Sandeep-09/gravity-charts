import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultInputs, INDICATORS } from '../index.js';
import { sunEntries } from '../sun.js';

const open=Date.UTC(2026,10,23,3,45), min=60000;
function bar(i,o,h,l,c) { return {t:open+i*5*min,o,h,l,c}; }
function breakout() {
  const bars=Array.from({length:61},(_,i)=>{
    const o=100+i*.1;
    return bar(i,o,o+.15,o-.05,o+.1);
  });
  return [...bars,bar(61,106.1,106.2,99,99.1),bar(62,99.1,99.3,98.6,98.7)];
}
function cluster() {
  const bars=Array.from({length:61},(_,i)=>{
    const c=100+i*.001-(i===60?.05:0);
    return bar(i,c-.001,c+.01,c-.01,c);
  });
  return [...bars,bar(61,100.061,101.061,100.051,101.041),bar(62,101.04,101.1,101,101.05)];
}
const study=(bars,opts={},chartTf=300)=>INDICATORS.sun.compute({
  bars,inputs:{...defaultInputs('sun'),...opts},chartTf
});

test('SUN waits for a subsequent trigger and draws only the entry candle',()=>{
  const bars=breakout();
  assert.equal(study(bars.slice(0,-1)).shapes.length,0);
  const [dot,label]=study(bars).shapes;
  assert.equal(dot.i,62);
  assert.equal(dot.price,98.95);
  assert.equal(label.i,dot.i);
  assert.equal(label.position,'above');
  assert.equal(label.text,'↓ B 98.95');
  assert.match(dot.tooltip,/minute unavailable/);
  assert.equal(study(bars,{breakouts:false}).shapes.length,0);
  assert.equal(study(bars,{showPrice:false}).shapes[1].kind,'triangle-down');
  assert.match(study(bars,{},900).status,/1m or 5m/);
});

test('SUN fills at the opening price on a gap and mirrors buys',()=>{
  const bars=breakout();
  bars[62].o=98.8;
  assert.equal(sunEntries(bars,300)[0].price,98.8);
  const up=bars.map(({t,o,h,l,c})=>({t,o:200-o,h:200-l,l:200-h,c:200-c}));
  const [dot,label]=study(up).shapes;
  assert.equal(dot.price,101.2);
  assert.equal(label.text,'↑ B 101.20');
  assert.equal(label.position,'below');
});

test('SUN cancels invalidated, ambiguous, expired and overnight breakouts',()=>{
  const head=breakout().slice(0,-1);
  const next=i=>bar(i,99.1,99.3,98.6,98.7);
  const idle=i=>bar(i,99.1,99.3,99,99.1);
  for (const tail of [
    [bar(62,99.1,107,99,100),next(63)],
    [bar(62,99.1,107,98.6,100)],
    [idle(62),idle(63),idle(64),next(65)],
    [next(288)]
  ]) assert.deepEqual(sunEntries([...head,...tail],300),[]);
});

test('SUN resolves 5m ordering using the same fill as the 1m chart',()=>{
  const bars=breakout();
  bars[62].h=107;
  const mins=bars.slice(0,-1).flatMap(x=>Array.from({length:5},(_,i)=>({...x,t:x.t+i*min})));
  const start=bars[62].t;
  mins.push(bar(62,99.1,99.3,99,99.1),{...bars[62],t:start+min,h:99.2},{...bars[62],t:start+2*min});
  const [a]=sunEntries(bars,300,.05,mins);
  const [b]=sunEntries(mins,60);
  assert.equal(a.time,start+min);
  assert.equal(a.exactMinute,true);
  assert.equal(a.price,98.95);
  assert.deepEqual({...a,i:311},b);
  assert.equal(sunEntries(mins.slice(0,311),60).length,0);
  mins[310].h=107;
  assert.equal(sunEntries(bars,300,.05,mins).length,0);
});

test('SUN cluster requires aligned next open and can be toggled separately',()=>{
  const bars=cluster();
  const [dot,label]=study(bars,{breakouts:false}).shapes;
  assert.equal(dot.i,62);
  assert.equal(dot.price,bars[62].o);
  assert.equal(label.text,'↑ C 101.04');
  assert.match(dot.tooltip,/14:25 IST · setup 14:20/);
  assert.equal(study(bars,{clusters:false}).shapes.length,0);
  bars[62]=bar(62,99,99.1,98.95,99);
  assert.equal(study(bars).shapes.length,0);
});

test('SUN and SUN MAIN use the selected stock tick, with independent clouds',()=>{
  const bars=breakout();
  for (const tick of [.01,.05,.10,.25,.5,1,5]) {
    bars[62].l=90;
    for(const id of ['sun','sunmain']) {
      const result=INDICATORS[id].compute({bars,chartTf:300,symbol:'EQ:EXAMPLE',tick});
      assert.equal(result.shapes[0].price,99-tick);
      assert.equal(result.plots.length,id==='sun'?0:2);
      assert.equal(result.fills.length,id==='sun'?0:1);
    }
  }
});

test('SUN trades across midnight ET and observes the 17:00 ET close in both seasons',()=>{
  for(const start of [Date.UTC(2026,0,5,1),Date.UTC(2026,6,6,0)]) {
    const at=t=>breakout().map(x=>({...x,t:x.t-open+t}));
    for(const id of ['sun','sunmain']) {
      const run=bars=>INDICATORS[id].compute({bars,chartTf:300,tick:.25,symbol:'NQZ6'});
      const dot=run(at(start)).shapes[0];
      assert.equal(dot.price,98.75);
      assert.match(dot.tooltip,/01:10 ET/);
      assert.equal(run(at(start+16*60*min+5*min)).shapes.length,0);
    }
  }
});

test('SUN GUIDE uses its own two timeframes and the selected stock price precision',()=>{
  const bars=cluster();
  const guide=INDICATORS.sunguide;
  const result=guide.compute({bars,chartTf:300,tick:.01,symbol:'EQ:EXAMPLE'});
  assert.equal(result.plots.length,4);
  assert.ok(result.plots.every(p=>p.values.length===bars.length));
  assert.equal(result.fills.length,1);
  assert.equal(result.shapes[0].price,bars[62].o);
  assert.match(result.shapes[0].tooltip,/SUN GUIDE · Cluster · Buy 101.04 .*SL .*3R/);
  const hidden=guide.compute({bars,chartTf:300,inputs:{showCloud:false,clusters:false}});
  assert.equal(hidden.plots.length+hidden.shapes.length,0);
});

test('Higher timeframe cloud does not backfill earlier minutes with later closes',()=>{
  const bars=cluster().flatMap(x=>Array.from({length:5},(_,j)=>({...x,t:x.t+j*min})));
  const run=()=>INDICATORS.sunguide.compute({bars,chartTf:60}).plots[2].values;
  const before=run();
  bars.at(-1).c+=10;
  const after=run();
  assert.deepEqual(before.slice(0,-1),after.slice(0,-1));
  assert.notEqual(before.at(-1),after.at(-1));
});

test('A narrow range during warm-up never reads bars before the series',()=>{
  const bars=Array.from({length:63},(_,i)=>{
    const o=10000+i*2;
    return bar(i,o,o+3,o-1,o+2);
  });
  for(const id of ['sun','sunguide']) {
    const result=INDICATORS[id].compute({bars,chartTf:300,tick:1,symbol:'EQ:EXAMPLE'});
    assert.equal(result.shapes.length,0);
  }
});

test('Guide cluster stop and 3R reflect the tick of the chart',()=>{
  const bars=cluster();
  const a=sunEntries(bars,300,.01,[],'guide','EQ:ABC')[0];
  const b=sunEntries(bars,300,.1,[],'guide','EQ:XYZ')[0];
  assert.equal(a.price,b.price);
  assert.ok(Math.abs(a.stop-b.stop-.09)<1e-8);
  assert.ok(Math.abs(b.target-a.target-.27)<1e-8);
});

test('A hidden chart still requests minutes and never flashes provisional entries during loading',()=>{
  const bars=breakout(),def=INDICATORS.sunmain;
  const snapshot={status:'loading'};
  const sources={get(key,url){
    assert.equal(key,'htf:EQ:TEST:60');
    assert.equal(new URLSearchParams(url.split('?')[1]).get('symbol'),'EQ:TEST');
    return snapshot;
  }};
  const run=()=>def.compute({bars,chartTf:300,tick:.05,symbol:'EQ:TEST',
    entryMinutes:def.entryMinutes(sources,bars,300,'EQ:TEST',80,62)});
  assert.equal(run().shapes.length,0);
  assert.match(run().status,/Checking 1m/);
  snapshot.status='unavailable';
  assert.match(run().shapes[0].tooltip,/minute unavailable/);
  snapshot.status='ready';
  snapshot.value={bars:[{...bars[62],o:98.8}]};
  assert.equal(run().shapes[0].price,98.8);
});
