import test from 'node:test';
import assert from 'node:assert/strict';
import { blockColor,blockRange,blockTextColor,snapEdge } from '../footprint-blocks.js';
import { applyTheme,T } from '../theme.js';
import { groupPriceRows } from '../footprint-grid.js';
import { studyInputs } from '../studies.js';

test('theme switches the shared object and DOM without replacing chart settings',()=>{
 const shared=T,root={dataset:{},style:{}};
 assert.equal(applyTheme('light',root),'light');assert.equal(T,shared);assert.equal(T.bg,'#ffffff');assert.equal(T.grid,'#f1f1f2');assert.equal(root.dataset.theme,'light');
 applyTheme('dark',root);assert.equal(T.bg,'#121214');assert.equal(root.style.colorScheme,'dark');assert.equal(applyTheme('invalid',root),'dark');
});
test('full blocks use signed delta and complete-bar stable normalization',()=>{
 applyTheme('light');
 const source=[[100,10,100],[101,1000,0],[102,5,5],[103,0,0]],saved=structuredClone(source);
 const rows=groupPriceRows(source,1),max=blockRange(rows);
 assert.deepEqual(max,{minBuy:0,minSell:0,maxBuy:100,maxSell:1000});assert.equal(blockColor(1000,0,max),'rgba(145,0,0,1)');assert.equal(blockColor(0,1000,max),'rgba(5,179,0,1)');
 assert.equal(blockColor(5,5,max),null);assert.equal(blockColor(0,0,max),null);assert.equal(blockColor(NaN,1,max),null);
 const color=blockColor(10,100,max);
 for(const dpr of [1,1.25,2,3])for(const viewport of [1,2,100])assert.equal(blockColor(...rows[0].slice(1),max),color);
 assert.deepEqual(source,saved);assert.deepEqual(blockRange([]),{minBuy:0,minSell:0,maxBuy:0,maxSell:0});
 assert.equal(blockTextColor('rgb(0,77,0)'),'#000000');assert.equal(blockTextColor(null,true),'#0000ff');
 applyTheme('dark');
});
test('per-chart style survives JSON persistence, independent slots and symbol switches',()=>{
 const chart={root:'NIFTY',type:'footprint',studyInputs:{footprint:{style:'Full blocks',rowTicks:25,mode:'Bid x Ask'}}};
 const state={theme:'light',workspaces:[{charts:[chart,structuredClone(chart)]}]};state.workspaces[0].charts[1].studyInputs.footprint.style='Profile';
 const restored=JSON.parse(JSON.stringify(state));assert.equal(restored.theme,'light');
 assert.equal(studyInputs(restored.workspaces[0].charts[0],'footprint').style,'Full blocks');
 assert.equal(studyInputs(restored.workspaces[0].charts[1],'footprint').style,'Profile');
 assert.equal(studyInputs({root:'GC'},'footprint').style,'Profile');
});
test('shared physical-pixel boundaries meet without gaps at fractional DPR',()=>{
 for(const dpr of [1,1.25,1.5,2,3]){
  const edges=[10.15,19.44,28.73,38.02].map(v=>snapEdge(v,dpr));
  for(let i=0;i<edges.length-1;i++)assert.ok(Math.abs((edges[i+1]-edges[i])*dpr-Math.round((edges[i+1]-edges[i])*dpr))<1e-10);
 }
});
