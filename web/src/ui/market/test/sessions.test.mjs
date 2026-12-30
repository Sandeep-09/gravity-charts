import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSymbol } from '../model.js';
import { buildContractDetails, buildSessionInfo } from '../sessions.js';

const at = iso => Date.parse(iso);

const NIFTY_FUT = normalizeSymbol({
  id: 'NIFTY', root: 'NIFTY', symbol: 'NIFTYZ6', name: 'Nifty 50 Futures', exchange: 'NSE',
  provider: 'Dhan', tz: 'Asia/Kolkata', kind: 'FUT', tick: 0.1, lotSize: 65, displayVolumeDivisor: 10,
  quantityUnit: 'units/10', decimals: 1, lastPrice: 24500, prevClose: 24400, dayVolume: 50000, depthLevels: 200,
});
const NIFTY_IDX = normalizeSymbol({
  id: 'NIFTY_SPOT', root: 'NIFTY_SPOT', symbol: 'NIFTY_SPOT', name: 'Nifty 50 Index', exchange: 'NSE',
  provider: 'Dhan', tz: 'Asia/Kolkata', kind: 'INDEX', tick: 0.05, decimals: 2,
  lastPrice: 24450, prevClose: 24380, volumeAvailable: false, orderFlow: 'unavailable', depthLevels: 0,
});
const RELIANCE = normalizeSymbol(null, {
  id: 'EQ:RELIANCE', underlying: 'RELIANCE', name: 'Reliance Industries', kind: 'EQ',
  ltp: 2940, prevClose: 2900, dayVolume: 5000000, lotSize: 500,
});
const NQ = normalizeSymbol({
  symbol: 'NQZ6', root: 'NQ', name: 'E-mini Nasdaq-100', exchange: 'CME', tick: 0.25, pointValue: 20, decimals: 2,
  lastPrice: 21500, prevClose: 21300, dayVolume: 400000,
  session: { tz: 'America/New_York', open: '18:00', close: '17:00', rthOpen: '09:30', rthClose: '16:00' },
  mbo: { icebergs: { mode: 'exact', reason: 'MBO Rithmic' } },
});
const GC = normalizeSymbol({
  symbol: 'GCZ6', root: 'GC', name: 'Gold Futures', exchange: 'COMEX', tick: 0.1, pointValue: 100, decimals: 1,
  lastPrice: 2750, prevClose: 2740, dayVolume: 150000,
  session: { tz: 'America/New_York', open: '18:00', close: '17:00', rthOpen: '08:20', rthClose: '13:30' },
});

test('NSE session schedule delegates to nseClose (15:30 / 15:40 / 15:45) and never hard-codes futures close', () => {
  // Before 2026-08-03: futures close at 15:30 IST
  const jul = buildSessionInfo(NIFTY_FUT, { now: at('2026-07-15T15:32:00+05:30') });
  assert.equal(jul.open, false);
  assert.equal(jul.segments[0].hours, '09:15–15:30 IST');

  // From 2026-08-03 to 2026-12-06: futures close at 15:40 IST, cash & index close at 15:30 IST
  const sepNow = at('2026-09-15T15:35:00+05:30');
  const sepFut = buildSessionInfo(NIFTY_FUT, { now: sepNow });
  const sepEq = buildSessionInfo(RELIANCE, { now: sepNow });
  const sepIdx = buildSessionInfo(NIFTY_IDX, { now: sepNow });
  assert.equal(sepFut.open, true);
  assert.equal(sepFut.segments[0].hours, '09:15–15:40 IST');
  assert.equal(sepEq.open, false);
  assert.equal(sepEq.segments[0].hours, '09:15–15:30 IST');
  assert.equal(sepIdx.open, false);

  // From 2026-12-07 onward: futures close at 15:45 IST
  const decOpen = buildSessionInfo(NIFTY_FUT, { now: at('2026-12-30T15:42:00+05:30') });
  const decClosed = buildSessionInfo(NIFTY_FUT, { now: at('2026-12-30T15:45:00+05:30') });
  assert.equal(decOpen.open, true);
  assert.equal(decOpen.segments[0].hours, '09:15–15:45 IST');
  assert.equal(decClosed.open, false);
});

