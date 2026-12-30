import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { alertsFor, depthSeries, largeMarks, radius } from '../model.js';
import { drawDepth, drawMarks } from '../draw.js';
import { mountMboTools } from '../index.js';
import { fakeMboSource } from '../../../data/mbo-tools.js';

const order = { k:'large', id:'o', side:1, t:5, t2:30, from:400, pt:402, size:144, active:false,
  state:'pulled', moves:1, path:[[5,400],[15,402]], traded:20, pulled:124 };

test('rest intervals end at move and final cancellation, size scales by square root',()=>{
  assert.deepEqual(largeMarks(order),[
    {type:'appeared',t:5,pt:400,end:15},
    {type:'moved',t:15,pt:402,end:30},
    {type:'pulled',t:30,pt:402},
  ]);
  assert.equal(radius(144),6);
  assert.equal(radius(576),12);
  assert.equal(largeMarks({...order,state:'traded'}).at(-1).type,'traded');
  assert.equal(largeMarks({...order,state:'resting'},55).at(-1).end,55);
  assert.equal(largeMarks({...order,moves:23})[0].end,undefined);
  assert.deepEqual(largeMarks(order,null,true),[
    {type:'appeared',t:5,pt:402,end:30},{type:'pulled',t:30,pt:402},
  ]);
});

test('alerts are immutable and deduplicate across revisions and re-entry',()=>{
  const active={...order,state:'resting',active:true};
  const seen=new Set();
  const first=alertsFor([active,active,order,active,{...order,state:'unknown'}],seen);
  assert.equal(seen.size,0);
  assert.deepEqual(first.alerts.map(a=>a.state),['resting','pulled']);
  const run={k:'stoprun',id:'s'};
  const next=alertsFor([order,run,run],first.seen);
  assert.deepEqual(next.alerts.map(a=>a.state),['estimate']);
  assert.equal(first.seen.size,2);
});

function context() {
  const rects=[], labels=[], lines=[];
  return new Proxy({rects,labels,lines,fillRect:(...args)=>rects.push(args),
    fillText:s=>labels.push(s),lineTo:(...args)=>lines.push(args)},
  {get:(obj,k)=>obj[k]??(()=>{})});
}
const view={x:t=>t/100,y:pt=>500-pt,from:0,to:6000,width:60,height:140,top:0,axis:80,price:String};

test('one-second columns stay separate, gaps blank, newer live wins over late history',()=>{
  const s=depthSeries(),ctx=context();
  s.live({t:4999,b:[[402,150,3]],a:[]});
  s.live({t:4001,ready:false});
  s.history([{t:0,b:[[400,10]],a:[]},{t:1000,gap:true},{t:4000,b:[[410,10]]}]);
  drawDepth(ctx,view,s.columns);
  assert.deepEqual(ctx.rects,[[40,97.5,10,1],[0,99.5,10,1]]);
  s.live({t:5000,ready:false});
  assert.ok(s.columns.get(5000).gap);
});

test('strong tag and tooltip use current size, count and age',()=>{
  const ctx=context();
  const strong={id:'a',pt:401,side:-1,t:500,size:600,left:450,orders:24,oldest:65500};
  const hits=drawMarks(ctx,view,{events:new Map(),levels:[strong],now:5000});
  assert.deepEqual(ctx.rects,[[60,90,80,18]]);
  assert.match(hits.at(-1).text,/24 orders · oldest 65.5 s · size 450 · peak 600/);
});

test('history cannot extend stale resting orders or add strong tags, live lists replace, unavailable clears',async()=>{
  const exact={mode:'exact'};
  const capabilities={symbol:'NQ',mode:'exact',tools:{strong:exact,large:exact}};
  const level={k:'strong',id:'a',pt:401,side:-1,t:10,active:true,orders:21,oldest:65000};
  let levels=[level];
  const source=fakeMboSource({NQ:{capabilities,
    events:{events:[{...order,state:'resting',active:true}]},
    large:{ready:true,t:100,orders:[]},strong:()=>({ready:true,t:100,levels})}});
  const chart={s:{root:'NQ'},sym:{meta:{},lastTs:500},bars:[{t:0}],tfms:1000,tick:1,
    decimals:0,plotW:600,W:660,xAtTime:t=>t,y:(_,pt)=>500-pt,invalidate(){}};
  const layer=mountMboTools(chart,null,{source,initial:{strong:true,large:true,stopruns:true}});
  function paint(){
    const ctx=context();
    layer.depth(ctx,{top:0,h:140},0,0);
    layer.marks(ctx);
    return ctx;
  }
  assert.deepEqual(paint().lines,[]);
  await wait(0);
  assert.deepEqual(paint().lines,[[15,100],[30,98],[21,98],[15,104],[9,98],[500,99]]);
  levels=[];
  source.emit('NQ',{events:[{...level,active:false}]});
  await wait(0);
  assert.deepEqual(paint().lines,[[15,100],[30,98],[21,98],[15,104],[9,98]]);
  source.emit('NQ',{full:true,mode:'unavailable',tools:{}});
  assert.deepEqual(paint().lines,[]);
  layer.close();
});

