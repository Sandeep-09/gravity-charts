import {hub,API} from '../data/hub.js';
import {watchlistRows} from '../data/watchlist.js';
import {escapeHTML,fmtVol,fmtPrice,store} from '../util.js';
const FILTERS=['All','Pinned','Gainers','Losers','Most active'];
const COLUMNS=[['pin','★'],['underlying','Symbol'],['ltp','LTP'],['chgPct','Chg %'],['dayVolume','Volume'],['dayDelta','Δ captured'],['depthLevels','Depth']];
const HEIGHT=30;
export class WatchlistPanel {
 constructor(dock){
  this.dock=dock;this.app=dock.app;this.id='watchlist';this.options={kind:'EQ',search:'',filter:'All',sort:'underlying',direction:1,...store.get('watchlistControls',{})};
  this.el=document.createElement('section');this.el.className='panel panel-watchlist';this.el.setAttribute('aria-label','F&O stock watchlist');
  this.el.innerHTML=`<div class="panel-head"><span class="panel-title">F&O Watchlist</span><span class="wl-count"></span><span class="sp"></span><div class="wl-kind"><button data-kind="EQ">Cash</button><button data-kind="FUT">Fut</button></div><button data-close aria-label="Close watchlist">×</button></div><div class="wl-tools"><input class="wl-search" type="search" aria-label="Search F&O stocks" placeholder="Search symbol or company"><div class="wl-filters">${FILTERS.map(x=>`<button data-filter="${x}">${x}</button>`).join('')}</div></div><div class="wl-table"><div class="wl-cols wl-grid">${COLUMNS.map(([id,label])=>`<button data-sort="${id}" title="Sort by ${label}">${label}</button>`).join('')}</div><div class="wl-scroll" role="table" aria-label="F&O stocks"><div class="wl-space"><div class="wl-window"></div></div></div></div><div class="wl-note">Dhan · MBP · order flow estimated from quotes</div>`;
  this.scroll=this.el.querySelector('.wl-scroll');this.space=this.el.querySelector('.wl-space');this.window=this.el.querySelector('.wl-window');
  const search=this.el.querySelector('.wl-search');search.value=this.options.search;
  search.oninput=()=>{this.options.search=search.value;this.changed();};
  this.scroll.onscroll=()=>this.renderRows();
  this.el.onclick=e=>{
   const target=e.target.closest('button');
   if(target?.hasAttribute('data-close'))return this.app.togglePanel('watchlist',false);
   if(target?.dataset.kind){this.options.kind=target.dataset.kind;return this.changed();}
   if(target?.dataset.filter){this.options.filter=target.dataset.filter;if(this.options.filter==='Most active'){this.options.sort='dayVolume';this.options.direction=-1;}return this.changed();}
   if(target?.dataset.sort){if(this.options.filter==='Most active')this.options.filter='All';const id=target.dataset.sort;this.options.direction=this.options.sort===id?-this.options.direction:id==='underlying'?1:-1;this.options.sort=id;return this.changed();}
   const row=e.target.closest('[data-id]');if(!row)return;
   if(target?.hasAttribute('data-star')){const pins=new Set(hub.pins);if(pins.has(row.dataset.id))pins.delete(row.dataset.id);else pins.add(row.dataset.id);hub.pin([...pins]);return;}
   this.app.openStock(row.dataset.id,e.shiftKey);
  };
  this.el.onkeydown=e=>{if(e.key==='Enter'&&e.target.classList.contains('wl-row')){e.preventDefault();this.app.openStock(e.target.dataset.id,e.shiftKey);}};
  this.off=hub.on('watch',()=>this.render());this.offSymbols=hub.on('symbols',()=>this.render());
  this.observer=new ResizeObserver(()=>this.renderRows());this.observer.observe(this.scroll);
  API('watchlist').then(rows=>{for(const row of rows)if(!hub.watchlist.has(row.id))hub.watchlist.set(row.id,row);this.render();}).catch(()=>{});
  this.render();
 }
 changed(){store.set('watchlistControls',this.options);this.scroll.scrollTop=0;this.render();}
 render(){
  const rows=[...hub.symbols.values()].filter(m=>m.kind==='EQ'||m.kind==='FUT').map(m=>({id:m.id,underlying:m.underlying,name:m.name,kind:m.kind,depthLevels:5,ltp:null,chgPct:null,dayVolume:null,dayDelta:null,...hub.watchlist.get(m.id)}));
  this.rows=watchlistRows(rows,{...this.options,pins:hub.pins});
  this.el.querySelector('.wl-count').textContent=this.rows.length;
  for(const b of this.el.querySelectorAll('[data-kind]')){b.classList.toggle('on',b.dataset.kind===this.options.kind);b.setAttribute('aria-pressed',b.dataset.kind===this.options.kind);}
  for(const b of this.el.querySelectorAll('[data-filter]'))b.classList.toggle('on',b.dataset.filter===this.options.filter);
  for(const b of this.el.querySelectorAll('[data-sort]')){b.classList.toggle('on',b.dataset.sort===this.options.sort);b.setAttribute('aria-sort',b.dataset.sort===this.options.sort?(this.options.direction===1?'ascending':'descending'):'none');}
  this.renderRows();
 }
 renderRows(){
  if(!this.rows)return;
  const start=Math.max(0,Math.floor(this.scroll.scrollTop/HEIGHT)-6),end=Math.min(this.rows.length,start+Math.ceil((this.scroll.clientHeight||300)/HEIGHT)+12),pins=new Set(hub.pins);
  this.space.style.height=this.rows.length*HEIGHT+'px';this.window.style.transform=`translateY(${start*HEIGHT}px)`;
  this.window.innerHTML=this.rows.slice(start,end).map(r=>{
   const m=hub.meta(r.id),stale=r.lastQuoteAgeMs==null||r.lastQuoteAgeMs>60000;
   return `<div class="wl-row wl-grid${r.id===this.app.active?.s.root?' selected':''}${stale?' stale':''}" role="row" tabindex="0" data-id="${escapeHTML(r.id)}" title="${escapeHTML(r.name||r.underlying)} · ${r.flowCoverage||'unavailable'} flow${stale?' · awaiting fresh quote':''}${r.chgReference==='broker_previous_session_close'?' · Chg % uses last available previous-session broker candle':''}"><button data-star aria-label="${pins.has(r.id)?'Unpin':'Pin'} ${escapeHTML(r.underlying)}" aria-pressed="${pins.has(r.id)}" class="wl-star${pins.has(r.id)?' on':''}">${pins.has(r.id)?'★':'☆'}</button><span class="wl-symbol">${escapeHTML(r.underlying)}</span><span>${fmtPrice(r.ltp,m?.decimals||2)}</span><span class="${r.chgPct>0?'up':r.chgPct<0?'down':''}">${r.chgPct==null?'—':(r.chgReference==='broker_previous_session_close'?'≈':r.chgPct>0?'+':'')+r.chgPct.toFixed(2)+'%'}</span><span>${fmtVol(r.dayVolume)}</span><span class="${r.dayDelta>0?'up':r.dayDelta<0?'down':''}">${r.dayDelta==null?'—':(r.dayDelta>0?'+':'')+fmtVol(r.dayDelta)}</span><span class="wl-depth" title="Depth: ${r.depthLevels||5}${(r.depthLevels||5)===5?' (quote)':''}">${r.depthLevels||5}</span></div>`;
  }).join('')||'<div class="wl-empty">No matching stocks</div>';
 }
 setRoot(root){this.root=root;this.renderRows();}
 destroy(){this.off?.();this.offSymbols?.();this.observer.disconnect();this.el.remove();}
}
