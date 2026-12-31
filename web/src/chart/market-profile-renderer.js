import { T, isLightTheme, font } from './theme.js';
import { resolveColor } from './theme-roles.js';
import { periodId } from '../indicators/lib/session.js';

function indexAt(bars,time) { let a=0,z=bars.length;while(a<z){const m=(a+z)>>1;if(bars[m].t<time)a=m+1;else z=m;}return a; }

export function profilePriceBounds(profiles, from, to) {
  let lo=Infinity,hi=-Infinity;
  const visible=(profiles||[]).filter(profile=>profile.end>from&&profile.start<to).sort((a,b)=>a.start-b.start);
  const profile=visible.at(-1);
  if(profile)for(const row of profile.rows||[]){lo=Math.min(lo,row.price-(profile.rowAnchor==='upper'?profile.step:profile.step/2));hi=Math.max(hi,row.price+(profile.rowAnchor==='upper'?0:profile.step/2));}
  return Number.isFinite(lo)?[lo,hi]:null;
}

export function fitTPOView(bars, symbol, plotWidth, sessions=2) {
  if(!bars.length||!(plotWidth>0))return null;
  let previous=null,seen=0,firstIndex=0;
  for(let i=bars.length-1;i>=0;i--){const day=periodId(bars[i].t,'session',symbol);if(day!==previous){previous=day;if(++seen>sessions){firstIndex=i+1;break;}}}
  return {firstIndex,spacing:Math.max(1,Math.min(420,plotWidth/(bars.length-firstIndex+5))),rightOffset:5};
}

export function tpoLetter(index) {
  if(index<26)return String.fromCharCode(65+index);
  if(index<52)return String.fromCharCode(97+index-26);
  let value=index-52,length=2,capacity=26**length;
  while(value>=capacity){value-=capacity;capacity=26**++length;}
  let text='';for(let i=0;i<length;i++){text=String.fromCharCode(65+value%26)+text;value=Math.floor(value/26);}return text;
}

function blockColor(letter, periods, inside, poc) {
  if(poc)return T.profilePoc;
  if(!inside)return T.vpSellOut;
  const ratio=Math.max(0,Math.min(1,(letter/Math.max(1,periods-1)-.33)/.67));
  const rgb=T.fpSell.map((v,i)=>Math.round(v+(T.fpBuy[i]-v)*ratio));
  return 'rgba('+rgb.join(',')+',.8)';
}

