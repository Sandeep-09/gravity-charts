import test from 'node:test';
import assert from 'node:assert/strict';
const saved={fetch:globalThis.fetch,WebSocket:globalThis.WebSocket,location:globalThis.location,setTimeout:globalThis.setTimeout};
globalThis.location={protocol:'http:',host:'chart.test'};globalThis.WebSocket=class{};globalThis.fetch=()=>new Promise(()=>{});globalThis.localStorage={getItem:()=>null};
globalThis.setTimeout=(fn,ms,...args)=>saved.setTimeout(fn,ms,...args).unref();
const {drawFootprint}=await import('../orderflow.js');
const {applyTheme}=await import('../theme.js');Object.assign(globalThis,saved);
const {INDICATORS}=await import('../../indicators/index.js');
const {rowImbalance,IMB_RATIO,IMB_MIN}=await import('../footprint-imbalance.js');
const {STUDY}=await import('../studies.js');

const bar=(fp,extra={})=>({t:0,o:100,h:103,l:99,c:102,v:1,bv:1,sv:0,fp,...extra});
/** Marks the real footprint renderer draws: buy imbalances at the right edge, sell at the left. */
function drawn(b,{ratio=3,min=2,g=1,style='Profile'}={}) {
  applyTheme('light');
  const rects=[],bold=[];let fillStyle,font='';
  const ctx=new Proxy({set fillStyle(v){fillStyle=v;},get fillStyle(){return fillStyle;},set font(v){font=v;},get font(){return font;},
    fillRect:(...r)=>rects.push(r),fillText:(t,x)=>{if(/^700/.test(font)&&t!==' × ')bold.push([t,x]);},measureText:t=>({width:t.length*6})},{get:(o,k)=>k in o?o[k]:()=>{}});
  const y=v=>1000-(v-100)*20;
  const ch={dpr:1,spacing:120,tick:1,bars:[b],s:{studyInputs:{footprint:{style,mode:'Bid x Ask',rowTicks:g,imbRatio:ratio,imbMin:min,showPoc:false,showVA:false,showFooter:false}}},
    xAt:()=>80,py:y,y:(_,v)=>y(v),inv:()=>100,drawPrice(){},barWidth:()=>80,snap:v=>v};
  drawFootprint(ch,ctx,{top:0,h:2000,lo:90,hi:110},0,0,{g,rowPx:20*g});
  if(style==='Full blocks')return bold.length;
  const marks=rects.filter(r=>r[2]===2);
  return [marks.filter(r=>r[0]>80).length,-marks.filter(r=>r[0]<80).length];
}
const counted=(b,inputs={},extra={})=>{const r=INDICATORS.imbalancecount.compute({bars:[b],inputs,tick:1,...extra});return r.plots.map(p=>p.values[0]);};

