import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPanelRoutes } from '../src/panel-routes.js';

test('only panel routes are intercepted, paper enforces origin, and options stay offline by default', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'gc-panels-'));
  const routes = createPanelRoutes({ dataDir, env: {}, events:{get: async () => ({source:'private', events:[]})}, news:{get:async () => ({items:[]})} });
  const server = createServer((req, res) => {
    if (!routes(req, res, new URL(req.url, 'http://localhost'))) res.writeHead(404).end();
  });
  t.after(() => { server.close(); rmSync(dataDir, {recursive:true,force:true}); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const get = (path, opts) => fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, opts);
  assert.equal((await get('options')).status, 404);
  assert.equal((await get('paper')).status, 200);
  assert.equal((await get('paper', {method:'POST',headers:{origin:'https://example.org'}})).status, 403);
  assert.equal((await (await get('opt/view?symbol=NQ')).json()).status, 'off');
  assert.deepEqual(await (await get('feeds/events')).json(), {events:[]});
  assert.deepEqual(await (await get('feeds/news')).json(), {items:[]});
  assert.equal((await get('feeds/news', {method:'POST'})).status, 405);
});
