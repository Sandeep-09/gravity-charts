import { emptyResult } from './lib/common.js';

// OI is assumed to be underlying quantity, not lots. These are transparent OI
// proxies, never observed dealer inventory. Snapshot gamma cannot prove a flip.
export function optionsExposure(chain, mode = 'net') {
  const spot=chain?.spot,rows=chain?.rows;
  if(!(spot>0)||!Array.isArray(rows)||!rows.length)return null;
  const sorted=rows.filter(r=>Number.isFinite(r.strike)&&r.strike>0).slice().sort((a,b)=>a.strike-b.strike);
  if(!sorted.length)return null;
  let callWall=null,putWall=null,callMax=0,putMax=0,putOI=0,putStrikeOI=0,callOI=0,callStrikeOI=0;
  const oi=q=>Number.isFinite(q?.oi)&&q.oi>=0?q.oi:0;
  for(const row of sorted){const c=oi(row.ce),p=oi(row.pe);if(c>callMax){callMax=c;callWall=row.strike;}if(p>putMax){putMax=p;putWall=row.strike;}putOI+=p;putStrikeOI+=p*row.strike;}
  let pain=Infinity,maxPain=null,total=0,known=0,missingGreeks=0;
  const result=[];
  for(const row of sorted){
    const c=oi(row.ce),p=oi(row.pe);
    if(mode!=='oi')for(const q of [row.ce,row.pe])if(oi(q)>0&&!Number.isFinite(mode==='dex'?q?.delta:q?.gamma))missingGreeks++;
    putOI-=p;putStrikeOI-=p*row.strike;
    const payout=Math.max(0,row.strike*callOI-callStrikeOI+putStrikeOI-row.strike*putOI);
    if(payout<pain){pain=payout;maxPain=row.strike;}callOI+=c;callStrikeOI+=c*row.strike;
    const gamma=q=>Number.isFinite(q?.gamma)&&q.gamma>=0?q.gamma*oi(q)*spot*spot*.01:null;
    const cg=gamma(row.ce),pg=gamma(row.pe);let value=null;
    if(mode==='oi')value=c+p;
    else if(mode==='dex'){
      const ce=Number.isFinite(row.ce?.delta)?row.ce.delta*c:null,pe=Number.isFinite(row.pe?.delta)?row.pe.delta*p:null;
      if(ce!==null||pe!==null)value=((ce||0)+(pe||0))*spot;
    }else if(cg!==null||pg!==null)value=mode==='absolute'?(cg||0)+(pg||0):(cg||0)-(pg||0);
    if(value!==null){result.push({strike:row.strike,value});total+=value;known++;}
  }
  return {rows:result,total,known,missingGreeks,levels:{'Call wall (OI)':callWall,'Put wall (OI)':putWall,'Max pain':callMax+putMax>0?maxPain:null}};
}

const modes=[['gex','GEX (OI Proxy)','net'],['absgex','Absolute Gamma Exposure','absolute'],['optionsoi','Options Open Interest by Strike','oi'],['dex','Delta Exposure (OI Proxy)','dex']];
export const optionIndicators=modes.map(([id,title,mode])=>({id,title,group:'Options / GEX',position:'overlay',needs:['bars','options'],inputs:[],
  description:'Nearest-expiry Dhan option-chain snapshot. GEX = gamma × OI × spot² × 1%; calls positive / puts negative is an explicit assumption. DEX = delta × OI × spot. OI is assumed underlying quantity. Dealer positions and a gamma-flip curve are unavailable. Levels use underlying spot, not a futures-basis adjustment. No historical GEX is reconstructed.',
  compute({options}){const r=emptyResult();
    if(options?.status!=='ready'){r.status=options?.status==='auth-expired'?'Dhan token expired':options?.message||'Option chain unavailable';return r;}
    const exposure=optionsExposure(options,mode);if(!exposure?.known){r.status='Options Greeks unavailable';return r;}
    r.optionsProfile=exposure;
    r.status=`${options.expiry} · current snapshot${exposure.missingGreeks?' (partial Greeks)':''} · spot ${options.spot} · fetched ${new Date(options.fetchedAt).toLocaleTimeString()} · ${mode==='oi'?'OI quantity':'OI quantity assumed; call+/put− proxy; dealer sign unknown'} · nearest expiry`;
    return r;
  }
}));
