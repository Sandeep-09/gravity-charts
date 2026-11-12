import test from 'node:test';import assert from 'node:assert/strict';
import { IndicatorSources } from '../indicator-sources.js';
import { projectResponse } from '../volume-display.js';
const start=Date.parse('2026-10-23T09:15:00+05:30'),end=start+375*60000;
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('MP closing snapshot extends only its own history request and keeps normal TPO cache separate',async()=>{
  const urls=[],store=new IndicatorSources(()=>{},{now:()=>end+86400000,request:async url=>{urls.push(new URL(url,'http://localhost'));return{ok:true,json:async()=>({bars:[]})};}});
  store.sessionBars([{t:start}],'NIFTY',{bracket:15,includeClosingSnapshot:true});store.sessionBars([{t:start}],'NIFTY',{});await settle();
  assert.equal(urls.length,2);assert.deepEqual(urls.map(u=>Number(u.searchParams.get('to'))).sort((a,b)=>a-b),[end-1,end+15*60000-1]);store.close();
});
test('session VP uses recorded profile endpoint, regular close and a single Nifty quantity projection',async()=>{
  const urls=[],raw={symbol:'NIFTYV6',tick:.1,rows:[[225300,2,3]],total:5,poc:225300,vah:225300,val:225300};
  const store=new IndicatorSources(()=>{},{now:()=>end+86400000,request:async url=>{urls.push(new URL(url,'http://localhost'));return{ok:true,json:async()=>raw};}});
  assert.equal(typeof store.sessionVolumeProfiles,'function');store.sessionVolumeProfiles([{t:start}],'NIFTY',{va:70,includeClosingSnapshot:true});await settle();
  const p=store.sessionVolumeProfiles([{t:start}],'NIFTY',{va:70}).profiles[start];
  assert.equal(urls[0].pathname,'/api/profile');assert.equal(Number(urls[0].searchParams.get('to')),end-1);assert.equal(urls[0].searchParams.get('va'),'0.7');
  assert.deepEqual(p.rows,projectResponse('profile',raw).rows);assert.equal(p.rows[0][1],13);assert.equal(p.rows[0][2],19.5);store.close();
});
