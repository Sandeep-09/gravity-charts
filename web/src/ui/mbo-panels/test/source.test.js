import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QueuePanel, LargePanel, StrongPanel, LiquidityPanel } from '../index.js';
import { FakeSource } from './fake.js';

// Exercise the actual subscription lifecycle with rendering isolated from Node.
function panel(Panel, kind, root = 'NQ') {
  return Object.assign(Object.create(Panel.prototype), {
    kind, root, source:new FakeSource(), filters:{}, mode:{}, note:{},
    form:{ querySelectorAll:() => [] }, body:{replaceChildren(){}},
    controls(){}, schedule(){},
  });
}

test('index and NSE queue never load or subscribe', async () => {
  for (const root of ['NIFTY_SPOT','NIFTY']) {
    const p = panel(QueuePanel,'queue',root);
    p.source.get = () => assert.fail('unexpected request');
    await p.start();
    assert.match(p.mode.textContent,/unavailable/);
    assert.equal(p.source.watches.size,0);
    assert.equal(p.form.hidden,true);
    p.stop();
  }
});

test('queue uses structured watch placement, serializes HTTP, stops and rejects late frames', async () => {
  const p = panel(QueuePanel,'queue');
  p.place = {side:1, pt:84000};
  await p.start();
  const [watch] = p.source.watches;
  assert.deepEqual(watch.options.queue.place,p.place);
  assert.equal(p.data.place.ordersAhead,8);
  const next = {t:p.data.t+1,ready:false};
  watch.onFrame({view:'queue',data:next});
  assert.equal(p.data,next);
  p.stop();
  p.stop();
  assert.equal(p.source.watches.size,0);
  watch.onFrame({view:'queue',data:{t:next.t+1}});
  assert.equal(p.data,next);
});

test('a stopped request cannot populate a new root', async () => {
  const p = panel(StrongPanel,'strong');
  const deferred = Promise.withResolvers();
  let signal;
  p.source.get = (path,params,s) => { signal = s; return deferred.promise; };
  const loading = p.start();
  await Promise.resolve();
  p.root = 'NIFTY_SPOT';
  await p.start();
  assert.equal(signal.aborted,true);
  assert.equal(p.source.watches.size,0);
  deferred.resolve({tick:.25,levels:[{k:'strong',id:1,active:true}]});
  await loading;
  assert.deepEqual(p.events,[]);
  p.stop();
});

test('large history cannot restore stale active orders, pending live updates win', async () => {
  const p = panel(LargePanel,'large');
  const e = {k:'large',id:'old',t:1,t2:1,state:'resting',active:true};
  p.source.get = async path => path.endsWith('events') ? {events:[e]} : {orders:[],tick:.25};
  const loading = p.start();
  await Promise.resolve();
  const [watch] = p.source.watches;
  const fresh = {...e,id:'new',t2:2};
  watch.onFrame({events:[fresh]});
  await loading;
  assert.deepEqual(p.events,[fresh]);
  p.stop();
});

test('NSE liquidity requests never send a size filter and nulls break live depth', async () => {
  const p = panel(LiquidityPanel,'liquidity','NIFTY');
  p.filters = {min:5,max:10};
  try {
    await p.start();
    const [watch] = p.source.watches;
    assert.deepEqual(watch.options,{liquidity:true});
    const t = p.data.t+1000;
    watch.onFrame({view:'liquidity',data:{t,ready:false}});
    assert.deepEqual(p.points.at(-1),[t,null,null,null]);
  } finally { p.stop(); }
});

test('custom distance requests individual orders only when filtering and stops polling', async () => {
  const p = panel(LiquidityPanel,'liquidity');
  p.filters = {ticks:12,min:5};
  const get = p.source.get.bind(p.source);
  let args;
  p.source.get = (...request) => { args = request; return get(...request); };
  try {
    await p.start();
    assert.equal(args[0],'/api/book');
    assert.equal(args[1].orders,1);
    assert.equal(p.points.length,1);
    assert.equal(p.source.watches.size,0);
  } finally { p.stop(); }
});

test('subscription restarts replace the prior watch and clear the prior view', async () => {
  const p = panel(StrongPanel,'strong');
  await p.start();
  const [first] = p.source.watches;
  assert.equal(p.events.length,4);
  first.onFrame({events:[{...p.events[0],active:false}]});
  assert.equal(p.events.length,3);
  await p.start();
  assert.equal(p.source.watches.size,1);
  assert.equal(p.source.watches.has(first),false);
  assert.equal(p.events.length,4);
  p.stop();
});

test('an unavailable snapshot disables controls and drops the watch', async () => {
  const p = panel(QueuePanel,'queue');
  p.source.get = async () => ({mode:'unavailable',reason:'Engine off'});
  await p.start();
  assert.equal(p.source.watches.size,0);
  assert.match(p.mode.textContent,/Engine off/);
  assert.equal(p.form.hidden,true);
});