// Upper-closed price bins and a period-based stride belong only to the NSE MP.
// The CME renderer below keeps its original centred rows and session layout.
export function capturedMpVolumeRows(profile) {
  const source=profile.volumeProfile;if(!source?.rows?.length||!(source.tick>0))return [];
  const bins=new Map(),scale=1e8,step=Math.round(profile.step*scale);
  for(const [priceTick,sell,buy] of source.rows){
    if(![priceTick,sell,buy].every(Number.isFinite))continue;
    const price=Math.ceil(Math.round(priceTick*source.tick*scale)/step)*step/scale;
    const row=bins.get(price)||{price,sell:0,buy:0};row.sell+=sell;row.buy+=buy;bins.set(price,row);
  }
  return [...bins.values()].sort((a,b)=>a.price-b.price);
}
function drawNiftyMarketProfile(ch,ctx,p,profile,options,first,end) {
  const x=ch.xAt(first);
  const lastTime=profile.lastPeriodTime??profile.lastObserved;
  const lastX=ch.xAt(lastTime===undefined?end:Math.max(first,indexAt(ch.bars,lastTime)));
  const span=Math.max(ch.spacing,Math.abs(lastX-x)),width=span*(options.widthPct||75)/100;
  if(x>ch.plotW||x+span<0)return;
  const beside=options.volumeBeside && options.showSessionVolumeProfile && profile.volume?.length;
  const volumeWidth=beside?span*.25:width;
  const split=profile.expanded || options.display==='Split letters';
  const stride=beside ? Math.min(width,span*.72)/Math.max(1,profile.periodCount)
    : width/Math.max(1,(profile.periodCount||profile.brackets)-1);
  const bounds=price=>{const a=ch.y(p,price),b=ch.y(p,price-profile.step);return {y:Math.min(a,b),h:Math.max(.5,Math.abs(b-a))};};
  ctx.save();ctx.beginPath();ctx.rect(x,p.top,Math.max(span,stride),p.h);ctx.clip();
  if(options.showVA && Number.isFinite(profile.poc)){ctx.fillStyle=T.neutralCell;const top=ch.y(p,profile.vah),bottom=ch.y(p,profile.val);ctx.fillRect(x,Math.min(top,bottom),span,Math.abs(bottom-top));}
  // These quantities are exclusively recorded session flow, never OHLCV volume.
  const volumeRows=options.showSessionVolumeProfile===false?[]:profile.volume ?? capturedMpVolumeRows(profile);
  let maxVolume=0;for(const row of volumeRows)maxVolume=Math.max(maxVolume,row.sell+row.buy);
  for(const row of volumeRows){if(!(maxVolume>0))break;const {y,h}=bounds(row.price),total=row.sell+row.buy,w=volumeWidth*total/maxVolume,right=x+span;
    ctx.fillStyle=T.vpSellOut;ctx.fillRect(right-w,y,w,h);
    ctx.fillStyle=T.vpBuyOut;ctx.fillRect(right-w,y,w*(total?row.buy/total:0),h);
  }
  if(maxVolume>0){
    const total=volumeRows.reduce((n,r)=>n+r.sell+r.buy,0),poc=volumeRows.findIndex(r=>r.sell+r.buy===maxVolume);
    let lo=poc,hi=poc,sum=maxVolume;
    while(sum<total*(options.va||70)/100&&(lo>0||hi<volumeRows.length-1)){
      const down=lo>0?volumeRows[lo-1].sell+volumeRows[lo-1].buy:-1,up=hi<volumeRows.length-1?volumeRows[hi+1].sell+volumeRows[hi+1].buy:-1;
      if(down>=up)sum+=volumeRows[--lo].sell+volumeRows[lo].buy;else sum+=volumeRows[++hi].sell+volumeRows[hi].buy;
    }
    ctx.strokeStyle=T.vpBuyPoc;ctx.lineWidth=1;
    for(const price of [volumeRows[lo].price-profile.step,volumeRows[hi].price]){const y=ch.y(p,price);ctx.beginPath();ctx.moveTo(x+span-volumeWidth,y);ctx.lineTo(x+span,y);ctx.stroke();}
    const y=ch.y(p,volumeRows[poc].price-profile.step/2);ctx.strokeStyle=T.text;ctx.beginPath();ctx.moveTo(x+span-volumeWidth,y);ctx.lineTo(x+span,y);ctx.stroke();
  }
  for(const row of profile.rows){const {y,h}=bounds(row.price);if(y+h<p.top||y>p.top+p.h)continue;
    const inside=row.price>profile.val&&row.price<=profile.vah,poc=options.showPoc!==false&&row.price===profile.poc;
    const color=poc?T.profilePoc:inside?T.vpBuyPoc:T.vpSell;
    for(let i=0;i<row.letters.length;i++){const left=x+(split?row.letters[i]:i)*stride,readable=h>6&&stride>6;
      if(options.display!=='Letters only'||!readable){ctx.fillStyle=color;ctx.fillRect(left,y,stride,h);}
      if(readable){ctx.font=font(Math.min(options.fontSize||8,h*.8,stride*.85),700);ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=options.display==='Letters only'?color:(isLightTheme()?(poc?T.bg:T.profileText):T.tagText);ctx.fillText(row.texts?.[i]??tpoLetter(row.letters[i]),left+stride/2,y+h/2,stride);}
    }
    if(options.showSingles&&profile.singlePrints?.includes(row.price)){ctx.fillStyle=T.lvn;ctx.fillRect(x,y,2,h);}
  }
  const level=(value,label,drawLine=true,drawLabel=true)=>{const y=ch.y(p,value);if(!Number.isFinite(y))return;ctx.strokeStyle=T.text2;ctx.fillStyle=T.text2;ctx.lineWidth=1;
    if(drawLine){ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+span,y);ctx.stroke();}
    if(drawLabel){const labelText=`${label} ${value.toFixed(ch.decimals??2)}`;ctx.font=font(9);ctx.textAlign='left';ctx.textBaseline='middle';ctx.save();ctx.lineJoin='round';ctx.lineWidth=3;ctx.strokeStyle=T.bg;ctx.strokeText(labelText,x+4,y-5);ctx.restore();ctx.fillText(labelText,x+4,y-5);}
  };
  if(Number.isFinite(profile.poc) && (options.showVALines||options.showVALabels)){level(profile.vah,'VAH',!!options.showVALines,!!options.showVALabels);level(profile.val,'VAL',!!options.showVALines,!!options.showVALabels);}
  if(options.showPocLabel && Number.isFinite(profile.poc))level(profile.poc,'POC',false,true);
  if(options.showIB&&Number.isFinite(profile.ibHigh)&&Number.isFinite(profile.ibLow)){ctx.strokeStyle=T.text;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(x,ch.y(p,profile.ibHigh));ctx.lineTo(x,ch.y(p,profile.ibLow));ctx.stroke();}
  if(options.showPoor){if(profile.poorHigh)level(profile.rows.at(-1).price,'Poor high',false,true);if(profile.poorLow)level(profile.rows[0].price-profile.step,'Poor low',false,true);}
  ctx.restore();
  drawDetails(ch,ctx,p,profile,options,x,span);
}

