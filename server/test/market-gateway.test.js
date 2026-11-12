import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { MarketGateway, cashId, dhanSymbol } from '../src/market-gateway.js';

const localSymbols=[
 {root:'NQ',symbol:'NQZ6',provider:'Probe',live:true},
 {root:'GC',symbol:'GCZ6',provider:'Probe',live:true},
];
const remoteSymbols=[
 {root:'NIFTY_SPOT',symbol:'NIFTY_SPOT',provider:'Dhan',kind:'INDEX',live:true},
 {root:'NIFTY',symbol:'NIFTYZ6',provider:'Dhan',live:true},
 {root:'EQ:SBIN',id:'EQ:SBIN',symbol:'EQ:SBIN',underlying:'SBIN',kind:'EQ',provider:'Dhan',live:true},
 {root:'FUT:SBIN',id:'FUT:SBIN',symbol:'FUT:SBIN',underlying:'SBIN',kind:'FUT',provider:'Dhan',live:true},
];
const localStatus=()=>({serverTime:Date.now(),symbols:localSymbols.map(m=>({...m,lastEventAgeMs:5})),recorder:'Probe'});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate,description,timeout=2500){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){const value=predicate();if(value)return value;await delay(10);}
 assert.fail(`Timed out: ${description}`);
}
function json(res,body,code=200,headers={}){res.writeHead(code,{'Content-Type':'application/json',...headers});res.end(JSON.stringify(body));}
async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');return `http://127.0.0.1:${server.address().port}`;}

// Real local HTTP and WebSocket services exercise the gateway boundary without
// starting broker connections, ingest workers or touching saved market data.
async function fixture(t){
 const calls=[],commands=[],browserFrames=[],localCommands=[],connections=[];
 const state={offline:false,symbols:structuredClone(remoteSymbols),watch:[
  {id:'EQ:SBIN',kind:'EQ',underlying:'SBIN',dayVolume:3500,lastQuoteAgeMs:5},
  {id:'FUT:SBIN',kind:'FUT',underlying:'SBIN',dayVolume:5,lastQuoteAgeMs:5},
 ],status:{serverTime:Date.now(),symbols:remoteSymbols.map(m=>({...m,lastEventAgeMs:10})),dhan:{auth:'valid',sockets:[{kind:'quote',state:'open'}]}}};
 const upstream=http.createServer((req,res)=>{
  calls.push(req.url);
  if(state.offline)return json(res,{error:'fixture Dhan offline'},503);
  const u=new URL(req.url,'http://fixture');
  if(u.pathname==='/api/symbols')return json(res,state.symbols);
  if(u.pathname==='/api/status')return json(res,state.status);
  if(u.pathname==='/api/watchlist')return json(res,state.watch);
  const body={upstream:'Dhan',symbol:u.searchParams.get('symbol'),query:[...u.searchParams]};
  if(u.pathname==='/api/init')Object.assign(body,{symbols:state.symbols,bars:{bars:[]},profile:{rows:[]}});
  json(res,body,200,{'Cache-Control':'private, max-age=300',ETag:'"dhan-fixture"'});
 });
 const upstreamWS=new WebSocketServer({noServer:true});
 upstream.on('upgrade',(req,socket,head)=>{
  if(state.offline)return socket.destroy();
  upstreamWS.handleUpgrade(req,socket,head,ws=>upstreamWS.emit('connection',ws,req));
 });
 upstreamWS.on('connection',ws=>{
  const connection=connections.length;connections.push(ws);
  ws.on('message',data=>{commands.push({connection,...JSON.parse(data)});});
  ws.send(JSON.stringify({ch:'hello',symbols:state.symbols}));
 });
 const upstreamBase=await listen(upstream);
 const gateway=new MarketGateway({upstream:upstreamBase});
 await gateway.refresh();
 const front=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://fixture');
  const routed=await gateway.api(u,localSymbols);
  if(routed)return json(res,routed.body,routed.code,routed.headers);
  if(u.pathname==='/api/symbols')return json(res,gateway.symbols(localSymbols));
  if(u.pathname==='/api/status')return json(res,gateway.mergedStatus(localStatus()));
  json(res,{upstream:'Probe',symbol:u.searchParams.get('symbol')});
 });
 const frontWS=new WebSocketServer({server:front,path:'/ws'});
 frontWS.on('connection',ws=>{
  const relay=gateway.attach(m=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(m));},()=>localSymbols,localStatus);
  ws.on('message',data=>{
   try{const m=JSON.parse(data);if(!relay.handle(m))localCommands.push(m);}
   catch(error){ws.send(JSON.stringify({ch:'error',message:error.message}));}
  });
  ws.on('close',()=>relay.close());
  ws.send(JSON.stringify({ch:'hello',symbols:gateway.symbols(localSymbols)}));
 });
 const base=await listen(front);
 const browser=new WebSocket(base.replace('http:','ws:')+'/ws');
 browser.on('error',()=>{});
 browser.on('message',data=>browserFrames.push(JSON.parse(data)));
 await once(browser,'open');
 await until(()=>connections.length&&connections[0].readyState===WebSocket.OPEN,'initial Dhan WebSocket');
 t.after(async()=>{
  gateway.close();browser.terminate();
  for(const ws of frontWS.clients)ws.terminate();
  for(const ws of upstreamWS.clients)ws.terminate();
  front.closeAllConnections();upstream.closeAllConnections();
  await Promise.all([
   new Promise(resolve=>frontWS.close(resolve)),new Promise(resolve=>upstreamWS.close(resolve)),
   new Promise(resolve=>front.close(resolve)),new Promise(resolve=>upstream.close(resolve)),
  ]);
 });
 return {base,gateway,state,calls,commands,browserFrames,localCommands,connections,browser,
  send:m=>browser.send(JSON.stringify(m)),
  upstreamSend:m=>{for(const ws of upstreamWS.clients)if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(m));},
  disconnect:()=>{for(const ws of upstreamWS.clients)ws.terminate();},
 };
}

