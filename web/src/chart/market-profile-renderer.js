import { T, isLightTheme, font } from './theme.js';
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
  if(!inside)return 'rgba(128,128,128,.32)';
  const ratio=Math.max(0,Math.min(1,(letter/Math.max(1,periods-1)-.33)/.67));
  const red=Math.round(206+11*ratio),green=Math.round(206-87*ratio),blue=Math.round(206-119*ratio);
  return `rgba(${red},${green},${blue},.8)`;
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
  const stride=width/Math.max(1,(profile.periodCount||profile.brackets)-1),split=options.display==='Split letters';
  const bounds=price=>{const a=ch.y(p,price),b=ch.y(p,price-profile.step);return {y:Math.min(a,b),h:Math.max(.5,Math.abs(b-a))};};
  ctx.save();ctx.beginPath();ctx.rect(x,p.top,Math.max(span,stride),p.h);ctx.clip();
  if(options.showVA){ctx.fillStyle='rgba(217,119,87,.055)';const top=ch.y(p,profile.vah),bottom=ch.y(p,profile.val);ctx.fillRect(x,Math.min(top,bottom),span,Math.abs(bottom-top));}
  // These quantities are exclusively recorded session flow, never OHLCV volume.
  const volumeRows=options.showSessionVolumeProfile===false?[]:capturedMpVolumeRows(profile);
  let maxVolume=0;for(const row of volumeRows)maxVolume=Math.max(maxVolume,row.sell+row.buy);
  for(const row of volumeRows){if(!(maxVolume>0))break;const {y,h}=bounds(row.price),total=row.sell+row.buy,w=width*total/maxVolume,right=x+span;
    ctx.fillStyle='rgba(151,160,169,.22)';ctx.fillRect(right-w,y,w,h);
    ctx.fillStyle='rgba(217,119,87,.24)';ctx.fillRect(right-w,y,w*(total?row.buy/total:0),h);
  }
  if(maxVolume>0){
    const total=volumeRows.reduce((n,r)=>n+r.sell+r.buy,0),poc=volumeRows.findIndex(r=>r.sell+r.buy===maxVolume);
    let lo=poc,hi=poc,sum=maxVolume;
    while(sum<total*.7&&(lo>0||hi<volumeRows.length-1)){
      const down=lo>0?volumeRows[lo-1].sell+volumeRows[lo-1].buy:-1,up=hi<volumeRows.length-1?volumeRows[hi+1].sell+volumeRows[hi+1].buy:-1;
      if(down>=up)sum+=volumeRows[--lo].sell+volumeRows[lo].buy;else sum+=volumeRows[++hi].sell+volumeRows[hi].buy;
    }
    ctx.strokeStyle='rgba(217,119,87,.7)';ctx.lineWidth=1;
    for(const price of [volumeRows[lo].price-profile.step,volumeRows[hi].price]){const y=ch.y(p,price);ctx.beginPath();ctx.moveTo(x+span-width,y);ctx.lineTo(x+span,y);ctx.stroke();}
    const y=ch.y(p,volumeRows[poc].price-profile.step/2);ctx.strokeStyle=T.text;ctx.beginPath();ctx.moveTo(x+span-width,y);ctx.lineTo(x+span,y);ctx.stroke();
  }
  for(const row of profile.rows){const {y,h}=bounds(row.price);if(y+h<p.top||y>p.top+p.h)continue;
    const inside=row.price>profile.val&&row.price<=profile.vah,poc=options.showPoc!==false&&row.price===profile.poc;
    const color=poc?T.profilePoc:inside?'rgba(217,119,87,.8)':'rgba(128,128,128,.45)';
    for(let i=0;i<row.letters.length;i++){const left=x+(split?row.letters[i]:i)*stride,readable=h>6&&stride>6;
      if(options.display!=='Letters only'||!readable){ctx.fillStyle=color;ctx.fillRect(left,y,stride,h);}
      if(readable){ctx.font=font(Math.min(options.fontSize||8,h*.8,stride*.85),700);ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=options.display==='Letters only'?color:(poc&&isLightTheme()?T.bg:'#121214');ctx.fillText(row.texts?.[i]??tpoLetter(row.letters[i]),left+stride/2,y+h/2,stride);}
    }
    if(options.showSingles&&profile.singlePrints?.includes(row.price)){ctx.fillStyle='rgba(214,164,92,.65)';ctx.fillRect(x,y,2,h);}
  }
  const level=(value,label,drawLine=true,drawLabel=true)=>{const y=ch.y(p,value);if(!Number.isFinite(y))return;ctx.strokeStyle=T.text2;ctx.fillStyle=T.text2;ctx.lineWidth=1;
    if(drawLine){ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+span,y);ctx.stroke();}
    if(drawLabel){ctx.font=font(9);ctx.textAlign='left';ctx.fillText(`${label} ${value.toFixed(ch.decimals??2)}`,x+4,y-5);}
  };
  if(options.showVALines||options.showVALabels){level(profile.vah,'VAH',!!options.showVALines,!!options.showVALabels);level(profile.val,'VAL',!!options.showVALines,!!options.showVALabels);}
  if(options.showPocLabel)level(profile.poc,'POC',false,true);
  if(options.showIB&&Number.isFinite(profile.ibHigh)&&Number.isFinite(profile.ibLow)){ctx.strokeStyle=T.text;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(x,ch.y(p,profile.ibHigh));ctx.lineTo(x,ch.y(p,profile.ibLow));ctx.stroke();}
  if(options.showPoor){if(profile.poorHigh)level(profile.rows.at(-1).price,'Poor high',false,true);if(profile.poorLow)level(profile.rows[0].price-profile.step,'Poor low',false,true);}
  ctx.restore();
}

