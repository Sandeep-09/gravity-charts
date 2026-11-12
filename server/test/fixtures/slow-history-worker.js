import { parentPort } from 'node:worker_threads';
parentPort.on('message', ({ id, op, args }) => {
  if (op === 'block') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, args.ms);
  const body = new TextEncoder().encode(JSON.stringify({ op }));
  parentPort.postMessage({ id, body }, [body.buffer]);
});
parentPort.postMessage({ type: 'ready' });