test('one rule: diagonal direction, ratio, minimum volume and an empty opposing side counted as 1',()=>{
  const rows=new Map([[10,[4,0]],[11,[0,12]],[12,[9,3]]]);
  assert.deepEqual(rowImbalance(rows,11,1,3,2),{buy:true,sell:false});   // 12 bought at 11 against 4 sold at 10
  assert.deepEqual(rowImbalance(rows,11,1,3.5,2),{buy:false,sell:false});
  assert.deepEqual(rowImbalance(rows,11,1,3,13),{buy:false,sell:false});
  assert.deepEqual(rowImbalance(rows,12,1,3,2),{buy:true,sell:true});    // no row above, nothing sold below
  assert.deepEqual(rowImbalance(rows,10,1,3,2),{buy:false,sell:false});  // 4 sold at 10 against 12 bought at 11
  assert.deepEqual(rowImbalance(new Map([[1,[0,2]]]),1,1,3,2),{buy:false,sell:false}); // 2 is under 3 x 1
  assert.deepEqual(rowImbalance(rows,99,1,3,2),{buy:false,sell:false});
});
test('unusable settings fall back to the footprint defaults',()=>{
  const inputs=Object.fromEntries(STUDY.footprint.inputs.map(i=>[i.name,i.default]));
  assert.equal(inputs.imbRatio,IMB_RATIO);assert.equal(inputs.imbMin,IMB_MIN);
  assert.deepEqual(rowImbalance(new Map([[1,[0,3]]]),1,1,NaN,0),{buy:true,sell:false});
});
test('Imbalance Count equals the marks the footprint draws',()=>{
  const cases=[
    [[100,5,40],[101,10,5],[102,0,0]],
    [[100,0,9]],[[100,9,0]],                 // single one-sided row
    [[100,0,5],[101,0,7],[103,0,8]],         // buys only, with a missing price
    [[100,8,0],[102,6,0],[103,7,0]],
    [[100,1e9,2],[101,3,4e9],[102,5,0]],
    [[100,2,2],[101,2,2]],[[100,0,0]],
  ];
  for(const fp of cases)for(const [ratio,min] of [[3,2],[1.5,6],[10,1]]){
    const expected=drawn(bar(fp),{ratio,min});
    assert.deepEqual(counted(bar(fp),{ratio,minimum:min}).map(v=>v+0),expected.map(v=>v+0),JSON.stringify({fp,ratio,min}));
    assert.equal(drawn(bar(fp),{ratio,min,style:'Full blocks'}),expected[0]-expected[1]);
  }
});
test('grouped rows compare whole rows and match the footprint',()=>{
  const fp=[[100,3,1],[101,2,2],[102,1,8],[103,0,9],[104,6,0],[106,9,1]];
  for(const g of [1,2,5])assert.deepEqual(counted(bar(fp),{rowTicks:g}),drawn(bar(fp),{g}).map(v=>v+0),`group ${g}`);
  assert.notDeepEqual(counted(bar(fp),{rowTicks:1}),counted(bar(fp),{rowTicks:5}));
});
test('automatic row size follows the chart, then the symbol default, then one tick',()=>{
  const fp=[[100,3,1],[101,2,2],[102,1,8],[103,0,9],[104,6,0],[106,9,1],[130,0,50]];
  const at=rowTicks=>counted(bar(fp),{rowTicks});
  assert.deepEqual(counted(bar(fp),{},{symbol:'NQZ6'}),at(1));
  assert.deepEqual(counted(bar(fp),{},{symbol:'NIFTYV6'}),at(25));
  assert.deepEqual(counted(bar(fp),{},{symbol:'NQZ6',footprintRowTicks:2}),at(2));
  assert.deepEqual(counted(bar(fp),{rowTicks:5},{footprintRowTicks:2}),at(5));
});
test('a changed footprint or setting is counted again',()=>{
  const b=bar([[100,0,9],[101,4,0]]);
  assert.deepEqual(counted(b),[1,-1]);assert.deepEqual(counted(b,{minimum:5}),[1,0]);assert.deepEqual(counted(b),[1,-1]);
  b.fp=[...b.fp,[105,0,9]];assert.deepEqual(counted(b),[2,-1]); // the live bar gets a new rows array
});
test('bars without recorded flow stay empty',()=>{
  for(const b of [bar([]),bar(undefined),bar(null),bar([[100,0,9]],{flowCoverage:'unavailable'})])assert.ok(counted(b).every(Number.isNaN));
  assert.equal(INDICATORS.imbalancecount.compute({bars:[],tick:1}).plots[0].values.length,0);
});
test('readable footprint honours the value area setting',()=>{
  const b=bar([[100,0,10],[101,0,30],[102,0,20],[103,0,10]]);
  const ctx=new Proxy({measureText:t=>({width:t.length*6})},{get:(o,k)=>k in o?o[k]:()=>{}});
  const ch={dpr:1,spacing:120,tick:1,bars:[b],s:{studyInputs:{footprint:{rowTicks:1,va:100}}},xAt:()=>80,py:v=>1000-(v-100)*20,drawPrice(){}};
  drawFootprint(ch,ctx,{top:0,h:2000,lo:90,hi:110},0,0,{g:1,rowPx:20});
  assert.equal(b._fpg.va.val,100);assert.equal(b._fpg.va.vah,103);
});