test('gateway accepts only a loopback HTTP origin and stays inert when disabled',async()=>{
 for(const upstream of ['https://127.0.0.1:8793','http://example.com:8793','http://localhost:8793','http://0.0.0.0:8793','http://127.0.0.1:8793/api','http://127.0.0.1:8793/?x=1','http://127.0.0.1:8793/#x','http://user:pass@127.0.0.1:8793'])assert.throws(()=>new MarketGateway({upstream}),/loopback HTTP origin/);
 for(const upstream of ['http://127.0.0.1:8793','http://[::1]:8793'])assert.equal(new MarketGateway({upstream}).enabled,true);
 const gateway=new MarketGateway();
 assert.equal(gateway.enabled,false);assert.strictEqual(gateway.symbols(localSymbols),localSymbols);
 assert.equal(await gateway.api(new URL('http://fixture/api/bars?symbol=NIFTY'),localSymbols),null);
 assert.equal(gateway.attach(()=>{},()=>localSymbols,localStatus),null);
 assert.equal(cashId('fut:m&m'),'EQ:M&M');assert.equal(cashId('NIFTY'),'NIFTY');
 for(const root of ['NIFTY_SPOT','NIFTY','NIFTYZ6','EQ:SBIN','FUT:M&M'])assert.equal(dhanSymbol(root),true);
 for(const root of ['NQ','NQZ6','GC','GCZ6','NIFTY_FAKE','EQ:','EQ:SBIN:evil'])assert.equal(dhanSymbol(root),false);
});

test('HTTP merges Probe, Nifty spot/futures and cash stocks; Dhan queries retain every parameter', {timeout:7000},async t=>{
 const f=await fixture(t);
 f.state.symbols.push({root:'NQ',symbol:'NQM6',provider:'Dhan',live:true});
 f.state.status.symbols.push({root:'GC',symbol:'GCM6',provider:'Dhan'});
 await f.gateway.refresh();
 const symbols=await(await fetch(f.base+'/api/symbols')).json();
 assert.deepEqual(symbols.map(m=>m.root),['NQ','GC','NIFTY_SPOT','NIFTY','EQ:SBIN']);
 assert.equal(f.gateway.mergedStatus(localStatus()).symbols.filter(s=>s.root==='GC').length,1);
 assert.equal(symbols.find(m=>m.root==='NQ').provider,'Probe');
 const query='symbol=FUT%3AM%26M&tf=300&from=123&to=456&limit=900&fp=1&tag=a%2Bb&tag=two';
 const bars=await fetch(f.base+'/api/bars?'+query),body=await bars.json();
 assert.equal(body.upstream,'Dhan');assert.equal(body.symbol,'EQ:M&M');
 assert.deepEqual(body.query,[['symbol','EQ:M&M'],['tf','300'],['from','123'],['to','456'],['limit','900'],['fp','1'],['tag','a+b'],['tag','two']]);
 assert.equal(bars.headers.get('etag'),'"dhan-fixture"');assert.equal(bars.headers.get('cache-control'),'private, max-age=300');
 const init=await fetch(f.base+'/api/init?symbol=NIFTY_SPOT&tf=60&limit=10');
 assert.equal(init.headers.get('etag'),null);
 assert.deepEqual((await init.json()).symbols.map(m=>m.root),symbols.map(m=>m.root));
 const before=f.calls.length;
 for(const symbol of ['NQ','NQZ6','GC','GCZ6'])assert.equal((await(await fetch(f.base+'/api/bars?symbol='+symbol)).json()).upstream,'Probe');
 assert.equal((await(await fetch(f.base+'/api/unknown?symbol=EQ%3ASBIN')).json()).upstream,'Probe');
 assert.equal(f.calls.length,before,'CME and unknown endpoints never reach Dhan');
 const watch=await(await fetch(f.base+'/api/watchlist')).json();
 assert.deepEqual(watch.map(r=>r.id),['EQ:SBIN']);assert.equal(watch[0].dayVolume,3500);
});

