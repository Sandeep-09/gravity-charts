import test from 'node:test';
import assert from 'node:assert/strict';
import { panelEntry } from '../layouts/panel-registry.js';

globalThis.location = { protocol: 'http:', host: 'fixture' };
globalThis.fetch = async () => Response.json([]);
globalThis.WebSocket = class { close() {} send() {} };
for (const name of ['setTimeout', 'setInterval']) { const start = globalThis[name]; globalThis[name] = (...a) => start(...a).unref(); }
const { installStudyPanels } = await import('../study-panels.js');
const { markerRows, matchesFeed } = await import('../panel-feeds.js');

test('study tools register before saved charts mount, leaving the paper account dormant', () => {
  const app = {};
  installStudyPanels(app);
  for (const id of ['replay','stats','footprint','editor','journal','options','paper','events','news','world-calendar','earnings']) assert.equal(typeof panelEntry(id)?.create, 'function', id);
  assert.equal(app.replay.active, false);
  assert.equal(app.paper, undefined);
});

test('chart marks skip undated headlines, future bars, and collisions', () => {
  const chart = { bars:[{t:100},{t:200}], tfms:100, plotW:200, xAtTime:t=>t-100 };
  const items = [null, 99, 100, 101, 250, 300].map(ts => ({ts}));
  assert.deepEqual(markerRows(chart, items).map(row => row.x), [0,150]);
  assert.ok(matchesFeed({title:'Gold rises'}, 'Commodities'));
  assert.ok(matchesFeed({title:'Treasury Auction'}, 'Auctions'));
  assert.ok(matchesFeed({title:'NIFTY expiry'}, 'Expiries'));
  assert.ok(!matchesFeed({title:'Gold rises'}, 'Rates'));
});
