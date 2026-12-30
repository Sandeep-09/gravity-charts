// Test helper, not a test: a separate process in the role of the browser's worker, because a process can always
// be killed. Browser features are faked so that their removal can be seen.
import { spawn } from 'node:child_process';
import { workerSource } from '../editor/sandbox.js';

export function openWorker(broker) {
  const child = spawn(process.execPath, ['-e', `const vm=require('node:vm');
    const c=vm.createContext({});Object.assign(c,{postMessage(){},addEventListener(){},performance,fetch(){},XMLHttpRequest(){},WebSocket(){},indexedDB:{},caches:{},importScripts(){},navigator:{},setTimeout(){},self:1,WebAssembly:1});
    vm.runInContext(${JSON.stringify(workerSource(broker))},c);const port={postMessage:m=>process.send(m)},parse=vm.runInContext('(s=>JSON.parse(s))',c);
    c.onmessage({ports:[port]});process.on('message',m=>port.onmessage({data:parse(JSON.stringify(m))}))`], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
  const port = { postMessage: m => child.connected && child.send(m), close() {} };
  child.on('message', data => port.onmessage?.({ data })); child.on('error', () => {});
  return { port, close() { child.kill('SIGKILL'); } };
}
