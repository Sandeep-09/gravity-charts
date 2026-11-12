// Measure a running isolated/live server. --offline is explicitly non-acceptance evidence.
import WebSocket from 'ws';
const base=process.argv[2]||'http://127.0.0.1:8792',seconds=Number(process.env.GC_BENCH_SECONDS||60),offline=process.argv.includes('--offline');
const initial=await(await fetch(base+'/api/status')).json();
if(!offline && !initial.dhan?.market?.open)throw new Error('Live NSE market session required; use --offline only for smoke measurements');
const samples={ping:[],watchlist:[],init:[],ingestCpu:[],rss:[],nqLatency:[],gcLatency:[]},counts={trades:0,book:0,heat:0};
const percentile=(values,p)=>values.length?[...values].sort((a,b)=>a-b)[Math.min(values.length-1,Math.floor(values.length*p))]:null;
const ws=new WebSocket(base.replace(/^http/,'ws')+'/ws');let pending=null;
ws.on('message',bytes=>{
 const m=JSON.parse(bytes);if(m.ch==='pong' && pending!=null){samples.ping.push(performance.now()-pending);pending=null;}
 if(m.ch in counts)counts[m.ch]++;
 if(m.ch==='trades' && /^(NQ|GC)/.test(m.symbol))for(const row of m.data)samples[m.symbol.startsWith('NQ')?'nqLatency':'gcLatency'].push(Date.now()-row[0]);
});
ws.on('error',()=>{});
await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',()=>reject(new Error('Benchmark WS unavailable')));});
for(const symbol of ['NQ','GC'])ws.send(JSON.stringify({op:'subscribe',symbol,channels:['trades']}));
const timer=setInterval(()=>{if(pending==null){pending=performance.now();ws.send(JSON.stringify({op:'ping'}));}},100);
try{
 const end=Date.now()+seconds*1000;
 while(Date.now()<end){
  for(const [key,url] of [['watchlist','/api/watchlist'],['init','/api/init?'+new URLSearchParams({symbol:'EQ:RELIANCE',tf:'300',limit:'500'})]]){
   const t=performance.now(),response=await fetch(base+url,{headers:{'Accept-Encoding':'gzip'}});await response.arrayBuffer();if(!response.ok)throw new Error('Benchmark endpoint failed: '+key);samples[key].push(performance.now()-t);
  }
  const status=await(await fetch(base+'/api/status')).json();if(status.storage?.ingestCpuPct!=null)samples.ingestCpu.push(status.storage.ingestCpuPct);samples.rss.push(status.process.rssMB);
  await new Promise(r=>setTimeout(r,1000));
 }
}finally{clearInterval(timer);ws.close();}
const result={offline,seconds,universe:initial.dhan?.universeSize,frames:counts,pingP95Ms:percentile(samples.ping,.95),watchlistP95Ms:percentile(samples.watchlist,.95),initP95Ms:percentile(samples.init,.95),ingestCpuMax:Math.max(...samples.ingestCpu),rssMaxMB:Math.max(...samples.rss),nqTradeP95Ms:percentile(samples.nqLatency,.95),gcTradeP95Ms:percentile(samples.gcLatency,.95)};
result.gates={ingestCpu:samples.ingestCpu.length>0&&result.ingestCpuMax<35,rss:result.rssMaxMB<1228.8,ws:result.pingP95Ms!=null&&result.pingP95Ms<20,init:result.initP95Ms<1000,watchlist:result.watchlistP95Ms<50,cmeLatency:result.nqTradeP95Ms!=null&&result.gcTradeP95Ms!=null&&result.nqTradeP95Ms<=196.9&&result.gcTradeP95Ms<=196.9};
result.accepted=!offline&&initial.dhan?.universeSize>=200&&Object.values(result.gates).every(Boolean);console.log(JSON.stringify(result,null,2));
