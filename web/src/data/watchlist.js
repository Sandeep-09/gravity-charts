export function watchlistRows(rows, {kind='EQ',search='',filter='All',sort='underlying',direction=1,pins=[]}={}) {
 const starred=new Set(pins),query=search.trim().toLocaleLowerCase();
 return rows.filter(r=>r.kind===kind)
  .filter(r=>!query || `${r.underlying} ${r.name}`.toLocaleLowerCase().includes(query))
  .filter(r=>filter==='Pinned'?starred.has(r.id):filter==='Gainers'?r.chgPct>0:filter==='Losers'?r.chgPct<0:true)
  .sort((a,b)=>{
   const key=filter==='Most active'?'dayVolume':sort, sign=filter==='Most active'?-1:direction;
   const av=key==='pin'?Number(starred.has(a.id)):a[key],bv=key==='pin'?Number(starred.has(b.id)):b[key];
   if(av==null)return bv==null?a.underlying.localeCompare(b.underlying):1;if(bv==null)return -1;
   return sign*(typeof av==='string'?av.localeCompare(bv):av-bv)||a.underlying.localeCompare(b.underlying);
  });
}
export function autoRowTicks(price,tick) { return Number.isFinite(price)&&price>0&&Number.isFinite(tick)&&tick>0 ? Math.max(1,Math.round(price*.0005/tick)) : 1; }
export const isStockId = id => /^(EQ|FUT):[^\s:]+$/.test(id || '');
export const stockUrl = id => '/?'+new URLSearchParams({symbol:id}).toString();
export function migrateWatchlist(state) {
 if(state.fnoWatchlistVersion>=1)return state;
 state.panels=[...new Set([...(state.panels||[]),'watchlist'])];state.fnoWatchlistVersion=1;return state;
}
export function stockChartDefaults(settings,meta,price) {
 if(!isStockId(meta?.id||settings.root))return settings;
 const presets=settings.symbolPresets||(settings.symbolPresets={});
 if(presets[settings.root]) {Object.assign(settings,structuredClone(presets[settings.root]));return settings;}
 Object.assign(settings,{tf:300,type:'footprint',spacing:180,volume:true,cvd:true,svp:true,bubbles:true,heat:false});
 settings.studyHidden={...settings.studyHidden}; for(const id of ['footprint','cvd','svp','bubbles'])delete settings.studyHidden[id];
 settings.stockAutoRowPending=!(Number.isFinite(price)&&price>0);
 settings.studyInputs={...settings.studyInputs,footprint:{...settings.studyInputs?.footprint,mode:'Bid x Ask',rowTicks:autoRowTicks(price,meta.tick)}};
 settings.indicators=(settings.indicators||[]).filter(i=>i.id!=='barstats');
 settings.indicators.push({id:'barstats',visible:true,inputs:{show_volume:true,show_delta:true,show_delta_pct:true,show_cvd:true,statsLabelSide:'Right',statsGrading:'Daily',statsTheme:'Blue / Red'}});
 return settings;
}
export function saveSymbolPreset(settings) {
 settings.symbolPresets||={};
 const {symbolPresets,root,...rest}=settings;symbolPresets[root]=structuredClone(rest);
}
