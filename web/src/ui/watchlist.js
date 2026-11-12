import {hub,API} from '../data/hub.js';
import {watchlistRows,cashStockPins,cashWatchlistControls,watchlistEmpty} from '../data/watchlist.js';
import {resolveFeedStatus} from '../data/feed-status.js';
import {escapeHTML,fmtVol,fmtPrice,store} from '../util.js';
const FILTERS=['All','Pinned','Gainers','Losers','Most active'];
const COLUMNS=[['pin','★','Pinned stocks'],['underlying','Symbol'],['ltp','Last'],['chgPct','Change %'],['dayVolume','Vol · shares']];
const HEIGHT=44;
const quoteAge=(row,now)=>{
 const receipt=hub.watchReceivedAt.get(row.id);
 return Number.isFinite(row.lastQuoteAgeMs)&&Number.isFinite(receipt)?row.lastQuoteAgeMs+Math.max(0,now-receipt):Infinity;
};
export class WatchlistPanel {
 constructor(dock){
  this.dock=dock;this.app=dock.app;this.id='watchlist';this.loading=true;
  this.options=cashWatchlistControls(store.get('watchlistControls',{}));
  store.set('watchlistControls',this.options);
  this.el=document.createElement('section');this.el.className='panel panel-watchlist';this.el.setAttribute('aria-label','F&O cash stocks');
  this.el.innerHTML=`<div class="panel-head"><span class="panel-title">F&O cash stocks</span><span class="wl-count"></span><span class="sp"></span><button data-close aria-label="Close watchlist">×</button></div><div class="wl-tools"><input class="wl-search" type="search" aria-label="Search F&O cash stocks" placeholder="Search symbol or company"><div class="wl-filters" aria-label="Filter cash stocks">${FILTERS.map(x=>`<button data-filter="${x}">${x}</button>`).join('')}</div></div><div class="wl-table" role="table" aria-label="F&O cash stocks"><div class="wl-cols wl-grid" role="row">${COLUMNS.map(([id,label,description])=>`<button data-sort="${id}" role="columnheader" aria-label="Sort by ${description||label}" title="Sort by ${description||label}">${label}</button>`).join('')}</div><div class="wl-scroll" role="rowgroup"><div class="wl-space"><div class="wl-window"></div></div></div></div><div class="wl-note"><div class="wl-source"><span>Dhan · Cash equities</span><span class="wl-status"></span></div><span class="wl-hint">Volume in shares · Shift + click for another chart</span></div>`;
  this.scroll=this.el.querySelector('.wl-scroll');this.space=this.el.querySelector('.wl-space');this.window=this.el.querySelector('.wl-window');
  const search=this.el.querySelector('.wl-search');search.value=this.options.search;
  search.oninput=()=>{this.options.search=search.value;this.changed();};
  this.scroll.onscroll=()=>this.renderRows();
  this.el.onclick=e=>{
   const target=e.target.closest('button');
   if(target?.hasAttribute('data-close'))return this.app.togglePanel('watchlist',false);
   if(target?.hasAttribute('data-retry'))return this.load();
   if(target?.dataset.filter){this.options.filter=target.dataset.filter;if(this.options.filter==='Most active'){this.options.sort='dayVolume';this.options.direction=-1;}return this.changed();}
   if(target?.dataset.sort){if(this.options.filter==='Most active')this.options.filter='All';const id=target.dataset.sort;this.options.direction=this.options.sort===id?-this.options.direction:id==='underlying'?1:-1;this.options.sort=id;return this.changed();}
   const row=e.target.closest('[data-id]');if(!row)return;
   if(target?.hasAttribute('data-star')){const pins=new Set(cashStockPins(hub.pins));if(pins.has(row.dataset.id))pins.delete(row.dataset.id);else pins.add(row.dataset.id);hub.pin([...pins]);return;}
   this.app.openStock(row.dataset.id,e.shiftKey);
  };
  this.el.onkeydown=e=>{if((e.key==='Enter'||e.key===' ')&&e.target.classList.contains('wl-row')){e.preventDefault();this.app.openStock(e.target.dataset.id,e.shiftKey);}};
  this.off=hub.on('watch',()=>this.render());this.offSymbols=hub.on('symbols',()=>this.render());
  this.offStatus=hub.on('status',()=>this.render());this.offFeed=hub.feed.on('state',()=>this.render());
  this.observer=new ResizeObserver(()=>this.renderRows());this.observer.observe(this.scroll);
  this.load();
 }
 async load(){
  this.loading=true;this.loadError=false;this.render();
  try{
   const rows=await API('watchlist');
   if(this.destroyed)return;
   if(!Array.isArray(rows))throw new Error('Invalid stock list');
   const receivedAt=performance.now();
   for(const row of rows)if(row.kind==='EQ'&&/^EQ:[^\s:]+$/.test(row.id||'')&&!hub.watchlist.has(row.id)){
    hub.watchlist.set(row.id,row);hub.watchReceivedAt.set(row.id,receivedAt);
   }
  }catch{this.loadError=true;}
  finally{this.loading=false;if(!this.destroyed)this.render();}
 }
 changed(){this.options=cashWatchlistControls(this.options);store.set('watchlistControls',this.options);this.scroll.scrollTop=0;this.render();}
 render(){
  const pins=cashStockPins(hub.pins);
  // Persist the cash counterparts of legacy stock-futures pins, without dropping
  // them while the directory or feed is still arriving.
  if(JSON.stringify(pins)!==JSON.stringify(hub.pins)){
   hub.pins=pins;
   if(hub.feed.state==='open')hub.pin(pins);
  }
  const rows=[...hub.symbols.values()].filter(m=>m.kind==='EQ').map(m=>{
   const id=m.id||m.root;
   return {id,underlying:m.underlying,name:m.name,kind:'EQ',ltp:null,chgPct:null,dayVolume:null,dayDelta:null,...hub.watchlist.get(id)};
  }).filter(r=>r.kind==='EQ'&&/^EQ:[^\s:]+$/.test(r.id||''));
  this.total=rows.length;this.rows=watchlistRows(rows,{...this.options,pins});
  this.el.querySelector('.wl-count').textContent=this.rows.length===this.total?this.total:`${this.rows.length} / ${this.total}`;
  this.el.querySelector('.wl-table').setAttribute('aria-rowcount',this.rows.length+1);
  for(const b of this.el.querySelectorAll('[data-filter]')){const on=b.dataset.filter===this.options.filter;b.classList.toggle('on',on);b.setAttribute('aria-pressed',on);}
  for(const b of this.el.querySelectorAll('[data-sort]')){b.classList.toggle('on',b.dataset.sort===this.options.sort);b.setAttribute('aria-sort',b.dataset.sort===this.options.sort?(this.options.direction===1?'ascending':'descending'):'none');}
  const now=performance.now(),freshest=rows.reduce((best,row)=>!best||quoteAge(row,now)<quoteAge(best,now)?row:best,null);
  const source=resolveFeedStatus({provider:'Dhan',transport:hub.feed.state,status:hub.status,statusReceivedAt:hub.statusReceivedAt,
   watch:freshest,watchReceivedAt:freshest&&hub.watchReceivedAt.get(freshest.id),monoNow:now});
  const status=this.el.querySelector('.wl-status');status.textContent=!this.total&&this.loading?'Loading stocks…':!this.total&&hub.status?.dhan?.auth!=='expired'?'Cash list unavailable':source.text;status.className='wl-status '+source.cls;status.title=source.detail;
  this.renderRows();
 }
 renderRows(){
  if(!this.rows)return;
  const count=Math.ceil((this.scroll.clientHeight||300)/HEIGHT)+12;
  const start=Math.min(Math.max(0,this.rows.length-count),Math.max(0,Math.floor(this.scroll.scrollTop/HEIGHT)-6)),end=Math.min(this.rows.length,start+count),pins=new Set(cashStockPins(hub.pins)),now=performance.now();
  this.space.style.height=this.rows.length?this.rows.length*HEIGHT+'px':'100%';this.window.style.transform=`translateY(${start*HEIGHT}px)`;
  if(!this.rows.length){
   const message=watchlistEmpty({loading:this.loading,error:this.loadError,total:this.total,search:this.options.search,filter:this.options.filter,auth:hub.status?.dhan?.auth});
   this.window.innerHTML=`<div class="wl-empty" role="status"><strong>${escapeHTML(message.title)}</strong><span>${escapeHTML(message.detail)}</span>${this.loadError&&!this.total?'<button data-retry>Retry</button>':''}</div>`;
   return;
  }
  this.window.innerHTML=this.rows.slice(start,end).map((r,index)=>{
   const m=hub.meta(r.id),stale=quoteAge(r,now)>60000;
   const details=[r.name||r.underlying,'Cash equity',`${r.flowCoverage||'unavailable'} captured flow`,`${r.depthLevels||5} depth levels`];
   if(r.dayDelta!=null)details.push(`Captured delta: ${r.dayDelta>0?'+':''}${fmtVol(r.dayDelta)} shares`);
   if(stale)details.push('Awaiting a fresh quote');
   if(r.chgReference==='broker_previous_session_close')details.push('Change uses last available previous-session broker candle');
   const change=r.chgPct==null?'—':`${r.chgReference==='broker_previous_session_close'?'≈':''}${r.chgPct>0?'+':''}${r.chgPct.toFixed(2)}%`;
   return `<div class="wl-row wl-grid${r.id===this.app.active?.s.root?' selected':''}${stale?' stale':''}" role="row" aria-rowindex="${start+index+2}" tabindex="0" data-id="${escapeHTML(r.id)}" title="${escapeHTML(details.join(' · '))}"><span role="cell"><button data-star aria-label="${pins.has(r.id)?'Unpin':'Pin'} ${escapeHTML(r.underlying)}" aria-pressed="${pins.has(r.id)}" class="wl-star${pins.has(r.id)?' on':''}">${pins.has(r.id)?'★':'☆'}</button></span><span class="wl-symbol" role="cell"><strong>${escapeHTML(r.underlying)}</strong><small>${escapeHTML(r.name||'Cash equity')}</small></span><span class="wl-price" role="cell">${fmtPrice(r.ltp,m?.decimals??2)}</span><span role="cell" class="${r.chgPct>0?'up':r.chgPct<0?'down':''}">${change}</span><span class="wl-volume" role="cell" title="${r.dayVolume==null?'No volume received':r.dayVolume.toLocaleString('en-IN')+' shares'}">${fmtVol(r.dayVolume)}</span></div>`;
  }).join('');
 }
 setRoot(root){this.root=root;this.renderRows();}
 destroy(){this.destroyed=true;this.off?.();this.offSymbols?.();this.offStatus?.();this.offFeed?.();this.observer.disconnect();this.el.remove();}
}