test('NSE labels only levels and stop runs always show estimate in both themes',async()=>{
  const { applyTheme, T }=await import('../../theme.js');
  const run={id:'run',k:'stoprun',side:1,t:10,t2:20,pt:401,pt2:405,size:90,orders:6,conf:.35};
  try {
    for(const theme of ['dark','light']){
      applyTheme(theme);
      const ctx=context();
      const hits=drawMarks(ctx,view,{events:new Map([['o',order],['run',run]]),resting:new Set(),
        levels:[],estimate:true,now:40});
      assert.deepEqual(ctx.labels,['Level · estimate','Stop run · estimate']);
      assert.equal(ctx.fillStyle,T.warn);
      assert.ok(hits.every(h=>h.text.includes('estimate') && !h.text.includes('moved')));
    }
  } finally { applyTheme('dark'); }
});

test('disabled by default, index never requests data, disabled controls show server reason',async t=>{
  const node=()=>({children:[],append(...nodes){this.children.push(...nodes);},replaceChildren(){this.children=[];}});
  const old=globalThis.document;
  globalThis.document={createElement:node};
  t.after(()=>{if(old) globalThis.document=old; else delete globalThis.document;});
  const chart={s:{root:'NQ'},sym:{meta:{}},bars:[],invalidate(){}};
  const source={capabilities:assert.fail,watch:assert.fail,get:assert.fail};
  const layer=mountMboTools(chart,null,{source});
  layer.depth(context(),{},0,0);
  layer.close();
  const container=node();
  chart.sym.meta.kind='INDEX';
  const index=mountMboTools(chart,container,{source,initial:{large:true}});
  assert.ok(container.children.every(row=>row.children[2].disabled));
  assert.equal(container.children[0].children[4].textContent,'Index has price only');
  index.close();
  chart.sym.meta.kind='FUT';
  source.capabilities=async()=>({mode:'estimate',tools:{large:{mode:'estimate'},
    stopruns:{mode:'unavailable',reason:'Stop detection off'}}});
  const nse=mountMboTools(chart,container,{source});
  await wait(0);
  assert.equal(container.children[0].children[0].textContent,'Large levels · estimate');
  assert.equal(container.children[0].children[2].disabled,false);
  assert.equal(container.children[2].children[4].textContent,'Stop detection off');
  nse.close();
});

test('current and historical depth use the same server filter, unavailable full clears columns',async()=>{
  const chart={s:{root:'GC'},sym:{meta:{}},bars:[{t:0}],tfms:1000,tick:1,decimals:1,
    W:140,plotW:60,xAtTime:t=>t/100,y:(_,pt)=>500-pt,invalidate(){}};
  let params,options,emit;
  const source={
    async capabilities(){return {mode:'exact',tools:{depth:{mode:'exact'}}};},
    async get(path,args){assert.equal(path,'depth/history');params=args;return {recording:true,cols:[]};},
    watch(symbol,args,fn){options=args;emit=fn;return ()=>{};},
  };
  const layer=mountMboTools(chart,null,{source,initial:{depth:true,min:20,max:40}});
  const paint=()=>{
    const ctx=context();
    layer.depth(ctx,{top:0,h:140},0,0);
    return ctx.rects;
  };
  paint();
  await wait(0);
  assert.deepEqual(params,{symbol:'GC',from:0,to:999,res:1000,min:20,max:40});
  assert.deepEqual(options,{depth:{min:20,max:40,ticks:100}});
  emit({view:'depth',data:{t:800,ready:true,b:[[402,90,3]],a:[]}});
  assert.deepEqual(paint(),[[0,97.5,10,1]]);
  emit({full:true,mode:'unavailable',tools:{}});
  assert.deepEqual(paint(),[]);
  layer.close();
});

test('a live trade supersedes delayed history and a delayed resting list',async()=>{
  const chart={s:{root:'NQ'},sym:{meta:{},lastTs:500},bars:[{t:0}],tfms:1000,tick:1,
    decimals:0,plotW:600,W:660,xAtTime:t=>t,y:(_,pt)=>500-pt,invalidate(){}};
  const stale={...order,state:'resting',active:true};
  const pending={};
  let emit;
  const source={
    async capabilities(){return {mode:'exact',tools:{large:{mode:'exact'}}};},
    get(path){return new Promise(resolve=>{pending[path]=resolve;});},
    watch(symbol,args,fn){emit=fn;return ()=>{};},
  };
  const layer=mountMboTools(chart,null,{source,initial:{large:true}});
  const ctx=context();
  layer.depth(ctx,{top:0,h:140},0,0);
  await wait(0);
  emit({events:[{...order,state:'traded',t2:60,traded:144,pulled:0}]});
  pending.events({events:[stale]});
  pending.large({ready:true,t:50,orders:[stale]});
  await wait(0);
  layer.marks(ctx);
  assert.deepEqual(ctx.rects,[[54,92,12,12]]);
  assert.ok(ctx.lines.some(([x,y])=>x===60 && y===98));
  assert.ok(!ctx.lines.some(([x])=>x===500));
  layer.close();
});