test('cash-only directory and watchlist reject contradictory stock-futures metadata', {timeout:7000},async t=>{
 const f=await fixture(t);
 f.state.symbols.push({id:'FUT:BAD',kind:'EQ',name:'Bad metadata'});
 f.state.watch.push({id:'FUT:BAD',kind:'EQ'},{id:'EQ:BAD',kind:'FUT'});
 await f.gateway.refresh();
 const symbols=await(await fetch(f.base+'/api/symbols')).json();
 assert.equal(symbols.some(r=>r.id?.startsWith('FUT:')),false);
 const watch=await(await fetch(f.base+'/api/watchlist')).json();
 assert.deepEqual(watch.map(r=>r.id),['EQ:SBIN']);
});

test('WebSockets route CME locally and cash/Nifty to Dhan, filtering watch rows', {timeout:7000},async t=>{
 const f=await fixture(t);
 f.send({op:'subscribe',symbol:'NQ',channels:['trades','book']});
 f.send({op:'subscribe',symbol:'GCZ6',channels:['trades']});
 f.send({op:'subscribe',symbol:'FUT:SBIN',channels:['trades','book','unsafe'],depth:99999});
 f.send({op:'subscribe',symbol:'NIFTY_SPOT',channels:['trades']});
 f.send({op:'subscribe',symbol:'NIFTY',channels:['book']});
 f.send({op:'subscribe',channels:['watch']});
 f.send({op:'pin',symbols:['FUT:SBIN','EQ:SBIN']});
 await until(()=>f.commands.some(m=>m.op==='pin'),'Dhan pin command');
 assert.deepEqual(f.localCommands.filter(m=>m.op==='subscribe').map(m=>m.symbol),['NQ','GCZ6']);
 assert.equal(f.commands.some(m=>['NQ','GCZ6'].includes(m.symbol)),false);
 const stock=f.commands.find(m=>m.op==='subscribe'&&m.symbol==='EQ:SBIN');
 assert.deepEqual(stock.channels,['trades','book']);assert.equal(stock.depth,1000);
 assert.deepEqual(f.commands.find(m=>m.op==='pin').symbols,['EQ:SBIN']);
 f.upstreamSend({ch:'watch',full:true,rows:f.state.watch,removed:['FUT:OLD','EQ:OLD'],pins:['FUT:SBIN','EQ:SBIN']});
 f.upstreamSend(null);f.upstreamSend({ch:'watch',rows:null,removed:null,pins:null});
 f.upstreamSend({ch:'trades',symbol:'FUT:SBIN',data:[[1,2,3,1]]});
 f.upstreamSend({ch:'trades',symbol:'NQZ6',data:[[1,2,3,1]]});
 f.upstreamSend({ch:'trades',symbol:'EQ:SBIN',data:[[1,2,3500,1]]});
 await until(()=>f.browserFrames.some(m=>m.ch==='trades'),'cash stock trade');
 const watch=f.browserFrames.find(m=>m.ch==='watch'&&m.full);
 assert.deepEqual(watch.rows.map(r=>r.id),['EQ:SBIN']);assert.deepEqual(watch.removed,['EQ:OLD']);
 assert.deepEqual(watch.pins,['EQ:SBIN']);
 assert.equal(f.browserFrames.some(m=>m.ch==='trades'&&m.symbol==='NQZ6'),false);
 assert.equal(f.browserFrames.find(m=>m.ch==='trades').data[0][2],3500);
});

