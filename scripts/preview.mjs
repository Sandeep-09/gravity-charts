// Current UI + existing market service, with only agent mutations routed to the isolated runner.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgentProxy } from '../server/src/agent-proxy.js';
const web = fileURLToPath(new URL('../web/', import.meta.url));
const port = Number(process.env.GC_PREVIEW_PORT || 8799), marketPort = Number(process.env.GC_PREVIEW_MARKET_PORT || 8791);
const types = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.woff2':'font/woff2', '.png':'image/png' };
const agents = createAgentProxy();
const server = http.createServer(async (req,res) => {
  const url = new URL(req.url,'http://localhost');
  if (url.pathname.startsWith('/api/agents/')) return agents(req,res,url);
  if (!['GET','HEAD'].includes(req.method)) { res.writeHead(405); return res.end(); }
  if (url.pathname.startsWith('/api/')) {
    const upstream = http.request({hostname:'127.0.0.1',port:marketPort,path:req.url,method:req.method,headers:{Accept:'application/json'}},remote=>{res.writeHead(remote.statusCode,{'Content-Type':remote.headers['content-type']||'application/json','Cache-Control':'no-store'});remote.pipe(res);});
    upstream.on('error',()=>{if(!res.headersSent)res.writeHead(503);res.end('{"error":"Market tunnel unavailable"}');});upstream.end();return;
  }
  try {
    const decoded=decodeURIComponent(url.pathname), file=path.resolve(web,'.'+(decoded==='/'?'/index.html':decoded));
    if(!file.startsWith(web)||!fs.statSync(file).isFile())throw new Error('not found');
    res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store'});
    if(req.method==='HEAD')res.end();else fs.createReadStream(file).pipe(res);
  }catch{res.writeHead(404);res.end('Not found');}
});
server.on('upgrade',(req,socket,head)=>{
  if(req.url!=='/ws'){socket.destroy();return;}
  const upstream=net.createConnection({host:'127.0.0.1',port:marketPort},()=>{
    upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${req.rawHeaders.reduce((a,v,i)=>a+(i%2?v+'\r\n':v+': '),'')}\r\n`);
    if(head.length)upstream.write(head);socket.pipe(upstream);upstream.pipe(socket);
  });upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());
});
server.listen(port,'127.0.0.1',()=>console.log(`Gravity preview: http://127.0.0.1:${port} (market :${marketPort})`));
