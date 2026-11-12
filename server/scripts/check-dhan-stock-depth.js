// Read-only, one socket at a time. Never run alongside a validation server.
import fs from 'node:fs';
import WebSocket from 'ws';
import {CONFIG} from '../src/config.js';
import {loadUniverse} from '../src/dhan-universe.js';
import {parseDepth,parseQuotes,instrumentKey,segmentByte} from '../src/dhan-protocol.js';
process.on('uncaughtException',()=>{console.error('Dhan probe failed; details suppressed');process.exit(1);});
process.on('unhandledRejection',()=>{console.error('Dhan probe failed; details suppressed');process.exit(1);});
const entries={};
for(const text of fs.readFileSync(CONFIG.dhanCredentials,'utf8').split(/\r?\n/)){
 const line=text.trim().replace(/^export\s+/,'');if(!line||line.startsWith('#'))continue;
 const at=line.indexOf('=');if(at>0)entries[line.slice(0,at).trim()]=line.slice(at+1).trim().replace(/^["']|["']$/g,'');
}
const i=loadUniverse(CONFIG.dhanUniverseFile).instruments.find(i=>i.id==='EQ:RELIANCE');
if(!i)throw new Error('Probe needs current RELIANCE universe metadata');
const map=new Map([[instrumentKey(segmentByte(i.segment),i.securityId),i]]);
const probes=[['quote','wss://api-feed.dhan.co',5],['depth20','wss://depth-api-feed.dhan.co/twentydepth',20],['depth200','wss://full-depth-api.dhan.co/twohundreddepth',200]];
for(const [kind,endpoint,levels] of (process.argv.includes('--quote-only')?probes.slice(0,1):probes)){
 const result={kind,opened:false,packets:0,maxLevels:0,disconnectCodes:[]};
 await new Promise(resolve=>{
  const url=new URL(endpoint);url.search=new URLSearchParams({...(kind==='quote'?{version:'2'}:{}),token:entries.DHAN_ACCESS_TOKEN,clientId:entries.DHAN_CLIENT_ID,authType:'2'}).toString();
  const ws=new WebSocket(url,{handshakeTimeout:10000});
  const timer=setTimeout(()=>ws.close(),7000),kill=setTimeout(()=>ws.terminate(),9000);
  ws.on('open',()=>{result.opened=true;const instrument={ExchangeSegment:i.segment,SecurityId:i.securityId};ws.send(JSON.stringify(kind==='quote'?{RequestCode:21,InstrumentCount:1,InstrumentList:[instrument]}:kind==='depth20'?{RequestCode:23,InstrumentCount:1,InstrumentList:[instrument]}:{RequestCode:23,...instrument}));});
  ws.on('message',(data,binary)=>{
   if(!binary){result.nonMarketResponse=true;return;}
   try {
    const packets=kind==='quote'?parseQuotes(data,map).filter(q=>q.type!=='previous'):parseDepth(data,map,levels);
    if (kind === 'quote' && packets.length && process.argv.includes('--capture') && !result.captured) {
      fs.writeFileSync(new URL('../test/fixtures/dhan-stock-full.bin', import.meta.url), data);
      fs.writeFileSync(new URL('../test/fixtures/dhan-stock-full.json', import.meta.url), JSON.stringify({ instrument: i, capturedAt: new Date().toISOString() }) + '\n');
      result.captured = true;
    }
    result.packets+=packets.length;
    for(const p of packets)result.maxLevels=Math.max(result.maxLevels,p.rows?.length||Math.max(p.book?.bids.length||0,p.book?.asks.length||0));
   }catch(e){if(e.code)result.disconnectCodes.push(e.code);else result.packetRejected=true;}
  });
  ws.on('unexpected-response',(_req,res)=>{result.http=res.statusCode;res.resume();ws.terminate();});
  ws.on('error',()=>{result.connectionError=true;});
  ws.on('close',()=>{clearTimeout(timer);clearTimeout(kill);resolve();});
 });
 console.log(JSON.stringify(result));
 if(result.disconnectCodes.includes(805)||result.disconnectCodes.includes(806)||[401,403].includes(result.http)){process.exitCode=2;break;}
}
