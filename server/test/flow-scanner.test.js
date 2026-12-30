import test from 'node:test';
import assert from 'node:assert/strict';
import { FlowScanner, stackCount, cvdSlope } from '../src/flow-scanner.js';

const at = Date.UTC(2026, 11, 30, 15, 30);
const describe = root => ({root, tick:.25, bigMin:50, estimated:false});
const batch = (m, qty=50) => [[at - m*60000 + 100,100,qty,1],
  [at - m*60000 + 110,100.25,10,1], [at - m*60000 + 120,100.5,10,1]];

test('CVD slope and stack counting use adjacent ticks and count each run once', () => {
  assert.equal(cvdSlope([-5,-5,-5,-5,-5]), -5);
  assert.equal(stackCount(new Map([1,2,3,4,6,7,8].map(p => [p,[0,6]]))),2);
  assert.equal(stackCount(new Map([1,2,4].map(p => [p,[9,0]]))),0);
});

test('scanner uses closed seconds for delta, closed minutes for stacks and yesterday, caches responses', async () => {
  let calls = 0;
  const scan = new FlowScanner({describe, started:at-360000, previous:async (sym,from) => {
    calls++;
    assert.equal(from, at - 86400000 - 300000);
    return Array.from({length:5}, (_,i)=>({ t:from+i*60000,v:35 }));
  }});
  for (let i=5;i>0;i--) scan.feed('NQ',batch(i),at);
  scan.feed('NQ',[[at-700,99,1,-1],[at+200,99,500,1]],at);
  const now = scan.snapshot(at);
  assert.equal(scan.snapshot(at+900),now);
  assert.equal(now.rows[0].delta,349);
  assert.equal(now.rows[0].big,5);
  assert.equal(now.rows[0].pace,.1);
  assert.equal(now.rows[0].stacks,5);
  assert.equal(now.rows[0].ratio,null);
  await new Promise(resolve=>setImmediate(resolve));
  const later = scan.snapshot(at+1000);
  assert.equal(later.rows[0].ratio,351/175);
  assert.equal(later.rows[0].delta,779);
  assert.equal(calls,1);
  assert.equal(scan.snapshot(at+302000).rows.length,0);
});

test('partial history and unknown trade side do not produce a false zero', () => {
  const scan = new FlowScanner({describe,started:at-100});
  scan.feed('NQ',[[at-10,20,3,1]],at);
  assert.equal(scan.snapshot(at).rows[0].delta,null);
  scan.feed('NQ',[[at+300000,20,3,0]],at+300000);
  const row=scan.snapshot(at+301000).rows[0];
  assert.equal(row.delta,null);
  assert.equal(row.stacks,null);
  assert.equal(row.ratio,null);
  assert.equal(row.pace,.1);
});