export function drawMarketProfiles(ch,ctx,p,result,a,b) {
  attachProfileMenu(ch,p);
  const options=result.profileOptions||{},compact=options.layout==='Compact overlay';
  for(const profile of result.profiles||[]) {
    const first=indexAt(ch.bars,profile.start),end=indexAt(ch.bars,profile.end),last=end-1;
    if(last<a||first>b||!profile.rows.length)continue;
    if(profile.renderMode==='nifty-mp'){drawNiftyMarketProfile(ch,ctx,p,profile,options,first,end);continue;}
    const x=result.profileComposite?ch.plotW-ch.plotW*(options.widthPct||24)/100-6:ch.xAt(first);
    const span=Math.max(ch.spacing,Math.abs(ch.xAt(end)-ch.xAt(first)));
    const fullWidth=compact?Math.min(span*.95,ch.plotW*(options.widthPct||24)/100):span*.95;
    if(x+fullWidth<0||x>ch.plotW)continue;
    const volume=options.showSessionVolumeProfile && profile.volume?.length;
    const width=volume?fullWidth*.72:fullWidth;
    if (volume) {
      const max=profile.volume.reduce((v,r)=>Math.max(v,r.count),0);
      for (const r of profile.volume) {
        const top=ch.y(p,r.price+profile.step/2), bottom=ch.y(p,r.price-profile.step/2);
        if (bottom<p.top || top>p.top+p.h) continue;
        const unit=fullWidth*.25/max, left=x+fullWidth-r.count*unit;
        ctx.fillStyle=T.vpSell; ctx.fillRect(left,top,r.sell*unit,bottom-top);
        ctx.fillStyle=T.vpBuy; ctx.fillRect(left+r.sell*unit,top,r.buy*unit,bottom-top);
      }
    }
    let maxCount=1,maxLetter=0;
    for(const row of profile.rows){maxCount=Math.max(maxCount,row.count);for(const letter of row.letters)maxLetter=Math.max(maxLetter,letter);}
    const split=profile.expanded || options.display==='Split letters',columns=split?maxLetter+1:maxCount,gap=Math.min(.5,width/columns*.15);
    const cellWidth=Math.max(.001,Math.min(14*ch.spacing,(width-gap*(columns-1))/columns)),stride=cellWidth+gap;
    const lettersOnly=options.display==='Letters only',drawLetters=options.display!=='Blocks';
    const periods=Math.ceil((profile.end-profile.start)/((options.bracket||30)*60000));
    ctx.save();ctx.beginPath();ctx.rect(x,p.top,width,p.h);ctx.clip();ctx.globalAlpha=1;
    for(const row of profile.rows) {
      const top=ch.y(p,row.price+profile.step/2),bottom=ch.y(p,row.price-profile.step/2),height=Math.max(1,Math.abs(bottom-top)-gap),y=Math.min(top,bottom)+gap/2;
      if(y+height<p.top||y>p.top+p.h)continue;
      const inside=row.price>=profile.val&&row.price<=profile.vah,poc=row.price===profile.poc;
      const textSize=Math.floor(Math.min(height*.6,cellWidth*.8));
      const readable=drawLetters&&height>8&&cellWidth>6&&textSize>=5;
      for(let i=0;i<row.letters.length;i++){
        const letter=row.letters[i],left=x+(split?letter:i)*stride,color=blockColor(letter,periods,inside,poc);
        if(!lettersOnly||!readable){ctx.fillStyle=color;ctx.fillRect(left,y,Math.max(1,cellWidth),height);}
        if(readable){ctx.font=font(textSize,700);ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=lettersOnly?color:(isLightTheme()?(poc?T.bg:T.profileText):T.tagText);ctx.fillText(tpoLetter(letter),left+cellWidth/2,y+height/2,cellWidth);}
      }
      if(options.showSingles&&profile.singlePrints.includes(row.price)){ctx.fillStyle=T.lvn;ctx.fillRect(x,y,2,height);}
    }
    ctx.restore();ctx.textAlign='left';ctx.textBaseline='middle';
    const level=(price,label,color,boundary=price,dash=[])=>{if(!Number.isFinite(price))return;const y=ch.y(p,boundary);if(y<p.top||y>p.top+p.h)return;const pocCount=profile.rows.find(row=>row.price===profile.poc)?.letters.length||0,from=label==='POC'?x+Math.min(width,pocCount*stride-gap):x;if(from<x+width-.01){ctx.strokeStyle=color;ctx.lineWidth=label==='POC'?1.5:1;ctx.setLineDash(dash);ctx.beginPath();ctx.moveTo(from,y);ctx.lineTo(x+width,y);ctx.stroke();ctx.setLineDash([]);}const labelText=`${label} ${price.toFixed(ch.decimals??2)}`,lx=x>95?x-5:Math.max(4,x+4);ctx.fillStyle=color;ctx.font=font(10);ctx.textAlign=x>95?'right':'left';ctx.save();ctx.lineJoin='round';ctx.lineWidth=3;ctx.strokeStyle=T.bg;ctx.strokeText(labelText,lx,y-5);ctx.restore();ctx.fillText(labelText,lx,y-5);};
    if(options.showVA && Number.isFinite(profile.poc)){level(profile.poc,'POC',T.text);level(profile.vah,'VAH',T.text2,profile.vah+profile.step/2,[3,3]);level(profile.val,'VAL',T.text2,profile.val-profile.step/2,[3,3]);}
    if(options.showIB&&Number.isFinite(profile.ibHigh)&&Number.isFinite(profile.ibLow)){ctx.strokeStyle=T.text;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(x,ch.y(p,profile.ibHigh));ctx.lineTo(x,ch.y(p,profile.ibLow));ctx.stroke();}
    if(options.showPoor){if(profile.poorHigh)level(profile.rows.at(-1).price,'Poor high',T.drawing);if(profile.poorLow)level(profile.rows[0].price,'Poor low',T.drawing);}
    drawDetails(ch,ctx,p,profile,options,x,fullWidth);
    ctx.textAlign='left';
  }
}

