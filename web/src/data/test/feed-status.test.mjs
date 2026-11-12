import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveFeedStatus, chartFeedStatus, chartMarketSession, recordWatchReceipts, refreshChartFeedLegends } from '../feed-status.js';

const now = Date.parse('2026-10-26T10:30:00+05:30');
const monoNow = 50000;
const fresh = overrides => ({
  provider: 'Dhan', transport: 'open', now, monoNow,
  statusReceivedAt: monoNow,
  status: { serverTime: now, dhan: { auth: 'valid', market: { date: '2026-10-26', open: true, holiday: false }, sockets: [{ kind: 'quote', state: 'open' }] } },
  instrument: { lastEventAgeMs: 100, lastDepthAgeMs: 100, depthLevels: 200 },
  lastTradeTs: now - 1000,
  ...overrides,
});

test('an open browser socket without its first server status is checking, not Dhan reconnecting', () => {
  const state = resolveFeedStatus(fresh({ status: null, statusReceivedAt: null, instrument: null }));
  assert.equal(state.text, 'Checking feed');
  assert.equal(state.cls, 'off');
});

test('fresh Dhan quotes retain an explicit old-trade warning rather than implying chart trades are live', () => {
  const state = resolveFeedStatus(fresh({ lastTradeTs: now - 240000 }));
  assert.equal(state.text, 'Quotes live · trade 4m');
  assert.equal(state.cls, 'on');
  assert.match(state.detail, /trade/i);
  assert.equal(resolveFeedStatus(fresh({ lastTradeTs: undefined })).text, 'Quotes live · awaiting trades');
});

test('real browser disconnections, expired authentication and quote reconnects retain distinct messages', () => {
  assert.equal(resolveFeedStatus(fresh({ transport: 'connecting' })).text, 'Connecting');
  assert.equal(resolveFeedStatus(fresh({ transport: 'down' })).text, 'Reconnecting');
  const expired = fresh(); expired.status.dhan.auth = 'expired';
  assert.equal(resolveFeedStatus(expired).text, 'Dhan token expired');
  const reconnecting = fresh(); reconnecting.status.dhan.sockets[0].state = 'connecting';
  assert.equal(resolveFeedStatus(reconnecting).text, 'Dhan reconnecting');
});

test('a frozen status snapshot ages by monotonic receipt time', () => {
  const state = resolveFeedStatus(fresh({ statusReceivedAt: monoNow - 20000 }));
  assert.equal(state.cls, 'stale');
  assert.match(state.text, /Feed.*stale.*20s/i);
});

test('instrument quote and depth age are evaluated separately', () => {
  const staleQuote = resolveFeedStatus(fresh({ instrument: { lastEventAgeMs: 20000, lastDepthAgeMs: 10, depthLevels: 200 } }));
  assert.equal(staleQuote.cls, 'stale');
  assert.match(staleQuote.text, /Quote stale 20s/);
  const staleDepth = resolveFeedStatus(fresh({ instrument: { lastEventAgeMs: 10, lastDepthAgeMs: 20000, depthLevels: 200 } }));
  assert.equal(staleDepth.text, 'Depth stale');
  assert.match(staleDepth.detail, /quote/i);
  assert.equal(resolveFeedStatus(fresh({ instrument: null })).text, 'Waiting for quote');
  assert.equal(resolveFeedStatus(fresh({ instrument: { lastDepthAgeMs: 10, depthLevels: 200 } })).text, 'Waiting for quote');
});

test('watchlist receipt time can prove a fresh quote but a frozen watch row cannot', () => {
  const instrument = { lastEventAgeMs: 60000, depthLevels: 5 };
  assert.equal(resolveFeedStatus(fresh({ instrument, watch: { lastQuoteAgeMs: 100 }, watchReceivedAt: monoNow })).text, 'Live');
  const frozen = resolveFeedStatus(fresh({ instrument, watch: { lastQuoteAgeMs: 100 }, watchReceivedAt: monoNow - 20000 }));
  assert.equal(frozen.text, 'Quote stale 20s');
});

test('NSE holiday status is date-scoped and does not close another day', () => {
  const holiday = fresh(); holiday.status.dhan.market.holiday = true; holiday.status.dhan.market.open = false;
  assert.equal(resolveFeedStatus(holiday).text, 'Market holiday');
  holiday.status.dhan.market.date = '2026-10-25';
  assert.equal(resolveFeedStatus(holiday).text, 'Live');
  const afterClose = Date.parse('2026-10-26T16:00:00+05:30');
  assert.equal(resolveFeedStatus(fresh({ now: afterClose, status: { ...fresh().status, serverTime: afterClose } })).text, 'Market closed');
});

test('CME uses its own session and retains last-trade staleness without a Dhan status', () => {
  const args = { provider: 'CME', transport: 'open', now, monoNow, lastTradeTs: now - 1000 };
  assert.equal(resolveFeedStatus(args).text, 'Live');
  assert.match(resolveFeedStatus({ ...args, lastTradeTs: now - 30000 }).text, /Stale 30s/);
  assert.equal(resolveFeedStatus({ ...args, now: Date.parse('2026-10-24T16:00:00Z') }).text, 'Market closed');
  assert.equal(resolveFeedStatus({ ...args, now: Date.parse('2026-10-26T21:30:00Z') }).text, 'Market closed');
});