test('mixed watch/CME subscriptions never leak Probe symbols to Dhan', {timeout:7000},async t=>{
 const f=await fixture(t);
 f.send({op:'subscribe',symbol:'NQ',channels:['trades','watch']});
 await until(()=>f.commands.some(m=>m.op==='subscribe'),'watch subscription');
 assert.equal(f.commands.some(m=>m.symbol==='NQ'),false);
 assert.equal(f.localCommands.some(m=>m.symbol==='NQ'),true);
});

test('fresh upstream status reaches clients and incremental watch frames preserve omitted pins', {timeout:7000},async t=>{
 const f=await fixture(t);
 const status={...f.state.status,serverTime:Date.now()+1000,dhan:{auth:'expired',sockets:[{kind:'quote',state:'off'}]}};
 f.upstreamSend({ch:'status',...status});
 f.upstreamSend({ch:'watch',rows:[f.state.watch[0]]});
 await until(()=>f.browserFrames.some(m=>m.ch==='status')&&f.browserFrames.some(m=>m.ch==='watch'),'status and watch frames');
 assert.equal(f.browserFrames.find(m=>m.ch==='status').dhan.auth,'expired');
 assert.equal(Object.hasOwn(f.browserFrames.find(m=>m.ch==='watch'),'pins'),false);
});

test('Dhan outage keeps the app and Probe available; reconnect replays cash subscriptions, pins and focus', {timeout:10000},async t=>{
 const f=await fixture(t);
 f.send({op:'subscribe',symbol:'FUT:SBIN',channels:['trades','book'],depth:20});
 f.send({op:'subscribe',channels:['watch']});
 f.send({op:'pin',symbols:['FUT:SBIN']});f.send({op:'focus',symbol:'EQ:SBIN'});
 await until(()=>f.commands.some(m=>m.op==='focus'&&m.symbol==='EQ:SBIN'),'initial focus');
 f.state.offline=true;f.disconnect();await f.gateway.refresh();
 const local=await(await fetch(f.base+'/api/bars?symbol=NQ&tf=300')).json();
 assert.equal(local.upstream,'Probe');assert.equal(f.browser.readyState,WebSocket.OPEN);
 f.send({op:'subscribe',symbol:'GC',channels:['trades']});
 await until(()=>f.localCommands.some(m=>m.symbol==='GC'),'Probe command during Dhan outage');
 assert.equal((await fetch(f.base+'/api/bars?symbol=NIFTY&tf=300')).status,503);
 const symbols=await(await fetch(f.base+'/api/symbols')).json();
 assert.equal(symbols.find(m=>m.root==='NQ').live,true);assert.equal(symbols.find(m=>m.root==='NIFTY').live,false);
 const status=await(await fetch(f.base+'/api/status')).json();
 assert.equal(status.providers.dhan.state,'reconnecting');assert.equal(status.recorder,'Probe');
 f.state.offline=false;await f.gateway.refresh();
 await until(()=>f.commands.some(m=>m.connection>0&&m.op==='focus'&&m.symbol==='EQ:SBIN'),'replayed focus');
 const replay=f.commands.filter(m=>m.connection>0);
 assert.ok(replay.some(m=>m.op==='subscribe'&&m.symbol==='EQ:SBIN'));
 assert.ok(replay.some(m=>m.op==='subscribe'&&m.channels?.includes('watch')));
 assert.deepEqual(replay.find(m=>m.op==='pin').symbols,['EQ:SBIN']);
 assert.equal(replay.some(m=>['NQ','GC'].includes(m.symbol)),false);
 await until(()=>f.browserFrames.some(m=>m.ch==='provider_reconnect'&&m.provider==='Dhan'),'provider reconnect notification');
 assert.equal(f.browser.readyState,WebSocket.OPEN);
});

test('invalid pins and excessive subscriptions are bounded without disconnecting the local browser', {timeout:7000},async t=>{
 const f=await fixture(t);
 for(const symbols of [['NQ'],['EQ:SBIN:bad'],Array(1001).fill('EQ:SBIN')])f.send({op:'pin',symbols});
 await until(()=>f.browserFrames.filter(m=>m.ch==='error').length===3,'invalid pin rejections');
 assert.equal(f.commands.some(m=>m.op==='pin'),false);
 const relay=[...f.gateway.relays][0];
 for(let i=0;i<1000;i++)relay.handle({op:'subscribe',symbol:'EQ:T'+i,channels:['trades']});
 assert.throws(()=>relay.handle({op:'subscribe',symbol:'EQ:OVER',channels:['trades']}),/too many market subscriptions/);
 assert.equal(relay.subs.size,1000);assert.equal(f.browser.readyState,WebSocket.OPEN);
});