export function drawMarketProfiles(ch,ctx,p,result,a,b) {
  const options=result.profileOptions||{},compact=options.layout==='Compact overlay';
  for(const profile of result.profiles||[]) {
    const first=indexAt(ch.bars,profile.start),end=indexAt(ch.bars,profile.end),last=end-1;
    if(last<a||first>b||!profile.rows.length)continue;
    if(profile.renderMode==='nifty-mp'){drawNiftyMarketProfile(ch,ctx,p,profile,options,first,end);continue;}
    const x=result.profileComposite?ch.plotW-ch.plotW*(options.widthPct||24)/100-6:ch.xAt(first);
    const span=Math.max(ch.spacing,Math.abs(ch.xAt(end)-ch.xAt(first)));
    const width=compact?Math.min(span*.95,ch.plotW*(options.widthPct||24)/100):span*.95;
    if(x+width<0||x>ch.plotW)continue;
    let maxCount=1,maxLetter=0;
    for(const row of profile.rows){maxCount=Math.max(maxCount,row.count);for(const letter of row.letters)maxLetter=Math.max(maxLetter,letter);}
    const split=options.display==='Split letters',columns=split?maxLetter+1:maxCount,gap=.5;
    const cellWidth=Math.max(.1,Math.min(14*ch.spacing,(width-gap*(columns-1))/columns)),stride=cellWidth+gap;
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
        if(readable){ctx.font=font(textSize,700);ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=lettersOnly?color:(poc&&isLightTheme()?T.bg:'#121214');ctx.fillText(tpoLetter(letter),left+cellWidth/2,y+height/2,cellWidth);}
      }
      if(options.showSingles&&profile.singlePrints.includes(row.price)){ctx.fillStyle='rgba(214,164,92,.45)';ctx.fillRect(x,y,2,height);}
    }
    ctx.restore();ctx.textAlign='left';ctx.textBaseline='middle';
    const level=(price,label,color,boundary=price,dash=[])=>{if(!Number.isFinite(price))return;const y=ch.y(p,boundary);if(y<p.top||y>p.top+p.h)return;const pocCount=profile.rows.find(row=>row.price===profile.poc)?.letters.length||0,from=label==='POC'?x+Math.min(width,pocCount*stride-gap):x;if(from<x+width-.01){ctx.strokeStyle=color;ctx.lineWidth=label==='POC'?1.5:1;ctx.setLineDash(dash);ctx.beginPath();ctx.moveTo(from,y);ctx.lineTo(x+width,y);ctx.stroke();ctx.setLineDash([]);}ctx.fillStyle=color;ctx.font=font(10);ctx.textAlign=x>95?'right':'left';ctx.fillText(`${label} ${price.toFixed(ch.decimals??2)}`,x>95?x-5:Math.max(4,x+4),y-5);};
    if(options.showVA){level(profile.poc,'POC',T.text);level(profile.vah,'VAH',T.text2,profile.vah+profile.step/2,[3,3]);level(profile.val,'VAL',T.text2,profile.val-profile.step/2,[3,3]);}
    if(options.showIB&&Number.isFinite(profile.ibHigh)&&Number.isFinite(profile.ibLow)){ctx.strokeStyle=T.text;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(x,ch.y(p,profile.ibHigh));ctx.lineTo(x,ch.y(p,profile.ibLow));ctx.stroke();}
    if(options.showPoor){if(profile.poorHigh)level(profile.rows.at(-1).price,'Poor high','#bb9af7');if(profile.poorLow)level(profile.rows[0].price,'Poor low','#bb9af7');}
    ctx.textAlign='left';
  }
}

export function drawOptionsProfile(ch,ctx,p,result) {
  const data=result.optionsProfile;if(!data?.rows?.length)return;
  const width=ch.plotW*.22,axis=ch.plotW-width/2-8;
  let max=1;for(const row of data.rows)max=Math.max(max,Math.abs(row.value));
  ctx.font=font(10);ctx.textBaseline='middle';
  for(const row of data.rows){const y=ch.y(p,row.strike);if(y<p.top||y>p.top+p.h)continue;const w=width/2*row.value/max;ctx.fillStyle=row.value>=0?'rgba(217,119,87,.65)':'rgba(122,162,247,.65)';ctx.fillRect(Math.min(axis,axis+w),y-2,Math.max(1,Math.abs(w)),4);}
  for(const [label,price]of Object.entries(data.levels||{})){if(!Number.isFinite(price))continue;const y=ch.y(p,price);if(y<p.top||y>p.top+p.h)continue;ctx.strokeStyle='#d6a45c';ctx.setLineDash([3,3]);ctx.beginPath();ctx.moveTo(axis-width/2,y);ctx.lineTo(ch.plotW,y);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle=T.text;ctx.fillText(label,axis-width/2,y-7);}
}
