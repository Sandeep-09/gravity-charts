// Real Chromium pointer/keyboard integration checks. Fixtures never invoke a paid model.
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { AgentRunner } from '../agent/runner.js';
import { createAgentServer } from '../agent/server.js';

const dir = mkdtempSync(join(tmpdir(), 'gravity-browser-')), children = [], failures = [];
const sleep = ms => new Promise(r=>setTimeout(r,ms));
async function waitFor(fn, message, timeout=15000) { const start=Date.now();let error;while(Date.now()-start<timeout){try{const result=await fn();if(result)return result;}catch(e){error=e;}await sleep(100);}throw new Error(message+(error?' ('+error.message+')':'')); }
async function port() {const s=http.createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const p=s.address().port;await new Promise(r=>s.close(r));return p;}
function child(command,args,env={}) {const p=spawn(command,args,{env:{...process.env,...env},stdio:['ignore','pipe','pipe']});p.stderrTail='';p.stderr.on('data',c=>{p.stderrTail=(p.stderrTail+c.toString()).slice(-6000);if(process.env.GC_BROWSER_VERBOSE)process.stderr.write(c);});p.on('error',error=>{p.startupError=error.message;});children.push(p);return p;}
const rectangle={schemaVersion:1,id:'browser_zone',name:'Browser zone',kind:'drawing',base:'rect',style:{color:'#2563eb',fill:'#2563eb',fillAlpha:.12,width:2},extendRight:true};
const average={schemaVersion:1,id:'browser_ema',name:'Browser EMA',kind:'indicator',position:'overlay',inputs:[{name:'period',label:'Period',type:'number',default:20,min:1,max:200}],plots:[{id:'ema',title:'EMA',type:'line',color:'#2563eb',expression:{op:'ema',source:{op:'field',name:'close'},period:{op:'input',name:'period'}}}]};
const runner=new AgentRunner({dataDir:join(dir,'jobs'),makeInvocation:()=>({command:process.execPath,args:[],env:{}}),execute:async({prompt})=>{await sleep(100);const request=prompt.split('USER REQUEST (JSON string):').at(-1);return {stdout:JSON.stringify(/EMA/i.test(request)?average:rectangle)};}});
runner.providers=()=>[{id:'codex',name:'Codex fixture',available:true,sourceAvailable:false}];
const token=randomBytes(24).toString('hex'),service=createAgentServer({token,runner});
let ws, seq=0;const pending=new Map();
const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
async function evaluate(expression){const result=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;}
async function mouse(type,x,y,extra={}){await send('Input.dispatchMouseEvent',{type,x,y,button:type==='mouseMoved'?'none':'left',clickCount:type==='mouseMoved'?0:1,...extra});}
async function drag(a,b){await mouse('mouseMoved',...a);await mouse('mousePressed',...a,{buttons:1});await mouse('mouseMoved',...b,{button:'left',buttons:1});await mouse('mouseReleased',...b,{buttons:0});await sleep(100);}
async function click(selector){await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);await sleep(100);}
async function chartReady(){return waitFor(()=>evaluate('!!(window.gravity?.active?.bars.length > 50)'), 'Chart did not load');}
async function check(name,fn){await fn();console.log('PASS '+name);}
try {
  service.server.listen(0,'127.0.0.1');await once(service.server,'listening');
  const agentPort=service.server.address().port,marketPort=await port(),previewPort=await port(),cdpPort=await port();
  child(process.execPath,['web/dev/mock-server.mjs'],{PORT:String(marketPort),DAYS:'0.3'});
  await waitFor(async()=>{const r=await fetch(`http://127.0.0.1:${marketPort}/api/symbols`);return r.ok;},'Fixture market did not start');
  child(process.execPath,['scripts/preview.mjs'],{GC_PREVIEW_PORT:String(previewPort),GC_PREVIEW_MARKET_PORT:String(marketPort),GC_AGENT_PORT:String(agentPort),GC_AGENT_TOKEN:token});
  await waitFor(async()=>{const r=await fetch(`http://127.0.0.1:${previewPort}/`);return r.ok;},'Preview did not start');
  const chrome=process.env.CHROME_BIN||(process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'google-chrome');
  const browser=child(chrome,['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${cdpPort}`,`--user-data-dir=${join(dir,'chrome')}`,'--no-first-run','--no-default-browser-check','--disable-dev-shm-usage','about:blank']);
  let target;
  try { target=await waitFor(async()=>{const pages=await(await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();return pages.find(p=>p.type==='page');},'Chromium did not start',30000); }
  catch(error) { throw new Error(error.message+'; exit='+browser.exitCode+'; '+(browser.startupError||browser.stderrTail)); }
  ws=new WebSocket(target.webSocketDebuggerUrl);await once(ws,'open');
  ws.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}if(m.method==='Runtime.exceptionThrown')failures.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);});
  await send('Runtime.enable');await send('Page.enable');await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  const state={workspaces:[{id:1,name:'Browser test',layout:'l1',active:0,charts:[{root:'NQ',tf:300,type:'candles',ofv:1,heatv:2,volume:true,svp:false,bubbles:false,indicators:[],spacing:7}]}],ws:0,panels:[],chartSettingsVersion:1,niftyWorkspaceAdded:true,niftyComparisonVersion:1,theme:'dark'};
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`if(!sessionStorage.getItem('gravity-test-seeded')){localStorage.clear();localStorage.setItem('gravity.state',${JSON.stringify(JSON.stringify(state))});sessionStorage.setItem('gravity-test-seeded','1');}`});
  await send('Page.navigate',{url:`http://127.0.0.1:${previewPort}/?symbol=NQ`});await chartReady();
  await check('one footer Agents entry, transparent legend, and local indicator previews',async()=>{
    assert.equal(await evaluate('document.querySelectorAll("#topbar [data-open-agents]").length'),0);
    assert.equal(await evaluate('document.querySelectorAll("#statusbar [data-open-agents]").length'),1);
    assert.equal(await evaluate('document.querySelector(".agents-icon").complete && document.querySelector(".agents-icon").naturalWidth>0'),true);
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".lg-rows")).backgroundColor'),'rgba(0, 0, 0, 0)');
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".lg-rows")).backdropFilter'),'none');
    await evaluate('gravity.openIndicatorsDialog()');
    await waitFor(()=>evaluate('document.querySelectorAll(".ind-thumb img").length>5'),'Indicator previews missing');
    await waitFor(()=>evaluate('[...document.querySelectorAll(".ind-thumb img")].slice(0,3).every(i=>i.complete&&i.naturalWidth>0)'),'Indicator previews failed to load');
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});
  });
  await check('real pointer rectangle creation and north-edge resize',async()=>{
    await evaluate("gravity.setTool('rect')");
    const r=await evaluate('gravity.active.over.getBoundingClientRect().toJSON()');
    await drag([r.x+150,r.y+140],[r.x+370,r.y+300]);
    assert.equal(await evaluate('gravity.active.drawings.items.length'),1);
    const before=await evaluate('JSON.stringify(gravity.active.drawings.items.map(d=>({id:d.id,type:d.type,pts:d.pts})))');
    await evaluate('window.__beforeResize='+JSON.stringify(before));
    const coords=await evaluate('gravity.active.drawings.items[0].pts.map(p=>gravity.active.drawings.xy(p))');
    const x=(coords[0][0]+coords[1][0])/2,y=Math.min(coords[0][1],coords[1][1]);
    await drag([r.x+x,r.y+y],[r.x+x,r.y+y-45]);
    assert.notEqual(await evaluate('JSON.stringify(gravity.active.drawings.items.map(d=>({id:d.id,type:d.type,pts:d.pts})))'),before);
    await evaluate('window.__afterResize=JSON.stringify(gravity.active.drawings.items.map(d=>({id:d.id,type:d.type,pts:d.pts})))');
  });
  await check('undo and redo survive chart remount',async()=>{
    await evaluate("gravity.setLayout('l2')");await chartReady();
    await evaluate('gravity.undoDrawing()');assert.equal(await evaluate('JSON.stringify(gravity.active.drawings.items.map(d=>({id:d.id,type:d.type,pts:d.pts})))'),await evaluate('window.__beforeResize'));
    await evaluate('gravity.redoDrawing()');assert.equal(await evaluate('JSON.stringify(gravity.active.drawings.items.map(d=>({id:d.id,type:d.type,pts:d.pts})))'),await evaluate('window.__afterResize'));
    await evaluate("gravity.setLayout('l1')");await chartReady();
  });
  await check('modal keyboard focus cannot delete chart drawings',async()=>{
    await evaluate('gravity.active.drawings.select(gravity.active.drawings.items[0]);gravity.agents.open()');
    await evaluate("document.querySelector('[data-close]').focus()");
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Delete',code:'Delete',windowsVirtualKeyCode:46});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Delete',code:'Delete'});
    assert.equal(await evaluate('gravity.active.drawings.items.length'),1);
  });
  await check('request form queues, validates, installs and announces a drawing build',async()=>{
    await evaluate("document.querySelector('[name=prompt]').value='Create a blue rectangle zone';document.querySelector('.agents-compose form').requestSubmit()");
    await waitFor(()=>evaluate("gravity.agents.jobs.some(j=>j.status==='ready'&&j.manifest?.id==='browser_zone')"),'Build did not finish');
    assert.equal(await evaluate("!!document.querySelector('#drawbar [data-group=custom]')"),true);
    assert.equal(await evaluate("document.querySelector('[data-use]')?.textContent"),'Use tool');
    await click('[data-use]');assert.equal(await evaluate('gravity.tool'),'browser_zone');
    const r=await evaluate('gravity.active.over.getBoundingClientRect().toJSON()');await drag([r.x+430,r.y+150],[r.x+650,r.y+270]);
    assert.equal(await evaluate('gravity.active.drawings.items.at(-1).type'),'browser_zone');
  });
  await check('custom indicator builds through the form and computes on chart bars',async()=>{
    await evaluate('gravity.agents.open()');
    await evaluate("document.querySelector('[name=prompt]').value='Create an EMA';document.querySelector('.agents-compose form').requestSubmit()");
    await waitFor(()=>evaluate("gravity.agents.jobs.some(j=>j.status==='ready'&&j.manifest?.id==='browser_ema')"),'Indicator build did not finish');
    await click('[data-use]');
    assert.equal(await evaluate("gravity.active.inds.list.some(i=>i.id==='browser_ema'&&!i.error&&Number.isFinite(i.result?.plots[0].values.at(-1)))"),true);
  });
  await check('installed extensions and drawings survive reload',async()=>{
    await evaluate('gravity.saver.flush()');await send('Page.reload',{ignoreCache:true});await chartReady();
    assert.equal(await evaluate('gravity.active.drawings.items.length'),2);
    assert.equal(await evaluate("gravity.active.inds.list.some(i=>i.id==='browser_ema')"),true);
  });
  await check('disabling an extension removes its active calculation',async()=>{
    await evaluate('gravity.agents.open()');
    assert.equal(await evaluate("!!document.querySelector('[data-rollback]')"),false);
    await click('[data-disable]');
    await waitFor(()=>evaluate("!gravity.active.inds.list.some(i=>i.id==='browser_ema')"),'Disabled indicator remained active');
    assert.equal(await evaluate("gravity.active.inds.list.some(i=>i.id==='browser_ema')"),false);
    await click('[data-close]');
  });
  await check('upgrade panels open and close on fixture data', async()=>{
    const ids = await evaluate("(async()=> (await import('/src/ui/layouts/panel-registry.js')).panelEntries().filter(d=>!d.run).map(d=>d.id))()");
    for(const id of ['footprint','replay','stats','journal','editor','options','paper','events','news','book','tape','earnings','world-calendar','flow-scanner']) assert.ok(ids.includes(id),id);
    for (const id of ids) {
      const key=JSON.stringify(id);
      await evaluate('gravity.openPanel('+key+')');
      await waitFor(()=>evaluate("(()=>{const p=gravity.dock.get("+key+");return !!p?.el?.isConnected && !Object.hasOwn(p,'say') && p.el.textContent.trim().length>0})()"),'Panel failed to open: '+id,5000);
      await sleep(90);
      await evaluate('gravity.togglePanel('+key+',false)');
      console.log('  opened '+id);
    }
  });
  await check('chart type picker, custom interval, replay and formula search',async()=>{
    await click('[data-k=type]');
    assert.ok(await evaluate("[...document.querySelectorAll('.ctype')].some(e=>e.textContent.includes('Kagi'))"));
    await evaluate("document.querySelector('.ctype').querySelectorAll('button').forEach(b=>{if(b.textContent.trim()==='Kagi')b.click()})");
    await sleep(120);
    assert.equal(await evaluate('gravity.active.s.type'),'kagi');
    await evaluate("gravity.active.setType('candles')");
    await click('[aria-label="All intervals"]');
    await evaluate("document.querySelector('.custom-interval input').value='45m';document.querySelector('.custom-interval').requestSubmit()");
    assert.equal(await evaluate('gravity.active.s.tf'),2700);
    await evaluate("gravity.active.setTf(300)");
    await chartReady();
    assert.equal(await evaluate('gravity.replay.start(gravity.active,10)'),true);
    await evaluate("gravity.replay.stop()");
    await chartReady();
    await evaluate("gravity.openSymbolDialog('=NQ/GC')");
    await click('.sym-row');
    assert.equal(await evaluate('gravity.active.s.root'),'=NQ/GC');
    await evaluate("gravity.active.setSymbol('NQ')");
    await chartReady();
  });
  await check('Agents remains usable at a narrow viewport',async()=>{
    await send('Emulation.setDeviceMetricsOverride',{width:600,height:900,deviceScaleFactor:1,mobile:false});
    assert.equal(await evaluate('document.querySelector("#statusbar [data-open-agents]").checkVisibility()'),true);
    await click('#statusbar [data-open-agents]');
    assert.ok(await evaluate('document.querySelector(".agents-dialog").getBoundingClientRect().right<=innerWidth'));
    const shot=await send('Page.captureScreenshot',{format:'png'});writeFileSync(process.env.GC_BROWSER_SCREENSHOT||join(tmpdir(),'gravity-browser-smoke.png'),Buffer.from(shot.data,'base64'));await click('[data-close]');
  });
  await check('an offline optional runner does not delay chart startup',async()=>{
    await service.close();await send('Page.reload',{ignoreCache:true});const start=Date.now();await chartReady();assert.ok(Date.now()-start<6000,'Runner delayed chart startup');
    assert.equal(await evaluate('gravity.active.drawings.items.length'),2);
  });
  assert.deepEqual(failures,[],'Uncaught browser exceptions');
  console.log('Browser integration passed; no paid model calls.');
} finally {
  try{ws?.close();}catch{}
  for(const p of children)p.kill('SIGTERM');
  await service.close().catch(()=>{});
  await sleep(200);for(const p of children)if(p.exitCode==null)p.kill('SIGKILL');
  rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:150});
}