export function drawOptionsProfile(ch,ctx,p,result) {
  const data=result.optionsProfile;if(!data?.rows?.length)return;
  const width=ch.plotW*.22,axis=ch.plotW-width/2-8;
  let max=1;for(const row of data.rows)max=Math.max(max,Math.abs(row.value));
  ctx.font=font(10);ctx.textBaseline='middle';
  for(const row of data.rows){const y=ch.y(p,row.strike);if(y<p.top||y>p.top+p.h)continue;const w=width/2*row.value/max;ctx.fillStyle=resolveColor(row.value>=0?'theme:line7/65':'theme:line1/65');ctx.fillRect(Math.min(axis,axis+w),y-2,Math.max(1,Math.abs(w)),4);}
  for(const [label,price]of Object.entries(data.levels||{})){if(!Number.isFinite(price))continue;const y=ch.y(p,price);if(y<p.top||y>p.top+p.h)continue;ctx.strokeStyle=resolveColor('theme:line2');ctx.setLineDash([3,3]);ctx.beginPath();ctx.moveTo(axis-width/2,y);ctx.lineTo(ch.plotW,y);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle=T.text;ctx.fillText(label,axis-width/2,y-7);}
}

function drawDetails(ch,ctx,p,d,o,x,width) {
  if (!d.developing || width<=0) return;
  ctx.save();
  const left=Math.max(0,x), right=Math.min(ch.plotW,x+width);
  ctx.beginPath(); ctx.rect(left,p.top,right-left,p.h); ctx.clip();
  ctx.font=font(10,600); ctx.textBaseline='middle'; ctx.textAlign='right';
  const fmt=v=>Number.isFinite(v)?v.toFixed(ch.decimals??2):'—';
  const labels=new Map();
  function mark(price,label,color=T.text2,full=false) {
    if (!Number.isFinite(price)) return;
    const y=ch.y(p,price);
    if (y<p.top || y>p.top+p.h) return;
    ctx.fillStyle=color;
    ctx.fillRect(full?left:right-12,y,full?right-left:12,1);
    const key=Math.round(y/12);
    if (!labels.has(key)) labels.set(key,{y,color,names:[]});
    labels.get(key).names.push(label);
  }
  if (o.showTails) {
    for (const [tail,name] of [[d.buyingTail,'Buying tail'],[d.sellingTail,'Selling tail']]) {
      if (!tail) continue;
      const top=ch.y(p,tail.high),bottom=ch.y(p,tail.low);
      ctx.fillStyle=T.accent; ctx.fillRect(x+3,top,3,bottom-top);
      mark((tail.high+tail.low)/2,name,T.accent);
    }
  }
  if (o.showNodes) {
    for (const v of d.peaks) mark(v,'Peak',T.text);
    for (const v of d.valleys) mark(v,'Valley',T.lvn);
  }
  if (o.showPrior && d.prior) {
    for (const k of ['high','low','poc','vah','val']) mark(d.prior[k],'Prev '+k.toUpperCase(),T.axisMajor,true);
  }
  if (o.showNaked) for (const v of d.naked) mark(v,'Naked '+fmt(v),T.lvn,true);
  if (o.showRanges) {
    for (const [range,label] of [[d.opening,'OR'],[d.closing,'CR']]) {
      mark(range?.high,label+' H',T.accent,true); mark(range?.low,label+' L',T.accent,true);
    }
  }
  if (o.showExtensions && d.ib) {
    const size=d.ib.high-d.ib.low;
    for (const n of [1,2]) {
      mark(d.ib.high+n*size,'IB +'+n,T.drawing,true);
      mark(d.ib.low-n*size,'IB −'+n,T.drawing,true);
    }
  }
  if (o.showDeveloping && d.developing.length) {
    for (const k of ['vah','val','poc']) {
      ctx.strokeStyle=k==='poc'?T.accent:T.drawing; ctx.lineWidth=1.5; ctx.beginPath();
      let prev;
      for (const point of d.developing) {
        const px=ch.xAt(indexAt(ch.bars,point.t)), y=ch.y(p,point[k]);
        if (prev!==undefined) {ctx.lineTo(px,prev);ctx.lineTo(px,y);}
        else ctx.moveTo(px,y);
        prev=y;
      }
      ctx.stroke();
    }
  }
  for (const {y,color,names} of labels.values()) {
    const text=names.join(' · '), w=Math.min(right-left,ctx.measureText(text).width+8);
    ctx.fillStyle=T.tableLabel; ctx.fillRect(right-w,y-6,w,12);
    ctx.fillStyle=color; ctx.fillText(text,right-3,y,w-5);
  }
  const lines=[];
  if (d.partialPeriod) lines.push('Partial calendar history');
  if ((o.showSessionVolumeProfile || o.vaBasis==='Volume') && !d.volume.length) lines.push('Captured volume unavailable');
  if (o.showDeveloping && o.vaBasis==='Volume' && d.developing.length<d.brackets)
    lines.push('Developing VA needs minute footprints');
  if (o.showStats) {
    lines.push(d.sessionCount+' session(s) · '+d.brackets+' brackets · '+d.total+' TPOs',
      'H '+fmt(d.high)+'   L '+fmt(d.low)+'   Step '+fmt(d.step),
      'POC '+fmt(d.poc)+'   VA '+fmt(d.val)+' – '+fmt(d.vah));
    if (d.volume.length) lines.push('Volume '+d.volume.reduce((n,r)=>n+r.count,0)+(d.sideEstimate?' · side estimate':''));
  }
  if (o.showTypes && d.openType) lines.push(d.openType+' · estimate');
  if (o.showTypes && d.dayType) lines.push(d.dayType+' · estimate');
  if (o.showFraming && d.framing) lines.push('One-time framing · '+d.framing);
  if (o.showExtension && d.extension) lines.push('Range extension ↑ '+fmt(d.extension.up)+'  ↓ '+fmt(d.extension.down));
  if (lines.length && right-left>40) {
    const w=Math.min(right-left-6,Math.max(...lines.map(l=>ctx.measureText(l).width))+18);
    ctx.fillStyle=T.tableLabel; ctx.fillRect(left+3,p.top+5,w,lines.length*15+10);
    ctx.textAlign='left'; ctx.fillStyle=T.text;
    lines.forEach((l,i)=>ctx.fillText(l,left+10,p.top+17+15*i,w-14));
  }
  ctx.restore();
}

