import test from 'node:test';
import assert from 'node:assert/strict';
import { drawMarketProfiles } from '../market-profile-renderer.js';
import * as renderer from '../market-profile-renderer.js';
import { registerSymbolMeta } from '../../util.js';

test('TPO draws an individually filled cell for every letter across the session width',()=>{
  const rectangles=[],labels=[],lines=[],ctx=new Proxy({fillRect:(...v)=>rectangles.push(v),fillText:(...v)=>labels.push(v),moveTo:(...v)=>lines.push(v)}, {get:(obj,key)=>key in obj?obj[key]:(()=>{})});
  const bars=[{t:0},{t:60000},{t:120000},{t:180000}],ch={bars,spacing:100,plotW:400,xAt:i=>i*100,y:(_p,v)=>200-v*20,decimals:2};
  const profile={start:0,end:240000,rows:[{price:1,count:1,letters:[0]},{price:2,count:3,letters:[0,1,2]},{price:3,count:2,letters:[0,2]}],step:1,val:1,vah:3,poc:2,brackets:3,rowTicks:30,singlePrints:[]};
  drawMarketProfiles(ch,ctx,{top:0,h:200},{profiles:[profile],profileOptions:{display:'Blocks + letters',widthPct:24,showVA:true}},0,3);
  assert.equal(rectangles.length,6,'each TPO gets its own filled cell');
  const right=Math.max(...rectangles.map(([x,_y,w])=>x+w));assert.ok(right>350&&right<=380.5,'full session, with a 5% gap');
  assert.equal(labels.filter(([text])=>['A','B','C'].includes(text)).length,6);
  assert.ok(!lines.some(([_x,y])=>y===160),'POC highlight must not strike through its letters');
});
test('a visible TPO session contributes its entire price range to autoscale',()=>{
  assert.equal(typeof renderer.profilePriceBounds,'function');
  const bounds=renderer.profilePriceBounds([{start:0,end:240000,step:7.5,rows:[{price:28980},{price:29325}]}],180000,240000);
  assert.deepEqual(bounds,[28976.25,29328.75]);
  assert.equal(renderer.profilePriceBounds([{start:0,end:240000,step:7.5,rows:[{price:28980},{price:29325}]}],240000,300000),null);
});
test('opening TPO fits complete recent sessions instead of keeping footprint zoom',()=>{
  assert.equal(typeof renderer.fitTPOView,'function');
  registerSymbolMeta({root:'EQ:SBIN',provider:'Dhan',tz:'Asia/Kolkata'});
  const start=Date.parse('2026-10-21T09:15:00+05:30'),bars=[];
  for(let day=0;day<3;day++)for(let i=0;i<13;i++)bars.push({t:start+day*86400000+i*1800000});
  const view=renderer.fitTPOView(bars,'EQ:SBIN',600);
  assert.equal(view.firstIndex,13);assert.equal(view.rightOffset,5);assert.ok(Math.abs(view.spacing-600/31)<1e-9);
});
test('previous sessions do not flatten the latest TPO into unreadable rows',()=>{
  const profiles=[{start:0,end:120000,step:7.5,rows:[{price:30000}]},{start:120000,end:240000,step:7.5,rows:[{price:28980},{price:29325}]}];
  assert.deepEqual(renderer.profilePriceBounds(profiles,0,240000),[28976.25,29328.75]);
});
