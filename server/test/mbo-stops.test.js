import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tape, T0 } from './mbo-tape.js';
import { cmpId } from '../src/mbo/stops.js';
import { measureStops } from '../bench/mbo-stops.js';

/** Ten seconds of new orders, one every 100 ms, with IDs rising from 10000. */
function warm(settings = {}, id = (i) => 10000 + i) {
  const t = new Tape({ stopOn: 1, ...settings }); t.lines = [];
  const raw = t.raw; t.raw = function (type, data) { this.lines.push(JSON.stringify({ event_schema: 1, session: 's1', seq: this.seq + 1, received_at_ms: this.ms, type, replay: false, data })); return raw.call(this, type, data); };
  t.start({ 400: { 1: 5 } }, { 401: { 2: 500 }, 402: { 3: 500 } });
  for (let i = 0; i < 100; i++) { t.ms += 100; t.set('bid', 380 - i, { [id(i)]: 1 }); }
  return t;
}
const burst = (t, ids, pt = (i) => (i < 3 ? 401 : 402)) => { ids.forEach((a, i) => { t.ms += 50; t.trade(pt(i), 3, 1, i < 3 ? '2' : '3', String(a)); }); return t.wait(700).wait(1600).wait(1600); };
const OLD = [5001, 5002, 5003, 5004, 5005];

test('IDs compare as whole numbers of any length', () => {
  assert.ok(cmpId('9007199254740993', '9007199254740992') > 0); assert.ok(cmpId('999', '1000') < 0); assert.equal(cmpId('7', '7'), 0);
});

test('a burst of old, never-resting aggressors is a run and always an estimate', () => {
  const t = burst(warm(), OLD), [e] = t.of('stoprun');
  assert.deepEqual([e.side, e.pt, e.pt2, e.size, e.orders, e.old, e.share, e.conf, e.estimate, e.t, e.t2], [1, 401, 402, 15, 5, 5, 1, 0.4, true, T0 + 10050, T0 + 10250]);
});

test('no run: off by default, new IDs, IDs seen resting, too few, or drowned in other orders', () => {
  assert.equal(new Tape().e.stops, null);
  assert.equal(burst(warm(), [20001, 20002, 20003, 20004, 20005]).of('stoprun').length, 0, 'entered just now');
  assert.equal(burst(warm({ stopCountUnseen: 1 }), [20001, 20002, 20003, 20004, 20005]).of('stoprun')[0].old, 0);
  assert.equal(burst(warm(), [10000, 10001, 10002, 10003, 10004]).of('stoprun').length, 0, 'resting orders that were repriced');
  assert.equal(burst(warm(), OLD.slice(1)).of('stoprun').length, 0);
  assert.equal(burst(warm(), [5001, 20001, 20002, 5002, 20003, 20004, 5003, 20005, 20006, 5004, 20007, 20008, 5005]).of('stoprun').length, 0, '5 of 13');
});

test('says nothing when IDs do not rise with time, or right after a gap', () => {
  assert.equal(burst(warm({}, (i) => 10000 + (i * 37) % 100), OLD).of('stoprun').length, 0);
  const t = warm(); t.gap(); t.snapshot(); assert.equal(burst(t, OLD).of('stoprun').length, 0);
});

test('the measuring script reports order of IDs, labels, runs against chance and known stops', async () => {
  const t = burst(warm(), OLD), r = await measureStops(t.lines, { known: ['5001', '77'] });
  assert.equal(r.idsInOrder, 1);
  assert.deepEqual(r.aggressors, { total: 5, old: 1, neverInBook: 1, oldAndNeverInBook: 1 });
  assert.deepEqual([r.runs.found, r.examples[0].side, r.examples[0].from], [1, 'buy', 100.25]);
  assert.deepEqual(r.known, { 5001: { t: T0 + 10050, old: true, neverInBook: true }, 77: 'not seen as an aggressor' });
});

test('same-millisecond aggressors each compare against the preceding window', async () => {
  const t = warm();
  t.trade(401, 1, 1, '2', 'a');
  t.ms++;
  t.trade(402, 1, 1, '3', 'b').trade(401, 1, 1, '2', 'c');
  const r = await measureStops(t.lines);
  assert.equal(r.newExtreme.allAggressors, 0.333);
});

test('shuffled candidates cannot join across a reset', async () => {
  const t = warm({ stopCountUnseen: 1 });
  t.trade(401, 5, 1, '2', 'a').gap().snapshot().trade(402, 5, 1, '3', 'b');
  const r = await measureStops(t.lines, { set: { stopCountUnseen: 1, stopMinOrders: 2 } });
  assert.deepEqual(r.runs, { found: 0, whenShuffled: 0 });
});
