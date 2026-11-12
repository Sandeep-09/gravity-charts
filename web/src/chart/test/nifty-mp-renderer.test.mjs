import test from 'node:test';
import assert from 'node:assert/strict';
import {drawMarketProfiles,profilePriceBounds,capturedMpVolumeRows} from '../market-profile-renderer.js';
const makeProfile=()=>({start:0,end:240000,lastObserved:180000,renderMode:'nifty-mp',rowAnchor:'upper',step:5,periodCount:4,rows:[{price:10,count:2,letters:[0,1],texts:['O','B']},{price:15,count:1,letters:[3],texts:['#']}],poc:10,val:5,vah:15,singlePrints:[]});
test('Nifty MP retains upper-closed price geometry and time-period cell widths',()=>{
 const rects=[],texts=[],ctx=new Proxy({fillRect:(...a)=>rects.push(a),fillText:(...a)=>texts.push(a)},{get:(o,k)=>k in o?o[k]:(()=>{})});
 const ch={bars:[0,60000,120000,180000].map(t=>({t})),spacing:100,plotW:400,xAt:i=>i*100,y:(_p,v)=>200-v*10};
 drawMarketProfiles(ch,ctx,{top:0,h:200},{profiles:[makeProfile()],profileOptions:{widthPct:75,display:'Histogram'}},0,3);
 assert.deepEqual(rects,[[0,100,75,50],[75,100,75,50],[0,50,75,50]]);
 assert.deepEqual(texts.map(a=>a[0]),['O','B','#']);
 assert.deepEqual(profilePriceBounds([makeProfile()],0,240000),[5,15]);
});
test('captured MP volume preserves only supplied execution quantities in upper-closed bins',()=>{
 const profile=makeProfile();assert.deepEqual(capturedMpVolumeRows(profile),[]);
 profile.volumeProfile={tick:.1,rows:[[100,2,3],[101,7,11],[149,13,17],[150,19,23]]};
 assert.deepEqual(capturedMpVolumeRows(profile),[{price:10,sell:2,buy:3},{price:15,sell:39,buy:51}]);
});
