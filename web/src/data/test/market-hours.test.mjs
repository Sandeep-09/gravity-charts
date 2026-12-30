import test from 'node:test';
import assert from 'node:assert/strict';
import { chartMarketSession } from '../feed-status.js';
import { sessionProfileRange } from '../session-profile.js';
const at = s => Date.parse(s);
const session = (root, provider, now, status = null) => chartMarketSession({ s: { root }, sym: { meta: { root, provider } } }, { status, statusReceivedAt: 0 }, { now, monoNow: 0 });
test('Nifty futures stay open until 15:45, the index until 15:30', () => {
  const now = at('2026-12-30T15:40:00+05:30');
  assert.equal(session('NIFTY', 'Dhan', now).open, true);
  assert.equal(session('NIFTY_SPOT', 'Dhan', now).open, false);
  assert.equal(session('NIFTY', 'Dhan', at('2026-12-30T15:45:00+05:30')).open, false);
});
test('server hours win on a special session day', () => {
  const now = at('2026-11-08T15:00:00+05:30');
  const day = { date: '2026-11-08', kind: 'special', holiday: false, open: true, openMinute: 860, closeMinute: 940 };
  assert.equal(session('NIFTY', 'Dhan', now, { serverTime: now, dhan: { market: { ...day, fo: day } } }).open, true);
});
test('a CME holiday closes the CME session only', () => {
  const now = at('2026-12-25T15:00:00Z');
  const status = { serverTime: now, cmeMarket: { equity: { holiday: true, name: 'Christmas Day' }, metals: { holiday: false } } };
  assert.deepEqual([session('NQ', 'CME', now, status).open, session('NQ', 'CME', now, status).holiday], [false, true]);
  assert.equal(session('GC', 'CME', now, status).open, true);
});
test('the futures session profile ends at the dated close', () => {
  const now = at('2026-12-30T12:00:00+05:30');
  assert.equal(sessionProfileRange(now, { root: 'NIFTY', provider: 'Dhan' }).end, at('2026-12-30T15:45:00+05:30'));
  assert.equal(sessionProfileRange(now, { root: 'EQ:RELIANCE', kind: 'EQ', provider: 'Dhan' }).end, at('2026-12-30T15:30:00+05:30'));
});
