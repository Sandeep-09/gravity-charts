import { isStockId, cashStockId, cashStockPins } from './watchlist/state.js';

export { isStockId, cashStockId, cashStockPins };
export * from './watchlist/state.js';
export * from './watchlist/query.js';
export * from './watchlist/io.js';

export function cashWatchlistControls(saved = {}) {
 const controls={search:'',filter:'All',sort:'underlying',direction:1,...saved,kind:'EQ'};
 controls.search=typeof controls.search==='string'?controls.search:'';
 if(!['All','Pinned','Gainers','Losers','Most active'].includes(controls.filter))controls.filter='All';
 if(!['pin','underlying','ltp','chgPct','dayVolume'].includes(controls.sort))controls.sort='underlying';
 controls.direction=controls.direction===-1?-1:1;
 if(controls.filter==='Most active'){controls.sort='dayVolume';controls.direction=-1;}
 return controls;
}
export function watchlistEmpty({loading=false,error=false,total=0,search='',filter='All',auth}={}) {
 if(total) {
  if(search.trim())return {title:'No matching cash stocks',detail:'Try another symbol or company name, or clear your filters.'};
  if(filter==='Pinned')return {title:'No pinned cash stocks',detail:'Select a star beside a stock to keep it here.'};
  return {title:'No stocks in this filter',detail:'Choose All to see the F&O cash stocks.'};
 }
 if(loading)return {title:'Loading cash stocks…',detail:'Fetching the F&O stock list from Dhan.'};
 if(auth==='expired')return {title:'Dhan data unavailable',detail:'The Dhan token has expired. Reconnect Dhan to load cash stock data.'};
 return {title:'Cash stock list unavailable',detail:error?'The stock list could not be loaded. Check the data connection and retry.':'Waiting for the Dhan cash stock directory.'};
}
export function watchlistEmptyMessage({
 loading=false,
 error=false,
 totalInList=0,
 isCustomList=false,
 listName='this list',
 search='',
 filter='All',
 flagFilter=null,
 hasFacetFilter=false,
 auth,
}={}) {
 if (totalInList > 0) {
  if (search.trim()) return { title: 'No matching symbols', detail: 'Try another ticker, company, sector, or note keyword, or clear your filters.', canReset: true };
  if (flagFilter) return { title: `No ${flagFilter}-flagged symbols`, detail: 'Flag symbols with this colour or switch back to All.', canReset: true };
  if (filter === 'Pinned') return { title: 'No pinned symbols', detail: 'Star symbols in the list to keep them here.', canReset: true };
  if (filter === 'Flagged') return { title: 'No flagged symbols', detail: 'Click the flag column on any row to tag symbols by colour.', canReset: true };
  if (filter === 'Notes') return { title: 'No symbols with notes', detail: 'Select a symbol to add a note in the details pane.', canReset: true };
  if (hasFacetFilter || filter !== 'All') return { title: 'No symbols in this filter', detail: 'Adjust or clear the active filters to view symbols in this list.', canReset: true };
 }
 if (isCustomList) {
  return { title: `${listName} is empty`, detail: 'Add symbols from the directory or import a watchlist file.', canAdd: true };
 }
 if (loading) return { title: 'Loading symbols…', detail: 'Fetching the instrument directory and watchlist quotes.' };
 if (auth === 'expired') return { title: 'Dhan data unavailable', detail: 'The Dhan token has expired. Reconnect Dhan to load NSE data.' };
 return { title: 'Watchlist unavailable', detail: error ? 'The watchlist could not be loaded. Check the connection and retry.' : 'Waiting for symbols from the data feed.', canRetry: Boolean(error) };
}
export function watchlistRows(rows, {search='',filter='All',sort='underlying',direction=1,pins=[]}={}) {
 const starred=new Set(cashStockPins(pins)),query=search.trim().toLocaleLowerCase();
 return rows.filter(r=>r.kind==='EQ' && /^EQ:[^\s:]+$/.test(r.id || ''))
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
export const stockUrl = id => '/?'+new URLSearchParams({symbol:cashStockId(id)}).toString();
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