test('NSE server special session override and holiday calendar take precedence', () => {
  // Sunday special Muhurat trading session from server status
  const now = at('2026-11-08T15:00:00+05:30');
  const day = { date: '2026-11-08', kind: 'special', holiday: false, open: true, openMinute: 860, closeMinute: 940 };
  const sp = buildSessionInfo(NIFTY_FUT, { now, status: { dhan: { market: { ...day, fo: day } } } });
  assert.equal(sp.open, true);
  assert.equal(sp.special, true);
  assert.equal(sp.segments[0].hours, '14:20–15:40 IST');

  // NSE holiday via holidays.js calendar
  const holidays = {
    exchanges: {
      NSE: {
        exchange: 'NSE', timezone: 'Asia/Kolkata',
        years: {
          '2026': { status: 'published', sources: [], days: [{ date: '2026-12-25', name: 'Christmas', type: 'closed' }] },
          '2027': { status: 'published', sources: [], days: [{ date: '2027-01-26', name: 'Republic Day', type: 'closed' }] },
        },
      },
    },
  };
  const hol = buildSessionInfo(RELIANCE, { now: at('2026-12-25T11:00:00+05:30'), holidays });
  assert.equal(hol.open, false);
  assert.equal(hol.holiday, true);
  assert.equal(hol.state, 'holiday');
  assert.equal(hol.upcomingHolidays[0].name, 'Christmas');
  assert.equal(hol.upcomingHolidays[1].name, 'Republic Day');
});

test('CME Globex sessions distinguish RTH, ETH, maintenance break, weekend, DST and product holidays', () => {
  // Summer EDT (UTC-4): Wed 2026-07-15 10:00 EDT = 14:00 UTC -> inside NQ RTH (09:30-16:00) and GC RTH (08:20-13:30)
  const summerRth = at('2026-07-15T14:00:00Z');
  const nqSum = buildSessionInfo(NQ, { now: summerRth });
  assert.equal(nqSum.open, true);
  assert.equal(nqSum.inRth, true);
  assert.equal(nqSum.tzShort, 'EDT (UTC-4)');

  // Winter EST (UTC-5): Wed 2026-12-30 14:00 EST = 19:00 UTC -> NQ RTH open (until 16:00), GC RTH closed (13:30), GC ETH open!
  const winterAfternoon = at('2026-12-30T19:00:00Z');
  assert.equal(buildSessionInfo(NQ, { now: winterAfternoon }).inRth, true);
  const gcEth = buildSessionInfo(GC, { now: winterAfternoon });
  assert.equal(gcEth.open, true);
  assert.equal(gcEth.inRth, false);
  assert.match(gcEth.stateLabel, /Globex/);

  // Daily maintenance break: Wed 2026-12-30 17:30 EST = 22:30 UTC
  const maint = buildSessionInfo(NQ, { now: at('2026-12-30T22:30:00Z') });
  assert.equal(maint.open, false);
  assert.equal(maint.maintenance, true);
  assert.equal(maint.state, 'break');

  // Weekend: Sat 2026-12-26 15:00 UTC
  const wknd = buildSessionInfo(NQ, { now: at('2026-12-26T15:00:00Z') });
  assert.equal(wknd.open, false);
  assert.equal(wknd.weekend, true);

  // CME product-specific holiday: equity closed, metals open
  const status = { cmeMarket: { equity: { holiday: true, name: 'Test Equity Holiday' }, metals: { holiday: false } } };
  const nqHol = buildSessionInfo(NQ, { now: winterAfternoon, status });
  const gcOpen = buildSessionInfo(GC, { now: winterAfternoon, status });
  assert.equal(nqHol.holiday, true);
  assert.equal(nqHol.open, false);
  assert.equal(gcOpen.holiday, false);
  assert.equal(gcOpen.open, true);
});

test('buildContractDetails exposes verifiable specs, MBO capabilities, and omits unprovided fields', () => {
  const nqRows = buildContractDetails(NQ);
  assert.ok(nqRows.some(r => r.label === 'Point Value' && r.value.includes('$20/pt ($5.00/tick)')));
  assert.ok(nqRows.some(r => r.label === 'MBO · icebergs' && r.value === 'exact'));
  assert.equal(nqRows.some(r => r.label === 'Sector'), false);
  assert.equal(nqRows.some(r => r.label === 'Contract Expiry'), false);

  const idxRows = buildContractDetails(NIFTY_IDX);
  assert.ok(idxRows.some(r => r.label === 'Quantity Unit' && r.value === 'Unavailable'));
  assert.ok(idxRows.some(r => r.label === 'Order Flow / Trade Side' && r.value === 'Price only'));

  const futRows = buildContractDetails(NIFTY_FUT);
  assert.ok(futRows.some(r => r.label === 'Lot Size' && r.value.includes('65')));
  assert.ok(futRows.some(r => r.label === 'Quantity Unit' && r.note?.includes('÷ 10')));
});
