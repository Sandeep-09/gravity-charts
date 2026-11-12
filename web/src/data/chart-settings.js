import { isStockId } from './watchlist.js';

// Settings belong to a chart slot. Symbols select market data, never a preset.
export const createChartSettings = (defaults, overrides = {}) => structuredClone({...defaults,...overrides});
export function shouldApplyDeepLink(state, requested) {
  const workspace=state.workspaces?.[state.ws||0],chart=workspace?.charts?.[workspace.active||0];
  return !!requested && requested!==chart?.root;
}
export function chartSettingsUrl(href, symbol) {
  const url=new URL(href);url.searchParams.set('symbol',symbol);return url.pathname+url.search+url.hash;
}
export function switchChartSymbol(settings, root) {
  if(settings.root===root)return false;
  settings.root=root;settings.stockAutoRowPending=false;
  if(isStockId(root))settings.stockDefaultsApplied=true;
  return true;
}
export function migrateChartSettings(state) {
  if(state.chartSettingsVersion>=1)return state;
  for(const workspace of state.workspaces||[])for(const chart of workspace.charts||[]){
    delete chart.symbolPresets;
    const legacyMinimum=state.bigMin?.[chart.root];
    if(Number.isFinite(legacyMinimum)&&legacyMinimum>0&&chart.studyInputs?.bubbles?.min==null)chart.studyInputs={...chart.studyInputs,bubbles:{...chart.studyInputs?.bubbles,min:legacyMinimum}};
    if(isStockId(chart.root))chart.stockDefaultsApplied=true;
  }
  state.chartSettingsVersion=1;return state;
}

export class LayoutAutosave {
  constructor({read,write,delay=300,onError=()=>{},schedule=(fn,ms)=>setTimeout(fn,ms),cancel=id=>clearTimeout(id)}) {
    Object.assign(this,{read,write,delay,onError,schedule,cancel});this.timer=null;this.pending=false;this.closed=false;
  }
  save() {
    if(this.closed)return;
    this.pending=true;if(this.timer!==null)this.cancel(this.timer);
    this.timer=this.schedule(()=>this.flush(),this.delay);
  }
  flush() {
    if(this.timer!==null){this.cancel(this.timer);this.timer=null;}
    if(this.closed||!this.pending)return true;
    try { if(this.write(this.read())===false)throw new Error('Layout storage unavailable');this.pending=false;return true; }
    catch(error){this.onError(error);return false;}
  }
  close() { if(this.closed)return;this.flush();this.closed=true; }
}