const panes=new WeakMap();
function attachProfileMenu(ch,pane) {
  const canvas=ch.over;
  if (!canvas || !ch.inds) return;
  const installed=panes.has(canvas);
  panes.set(canvas,pane);
  if (installed) return;
  canvas.addEventListener('contextmenu',event=>{
    const p=panes.get(canvas), rect=canvas.getBoundingClientRect();
    const x=event.clientX-rect.left, y=event.clientY-rect.top;
    if (x<0 || x>ch.plotW || y<p.top || y>p.top+p.h) return;
    const t=ch.bars[Math.round(ch.idxAtX(x))]?.t;
    for (const ind of ch.inds.list) {
      const profiles=ind.result?.profiles;
      if (!profiles || !ch.inds.shown(ind)) continue;
      const i=profiles.findIndex(d=>t>=d.start && t<d.end);
      if (i<0) continue;
      event.preventDefault(); event.stopImmediatePropagation();
      const d=profiles[i], o=ind.inputs;
      const popup=document.createElement('div');
      popup.popover='auto';
      Object.assign(popup.style,{position:'fixed',inset:'auto',margin:'0',padding:'5px',
        background:T.tooltip,border:'1px solid '+T.border,borderRadius:'6px'});
      const save=inputs=>{
        popup.hidePopover();
        ch.inds.setSettings(ind.uid,{inputs,own:ind.own,tfs:ind.tfs});
      };
      function action(text,enabled,patch) {
        const b=document.createElement('button');
        b.type='button'; b.textContent=text; b.disabled=!enabled;
        Object.assign(b.style,{display:'block',width:'100%',textAlign:'left',font:font(12),
          color:enabled?T.text:T.axisDim,background:T.tooltip,border:'none',padding:'7px'});
        b.onclick=()=>save(patch);
        popup.append(b);
      }
      const without=(key,time)=>(o[key]||[]).filter(v=>v!==time);
      const add=(key,time)=>[...without(key,time),time];
      const split=d.splits.findLast(v=>v<=t) ?? d.splits[0];
      action('Merge with previous',i>0,{merges:add('merges',d.start),splits:without('splits',d.start)});
      action('Split at bracket',split!=null,{splits:add('splits',split),merges:without('merges',split)});
      action(d.expanded?'Collapse letters':'Expand letters',true,{expanded:d.expanded?without('expanded',d.start):add('expanded',d.start)});
      const reason=ind.result.volumeReason;
      action(o.showSessionVolumeProfile?'Hide captured volume':reason || 'Show captured volume',
        o.showSessionVolumeProfile || !reason,{showSessionVolumeProfile:!o.showSessionVolumeProfile});
      action('Reset profile edits',true,{merges:[],splits:[],expanded:[]});
      popup.addEventListener('toggle',e=>{if (e.newState==='closed') popup.remove();});
      canvas.parentElement.append(popup); popup.showPopover();
      popup.style.left=Math.max(0,Math.min(event.clientX,innerWidth-popup.offsetWidth))+'px';
      popup.style.top=Math.max(0,Math.min(event.clientY,innerHeight-popup.offsetHeight))+'px';
      popup.querySelector('button:enabled').focus();
      return;
    }
  },true);
}
