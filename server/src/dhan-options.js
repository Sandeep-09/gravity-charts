import { CONFIG } from './config.js';
import { meta } from './registry.js';
import { credentials } from './dhan-credentials.js';
import { MASTER_URL } from './dhan-universe.js';
import { parseCsv } from './dhan-protocol.js';

const numeric = value => value === null || value === undefined || value === '' ? NaN : Number(value);
export function normalizeChain(data) {
  const spot = Number(data?.last_price);
  if (!(spot > 0)) return null;
  const rows = [];
  for (const [strike, sides] of Object.entries(data.oc || {})) {
    if (!(Number(strike) > 0)) continue;
    const row = {strike:Number(strike)};
    for (const side of ['ce','pe']) {
      const q=sides[side],oi=numeric(q?.oi),gamma=numeric(q?.greeks?.gamma),delta=numeric(q?.greeks?.delta);
      if (!q || !Number.isFinite(oi) || oi<0) continue;
      row[side]={oi,gamma:Number.isFinite(gamma)&&gamma>=0?gamma:null,delta:Number.isFinite(delta)?delta:null};
    }
    if(row.ce||row.pe)rows.push(row);
  }
  return rows.length?{spot,rows:rows.sort((a,b)=>a.strike-b.strike)}:null;
}

export class DhanOptions {
  constructor({request=fetch,readCredentials=credentials,lookup=meta,now=Date.now,wait=ms=>new Promise(r=>setTimeout(r,ms)),enabled=CONFIG.dhanEnabled}={}) {
    Object.assign(this,{request,readCredentials,lookup,now,wait,enabled});
    this.cache=new Map();this.expiries=new Map();this.pending=new Map();this.queue=Promise.resolve();this.nextAt=0;this.queued=0;
  }
  async post(path,body) {
    // Global spacing is stricter than Dhan's documented unique-request/3s rule.
    const operation=this.queue.then(async()=>{
      await this.wait(Math.max(0,this.nextAt-this.now()));this.nextAt=this.now()+3200;
      const c=this.readCredentials();
      try {
        const response=await this.request('https://api.dhan.co/v2/'+path,{method:'POST',headers:{'Content-Type':'application/json','access-token':c.token,'client-id':c.id},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
        if(response.status===401||response.status===403)return {status:'auth-expired'};
        if(response.status===429)return {status:'rate-limited'};
        if(!response.ok)return {status:'unavailable'};
        const value=await response.json();if(value.errorCode==='DH-901'||value.remarks?.error_code==='DH-901')return {status:'auth-expired'};return value.status==='success'?{status:'ready',data:value.data}:{status:'unavailable'};
      }catch{return {status:'unavailable'};}
    });
    this.queue=operation.catch(()=>{});return operation;
  }
  async underlying(symbol) {
    const m=this.lookup(symbol);
    if(m?.kind==='EQ'||m?.kind==='FUT'){
      const cash=this.lookup('EQ:'+m.underlying);
      return cash?{UnderlyingScrip:Number(cash.securityId),UnderlyingSeg:'NSE_EQ',underlying:m.underlying}:null;
    }
    if(m?.provider!=='Dhan'||!/^NIFTY(?:[FGHJKMNQUVXZ]\d{1,2})?$/.test(symbol))return null;
    if(!this.indexPromise)this.indexPromise=(async()=>{
      const response=await this.request(MASTER_URL,{signal:AbortSignal.timeout(30000)});if(!response.ok)return null;
      const csv=await response.text(),first=csv.indexOf('\n'),head=parseCsv(csv.slice(0,first).trim())[0];
      for(let p=first+1;p<csv.length;){let end=csv.indexOf('\n',p);if(end<0)end=csv.length;const line=csv.slice(p,end).trim();p=end+1;
        if(!line.startsWith('NSE,I,')||!line.includes(',INDEX,'))continue;
        const values=parseCsv(line)[0],row=Object.fromEntries(head.map((key,i)=>[key,values[i]]));
        if(row.SEM_TRADING_SYMBOL==='NIFTY'&&/^\d+$/.test(row.SEM_SMST_SECURITY_ID))return {UnderlyingScrip:Number(row.SEM_SMST_SECURITY_ID),UnderlyingSeg:'IDX_I',underlying:'NIFTY'};
      }return null;
    })().catch(()=>null);
    const index=await this.indexPromise;if(!index)this.indexPromise=null;return index;
  }
  async get(symbol) {
    if(!this.enabled)return {status:'disabled',message:'Dhan data is disabled'};
    const m=this.lookup(symbol),key=m?.underlying||(/^NIFTY(?:[FGHJKMNQUVXZ]\d{1,2})?$/.test(symbol)?'NIFTY':m?.root||symbol),hit=this.cache.get(key);
    if(hit&&this.now()-hit.at<60000)return hit.value;
    if(this.pending.has(key))return this.pending.get(key);
    if(this.queued>=4)return {status:'busy',message:'Option-chain queue busy; retry shortly'};
    this.queued++;
    const pending=(async()=>{
      try {
        const underlying=await this.underlying(symbol);if(!underlying)return {status:'unsupported',message:'Options studies require an NSE underlying'};
        const {underlying:name,...body}=underlying;let expiry=this.expiries.get(key);
        const date=new Date(this.now()+19800000).toISOString().slice(0,10);
        if(!expiry||expiry.date!==date){const value=await this.post('optionchain/expirylist',body);if(value.status!=='ready')return value;
          expiry={date,values:(Array.isArray(value.data)?value.data:[]).filter(x=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&(x>date||x===date&&(this.now()+19800000)%86400000<55800000)).sort()};this.expiries.set(key,expiry);}
        if(!expiry.values.length)return {status:'unavailable',message:'No unexpired options returned by Dhan'};
        const result=await this.post('optionchain',{...body,Expiry:expiry.values[0]});if(result.status!=='ready')return result;
        const chain=normalizeChain(result.data);if(!chain)return {status:'unavailable',message:'Dhan returned no valid option-chain rows'};
        return {status:'ready',provider:'Dhan',underlying:name,expiry:expiry.values[0],fetchedAt:this.now(),...chain,
          oiUnit:'underlying quantity (assumption)',basis:'Underlying spot; futures basis not adjusted',model:'Call positive / put negative OI proxy; dealer positioning unknown'};
      }catch{return {status:'unavailable',message:'Dhan option chain unavailable'};}
    })().then(value=>{this.cache.set(key,{at:this.now(),value});while(this.cache.size>64)this.cache.delete(this.cache.keys().next().value);while(this.expiries.size>256)this.expiries.delete(this.expiries.keys().next().value);return value;})
      .finally(()=>{this.pending.delete(key);this.queued--;});
    this.pending.set(key,pending);return pending;
  }
}
