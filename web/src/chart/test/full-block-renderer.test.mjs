import test from 'node:test';
import assert from 'node:assert/strict';
const saved={fetch:globalThis.fetch,WebSocket:globalThis.WebSocket,location:globalThis.location,setTimeout:globalThis.setTimeout};
globalThis.location={protocol:'http:',host:'chart.test'};globalThis.WebSocket=class{};globalThis.fetch=()=>new Promise(()=>{});globalThis.localStorage={getItem:()=>null};
globalThis.setTimeout=(fn,ms,...args)=>saved.setTimeout(fn,ms,...args).unref();
const {drawFootprint,drawFootprintCompact}=await import('../orderflow.js');
const {IndicatorSet}=await import('../indicators.js');
const {applyTheme}=await import('../theme.js');Object.assign(globalThis,saved);
function draw({dpr=1,offset=0,end=0,style='Full blocks',compact=false}={}){
 const rects=[],texts=[],fallback=[];let fillStyle;
 const ctx=new Proxy({set fillStyle(v){fillStyle=v;},get fillStyle(){return fillStyle;},fillRect:(...r)=>rects.push({r,color:fillStyle}),fillText:(...t)=>texts.push(t),measureText:t=>({width:t.length*6})},{get:(o,k)=>k in o?o[k]:()=>{}});
 const bars=[{o:100,h:103,l:99,c:102,bv:45,sv:15,v:60,fp:[[100,5,40],[101,10,5],[102,0,0]]},{o:100,h:103,l:99,c:101,flowCoverage:'unavailable',fp:[[100,999,999]]}];
 const ch={dpr,spacing:120,tick:1,bars,s:{studyInputs:{footprint:{style,mode:'Bid x Ask',rowTicks:1,showPoc:false,showVA:false,showFooter:false}}},xAt:i=>80+i*120,py:v=>310-v*2.53+offset,drawPrice:(...a)=>fallback.push(a),barWidth:()=>80,snap:v=>v,inv:()=>100,y:(_,v)=>310-v*2.53+offset};
 const pane={top:0,h:400,lo:95,hi:110};
 if(compact)drawFootprintCompact(ch,ctx,pane,0,end);else drawFootprint(ch,ctx,pane,0,end,{g:1,rowPx:12});
 return {rects,texts,fallback,bars};
}
test('full renderer fills the entire fixed row and keeps Bid × Ask order',()=>{
 applyTheme('light');const {rects,texts}=draw();const blocks=rects.filter(x=>x.color.startsWith('rgba('));
 assert.equal(blocks.length,2);assert.equal(blocks[0].r[2],blocks[1].r[2]);assert.ok(blocks[0].r[2]>90);
 assert.deepEqual(texts.slice(0,3).map(t=>t[0]),['5',' × ','40']);assert.deepEqual(texts.slice(6,9).map(t=>t[0]),['0',' × ','0']);
});
test('DPR, pan and visible-neighbour changes preserve block colors and source flow',()=>{
 applyTheme('light');const initial=draw();const colors=r=>r.rects.filter(x=>x.color.startsWith('rgba(')).map(x=>x.color);
 for(const dpr of [1,1.25,2,3])for(const offset of [0,7.35]){const r=draw({dpr,offset,end:1});assert.deepEqual(colors(r),colors(initial));assert.equal(r.fallback.length,1);assert.deepEqual(r.bars[0].fp,initial.bars[0].fp);for(const {r:rect} of r.rects.filter(x=>x.color.startsWith('rgba(')))assert.ok(Math.abs(rect[1]*dpr-Math.round(rect[1]*dpr))<1e-9);}
});
test('compact blocks retain the same bar intensity and skip empty rows',()=>{
 applyTheme('light');const normal=draw().rects.filter(x=>x.color.startsWith('rgba(')).map(x=>x.color);const compact=draw({compact:true,end:1});assert.deepEqual(compact.rects.filter(x=>x.color.startsWith('rgba(')).map(x=>x.color),normal);assert.equal(compact.fallback.length,1);
});

test('real statistics renderer honors Reference palette, saved scope and custom volume override',()=>{
 applyTheme('light');const cells=[],texts=[];let fillStyle;
 const ctx=new Proxy({set fillStyle(v){fillStyle=v;},get fillStyle(){return fillStyle;},fillRect:(...r)=>cells.push({r,color:fillStyle}),fillText:(...t)=>texts.push({t,color:fillStyle}),measureText:t=>({width:t.length*6})},{get:(o,k)=>k in o?o[k]:()=>{}});
 const ch={spacing:100,plotW:400,decimals:2,s:{root:'NIFTY'},bars:[0,1,2].map(i=>({t:Date.parse('2026-10-27T09:15:00+05:30')+i*300000})),xAt:i=>50+i*100};
 const ind={inputs:{},result:{rows:[{id:'volume',title:'Volume',polarity:'magnitude',values:[100,20,40]},{id:'cvd',title:'CVD',polarity:'diverging',values:[20,40,50]}],display:{grading:'Whole chart',theme:'Reference'}}};
 IndicatorSet.prototype.drawStatsTable.call({ch},ctx,{top:0,h:100},ind,1,2);
 assert.equal(cells[0].color,'rgba(255,255,255,1)');
 assert.equal(cells[1].color,'rgba(198,203,255,1)');
 assert.ok(cells.some(x=>x.color==='rgba(23,163,18,1)'),'CVD is green rather than copper');
 assert.ok(texts.some(x=>x.color==='#ffffff'),'saturated statistic cells use legible text');
});