test('chart adapter selects its own symbol and market instead of the active pane', () => {
  const hub = { feed: { state: 'open' }, statusReceivedAt: monoNow, status: fresh().status,
    watchlist: new Map(), watchReceivedAt: new Map() };
  hub.status.symbols = [{ symbol: 'NIFTYV6', root: 'NIFTY', lastEventAgeMs: 100, lastDepthAgeMs: 100, depthLevels: 200 },
    { symbol: 'EQ:SBIN', root: 'EQ:SBIN', lastEventAgeMs: 60000, depthLevels: 5 }];
  const ch = { s: { root: 'NIFTY' }, sym: { meta: { symbol: 'NIFTYV6', provider: 'Dhan' }, lastTs: now - 240000 }, app: { marketOpen: false } };
  assert.equal(chartFeedStatus(ch, hub, { now, monoNow }).text, 'Quotes live · trade 4m');
  ch.s.root = 'EQ:SBIN'; ch.sym.meta.symbol = 'EQ:SBIN';
  assert.equal(chartFeedStatus(ch, hub, { now, monoNow }).text, 'Quote stale 60s');
  hub.watchlist.set('EQ:SBIN', { lastQuoteAgeMs: 10 }); hub.watchReceivedAt.set('EQ:SBIN', monoNow);
  assert.equal(chartFeedStatus(ch, hub, { now, monoNow }).text, 'Quotes live · trade 4m');
  ch.s.root = 'NQ'; ch.sym.meta = { symbol: 'NQZ6', provider: 'Rithmic' }; ch.sym.lastTs = now - 1000;
  hub.status.dhan.market.holiday = true; hub.status.dhan.market.open = false;
  assert.equal(chartFeedStatus(ch, hub, { now, monoNow }).text, 'Live');
  assert.equal(chartMarketSession(ch, hub, { now, monoNow }).open, true);
});

test('Dhan freshness and session clock do not shift with the browser wall clock', () => {
  const shifted = resolveFeedStatus(fresh({ now: now + 10 * 3600000 }));
  assert.equal(shifted.text, 'Live');
  const lateWatchOnly = resolveFeedStatus(fresh({ instrument: null, watch: { lastQuoteAgeMs: 10 }, watchReceivedAt: null }));
  assert.equal(lateWatchOnly.text, 'Waiting for quote');
});

test('a watch delta stamps only included symbols and removes discarded receipts', () => {
  const receipts = new Map([['EQ:SBIN', 10], ['EQ:ITC', 10], ['EQ:OLD', 10]]);
  recordWatchReceipts(receipts, { rows: [{ id: 'EQ:SBIN' }], removed: ['EQ:OLD'] }, 20);
  assert.equal(receipts.get('EQ:SBIN'), 20);
  assert.equal(receipts.get('EQ:ITC'), 10, 'another stock update must not keep a frozen row fresh');
  assert.equal(receipts.has('EQ:OLD'), false);
  recordWatchReceipts(receipts, { full: true, rows: [{ id: 'EQ:SBIN' }] }, 30);
  assert.deepEqual([...receipts], [['EQ:SBIN', 30]]);
});

test('legacy object-form symbols and absent symbol status are safe', () => {
  const ch = { s: { root: 'NIFTY' }, sym: { meta: { symbol: 'NIFTYV6', provider: 'Dhan' }, lastTs: now } };
  const hub = { feed: { state: 'open' }, statusReceivedAt: monoNow, status: fresh().status };
  hub.status.symbols = { NIFTY: { symbol: 'NIFTYV6', lastEventAgeMs: 1, lastDepthAgeMs: 1, depthLevels: 200 } };
  assert.equal(chartFeedStatus(ch, hub, { now, monoNow }).text, 'Live');
  hub.status.symbols = {};
  assert.equal(chartFeedStatus(ch, hub, { now, monoNow }).text, 'Waiting for quote');
});

test('clock-driven legend refresh ages a silent feed even when every chart countdown is disabled', () => {
  const hub = { feed: { state: 'open' }, statusReceivedAt: monoNow, status: fresh().status };
  hub.status.symbols = [{ symbol: 'NIFTYV6', lastEventAgeMs: 1, lastDepthAgeMs: 1, depthLevels: 200 }];
  let clock = monoNow;
  const charts = [0, 1].map(() => {
    const ch = { s: { root: 'NIFTY', countdown: false }, sym: { meta: { symbol: 'NIFTYV6', provider: 'Dhan' }, lastTs: now } };
    ch.label = chartFeedStatus(ch, hub, { now, monoNow: clock }).text;
    ch.legend = { updateThrottled() { ch.label = chartFeedStatus(ch, hub, { now, monoNow: clock }).text; } };
    return ch;
  });
  assert.ok(charts.every(ch => ch.label === 'Live'));
  clock += 20000; // no WebSocket event and no mode change follows
  refreshChartFeedLegends(charts);
  assert.ok(charts.every(ch => ch.label === 'Feed status stale 20s'));
});
