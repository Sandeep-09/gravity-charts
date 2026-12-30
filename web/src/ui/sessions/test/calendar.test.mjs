import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SESSION_IDS,
  addDays,
  evaluateAllSessions,
  evaluateSession,
  formatCountdown,
  localToUtc,
  parseClock,
  utcDaySegments,
} from '../calendar.js';

const utc = s => Date.parse(s);
const MIN = 60000;
const HR = 3600000;

const HOLIDAYS = {
  exchanges: {
    NSE: {
      exchange: 'NSE',
      timezone: 'Asia/Kolkata',
      years: {
        '2026': {
          status: 'published',
          days: [
            { date: '2026-01-26', name: 'Republic Day', type: 'closed' },
            { date: '2026-11-08', name: 'Diwali Muhurat Trading', type: 'special', open: '18:00', close: '19:00' },
            { date: '2026-11-15', name: 'Unannounced Special Session', type: 'special' },
          ],
        },
      },
    },
    CME: {
      exchange: 'CME',
      timezone: 'America/Chicago',
      products: { equity: 'Equity Index', metals: 'Metals' },
      years: {
        '2026': {
          status: 'published',
          days: [
            { date: '2026-01-01', name: "New Year's Day", type: 'closed', reopen: '17:00' },
            { date: '2026-01-19', name: 'Martin Luther King Jr. Day', type: 'early-close', close: '12:00', reopen: '17:00', products: ['equity'] },
            { date: '2026-07-03', name: 'Independence Day (observed)', type: 'early-close', close: '12:00', products: ['equity'] },
            { date: '2026-12-25', name: 'Christmas Day', type: 'closed' },
          ],
        },
      },
    },
    NYSE: {
      exchange: 'NYSE',
      timezone: 'America/New_York',
      years: {
        '2026': {
          status: 'published',
          days: [
            { date: '2026-07-03', name: 'Independence Day (observed)', type: 'closed' },
            { date: '2026-11-27', name: 'Day After Thanksgiving', type: 'early-close', close: '13:00' },
          ],
        },
      },
    },
    LSE: {
      exchange: 'LSE',
      timezone: 'Europe/London',
      years: {
        '2026': {
          status: 'published',
          days: [
            { date: '2026-05-04', name: 'Early May Bank Holiday', type: 'closed' },
            { date: '2026-12-24', name: 'Christmas Eve', type: 'early-close', close: '12:30' },
          ],
        },
      },
    },
    TSE: {
      exchange: 'TSE',
      timezone: 'Asia/Tokyo',
      years: {
        '2026': {
          status: 'published',
          days: [
            { date: '2026-05-04', name: 'Greenery Day', type: 'closed' },
            { date: '2026-05-05', name: "Children's Day", type: 'closed' },
          ],
        },
      },
    },
  },
};

test('all five required sessions are defined and evaluated in canonical order', () => {
  assert.deepEqual(SESSION_IDS, ['ny', 'london', 'tokyo', 'cme', 'nse']);
  const all = evaluateAllSessions(utc('2026-02-18T14:30:00Z'));
  assert.deepEqual(all.map(s => s.id), ['ny', 'london', 'tokyo', 'cme', 'nse']);
});

test('US spring forward (2026-03-08 07:00 UTC): New York weekend countdown is 64h 30m, not 65h 30m', () => {
  // Normal winter weekend: Fri 2026-02-20 16:00 EST (21:00Z) -> Mon 2026-02-23 09:30 EST (14:30Z) = 65h 30m
  const normalFriClose = evaluateSession('ny', utc('2026-02-20T21:00:00Z'));
  assert.equal(normalFriClose.open, false);
  assert.equal(normalFriClose.tzAbbr, 'EST');
  assert.equal(normalFriClose.isDst, false);
  assert.equal(normalFriClose.nextAt, utc('2026-02-23T14:30:00Z'));
  assert.equal(normalFriClose.remainingMs, 65 * HR + 30 * MIN);

  // Spring forward weekend: Fri 2026-03-06 16:00 EST (21:00Z) -> Mon 2026-03-09 09:30 EDT (13:30Z) = 64h 30m
  const springFriClose = evaluateSession('ny', utc('2026-03-06T21:00:00Z'));
  assert.equal(springFriClose.open, false);
  assert.equal(springFriClose.tzAbbr, 'EST');
  assert.equal(springFriClose.nextAt, utc('2026-03-09T13:30:00Z'));
  assert.equal(springFriClose.remainingMs, 64 * HR + 30 * MIN);
  assert.equal(springFriClose.countdownLong, '2d 16h 30m');

  // 30m before clock jump (Sun 01:30 EST = 06:30Z) -> 31h 00m to Mon 13:30Z
  const beforeJump = evaluateSession('ny', utc('2026-03-08T06:30:00Z'));
  assert.equal(beforeJump.tzAbbr, 'EST');
  assert.equal(beforeJump.isDst, false);
  assert.equal(beforeJump.localHM, '01:30');
  assert.equal(beforeJump.remainingMs, 31 * HR);

  // 30m after clock jump (Sun 03:30 EDT = 07:30Z) -> 30h 00m to Mon 13:30Z (exactly 1h less)
  const afterJump = evaluateSession('ny', utc('2026-03-08T07:30:00Z'));
  assert.equal(afterJump.tzAbbr, 'EDT');
  assert.equal(afterJump.isDst, true);
  assert.equal(afterJump.localHM, '03:30');
  assert.equal(afterJump.remainingMs, 30 * HR);

  // Monday open at 09:30 EDT = 13:30Z, closes at 16:00 EDT = 20:00Z (6h 30m)
  const monOpen = evaluateSession('ny', utc('2026-03-09T13:30:00Z'));
  assert.equal(monOpen.open, true);
  assert.equal(monOpen.tzAbbr, 'EDT');
  assert.equal(monOpen.nextAt, utc('2026-03-09T20:00:00Z'));
  assert.equal(monOpen.remainingMs, 6 * HR + 30 * MIN);
});

test('US fall back (2026-11-01 06:00 UTC): New York weekend countdown is 66h 30m and repeated 01:30 stays monotonic', () => {
  // Fri 2026-10-30 16:00 EDT (20:00Z) -> Mon 2026-11-02 09:30 EST (14:30Z) = 66h 30m
  const fallFriClose = evaluateSession('ny', utc('2026-10-30T20:00:00Z'));
  assert.equal(fallFriClose.open, false);
  assert.equal(fallFriClose.tzAbbr, 'EDT');
  assert.equal(fallFriClose.isDst, true);
  assert.equal(fallFriClose.nextAt, utc('2026-11-02T14:30:00Z'));
  assert.equal(fallFriClose.remainingMs, 66 * HR + 30 * MIN);
  assert.equal(fallFriClose.countdownLong, '2d 18h 30m');

  // First 01:30 (Sun 01:30 EDT = 05:30Z) -> 33h 00m to Mon 14:30Z
  const first0130 = evaluateSession('ny', utc('2026-11-01T05:30:00Z'));
  assert.equal(first0130.tzAbbr, 'EDT');
  assert.equal(first0130.localHM, '01:30');
  assert.equal(first0130.remainingMs, 33 * HR);

  // Second 01:30 (Sun 01:30 EST = 06:30Z) -> 32h 00m to Mon 14:30Z
  const second0130 = evaluateSession('ny', utc('2026-11-01T06:30:00Z'));
  assert.equal(second0130.tzAbbr, 'EST');
  assert.equal(second0130.localHM, '01:30');
  assert.equal(second0130.remainingMs, 32 * HR);

  // Monday 09:29 EST (14:29Z) is still closed; 09:30 EST (14:30Z) is open until 21:00Z
  const preOpen = evaluateSession('ny', utc('2026-11-02T14:29:00Z'));
  assert.equal(preOpen.open, false);
  assert.equal(preOpen.remainingMs, MIN);

  const monOpen = evaluateSession('ny', utc('2026-11-02T14:30:00Z'));
  assert.equal(monOpen.open, true);
  assert.equal(monOpen.tzAbbr, 'EST');
  assert.equal(monOpen.nextAt, utc('2026-11-02T21:00:00Z'));
  assert.equal(monOpen.remainingMs, 6 * HR + 30 * MIN);
});

test('CME Globex across normal weekend (49h), US spring forward (48h), and US fall back (50h)', () => {
  // Normal winter weekend: Fri 2026-02-20 17:00 EST (22:00Z) -> Sun 2026-02-22 18:00 EST (23:00Z) = 49h
  const normal = evaluateSession('cme', utc('2026-02-20T22:00:00Z'));
  assert.equal(normal.open, false);
  assert.equal(normal.state, 'weekend');
  assert.equal(normal.nextAt, utc('2026-02-22T23:00:00Z'));
  assert.equal(normal.remainingMs, 49 * HR);

  // Spring forward weekend: Fri 2026-03-06 17:00 EST (22:00Z) -> Sun 2026-03-08 18:00 EDT (22:00Z) = 48h
  const springClose = evaluateSession('cme', utc('2026-03-06T22:00:00Z'));
  assert.equal(springClose.open, false);
  assert.equal(springClose.nextAt, utc('2026-03-08T22:00:00Z'));
  assert.equal(springClose.remainingMs, 48 * HR);

  // Sun 01:30 EST (06:30Z) before spring forward -> 15h 30m until 22:00Z
  const springBefore = evaluateSession('cme', utc('2026-03-08T06:30:00Z'));
  assert.equal(springBefore.remainingMs, 15 * HR + 30 * MIN);

  // Sun 18:00 EDT (22:00Z) -> opens for 23h until Mon 17:00 EDT (21:00Z)
  const springOpen = evaluateSession('cme', utc('2026-03-08T22:00:00Z'));
  assert.equal(springOpen.open, true);
  assert.equal(springOpen.state, 'open');
  assert.equal(springOpen.nextAt, utc('2026-03-09T21:00:00Z'));
  assert.equal(springOpen.remainingMs, 23 * HR);

  // Mon 17:30 EDT (21:30Z) -> daily maintenance halt, reopens in 30m at 22:00Z
  const maint = evaluateSession('cme', utc('2026-03-09T21:30:00Z'));
  assert.equal(maint.open, false);
  assert.equal(maint.state, 'maintenance');
  assert.equal(maint.nextEvent, 'reopen');
  assert.equal(maint.nextAt, utc('2026-03-09T22:00:00Z'));
  assert.equal(maint.remainingMs, 30 * MIN);

  // Fall back weekend: Fri 2026-10-30 17:00 EDT (21:00Z) -> Sun 2026-11-01 18:00 EST (23:00Z) = 50h
  const fallClose = evaluateSession('cme', utc('2026-10-30T21:00:00Z'));
  assert.equal(fallClose.open, false);
  assert.equal(fallClose.nextAt, utc('2026-11-01T23:00:00Z'));
  assert.equal(fallClose.remainingMs, 50 * HR);

  // Sun 01:30 EDT (05:30Z) -> 17h 30m; Sun 01:30 EST (06:30Z) -> 16h 30m
  assert.equal(evaluateSession('cme', utc('2026-11-01T05:30:00Z')).remainingMs, 17 * HR + 30 * MIN);
  assert.equal(evaluateSession('cme', utc('2026-11-01T06:30:00Z')).remainingMs, 16 * HR + 30 * MIN);

  // Sun 18:00 EST (23:00Z) -> opens for 23h until Mon 17:00 EST (22:00Z)
  const fallOpen = evaluateSession('cme', utc('2026-11-01T23:00:00Z'));
  assert.equal(fallOpen.open, true);
  assert.equal(fallOpen.nextAt, utc('2026-11-02T22:00:00Z'));
  assert.equal(fallOpen.remainingMs, 23 * HR);
});

test('UK/London spring forward (2026-03-29 01:00 UTC) and fall back (2026-10-25 01:00 UTC)', () => {
  // Normal GMT weekend: Fri 2026-02-20 16:30 GMT (16:30Z) -> Mon 2026-02-23 08:00 GMT (08:00Z) = 63h 30m
  assert.equal(evaluateSession('london', utc('2026-02-20T16:30:00Z')).remainingMs, 63 * HR + 30 * MIN);

  // UK spring forward weekend: Fri 2026-03-27 16:30 GMT (16:30Z) -> Mon 2026-03-30 08:00 BST (07:00Z) = 62h 30m
  const ukSpring = evaluateSession('london', utc('2026-03-27T16:30:00Z'));
  assert.equal(ukSpring.open, false);
  assert.equal(ukSpring.tzAbbr, 'GMT');
  assert.equal(ukSpring.nextAt, utc('2026-03-30T07:00:00Z'));
  assert.equal(ukSpring.remainingMs, 62 * HR + 30 * MIN);

  // Sun 00:30 GMT (00:30Z) -> 30h 30m; Sun 02:30 BST (01:30Z) -> 29h 30m
  const ukBeforeSpring = evaluateSession('london', utc('2026-03-29T00:30:00Z'));
  assert.equal(ukBeforeSpring.tzAbbr, 'GMT');
  assert.equal(ukBeforeSpring.localHM, '00:30');
  assert.equal(ukBeforeSpring.remainingMs, 30 * HR + 30 * MIN);

  const ukAfterSpring = evaluateSession('london', utc('2026-03-29T01:30:00Z'));
  assert.equal(ukAfterSpring.tzAbbr, 'BST');
  assert.equal(ukAfterSpring.isDst, true);
  assert.equal(ukAfterSpring.localHM, '02:30');
  assert.equal(ukAfterSpring.remainingMs, 29 * HR + 30 * MIN);

  // Mon 08:00 BST (07:00Z) -> open until 16:30 BST (15:30Z) = 8h 30m
  const ukMonBst = evaluateSession('london', utc('2026-03-30T07:00:00Z'));
  assert.equal(ukMonBst.open, true);
  assert.equal(ukMonBst.tzAbbr, 'BST');
  assert.equal(ukMonBst.nextAt, utc('2026-03-30T15:30:00Z'));
  assert.equal(ukMonBst.remainingMs, 8 * HR + 30 * MIN);

  // UK fall back weekend: Fri 2026-10-23 16:30 BST (15:30Z) -> Mon 2026-10-26 08:00 GMT (08:00Z) = 64h 30m
  const ukFall = evaluateSession('london', utc('2026-10-23T15:30:00Z'));
  assert.equal(ukFall.open, false);
  assert.equal(ukFall.tzAbbr, 'BST');
  assert.equal(ukFall.nextAt, utc('2026-10-26T08:00:00Z'));
  assert.equal(ukFall.remainingMs, 64 * HR + 30 * MIN);

  // Sun 01:30 BST (00:30Z) -> 31h 30m; Sun 01:30 GMT (01:30Z) -> 30h 30m
  const ukFirst0130 = evaluateSession('london', utc('2026-10-25T00:30:00Z'));
  assert.equal(ukFirst0130.tzAbbr, 'BST');
  assert.equal(ukFirst0130.localHM, '01:30');
  assert.equal(ukFirst0130.remainingMs, 31 * HR + 30 * MIN);

  const ukSecond0130 = evaluateSession('london', utc('2026-10-25T01:30:00Z'));
  assert.equal(ukSecond0130.tzAbbr, 'GMT');
  assert.equal(ukSecond0130.isDst, false);
  assert.equal(ukSecond0130.localHM, '01:30');
  assert.equal(ukSecond0130.remainingMs, 30 * HR + 30 * MIN);

  // Mon 08:00 GMT (08:00Z) -> open until 16:30 GMT (16:30Z)
  const ukMonGmt = evaluateSession('london', utc('2026-10-26T08:00:00Z'));
  assert.equal(ukMonGmt.open, true);
  assert.equal(ukMonGmt.nextAt, utc('2026-10-26T16:30:00Z'));
});

test('transatlantic DST mismatch weeks keep NY EDT and London GMT independent', () => {
  // 2026-03-18: US is already EDT (UTC-4), UK is still GMT (UTC+0)
  // At 13:30Z: NY is 09:30 EDT (open!), London is 13:30 GMT (open, 3h left until 16:30 GMT)
  const march = evaluateAllSessions(utc('2026-03-18T13:30:00Z'));
  const nyM = march.find(s => s.id === 'ny');
  const lonM = march.find(s => s.id === 'london');
  assert.equal(nyM.open, true);
  assert.equal(nyM.tzAbbr, 'EDT');
  assert.equal(lonM.open, true);
  assert.equal(lonM.tzAbbr, 'GMT');
  assert.equal(lonM.remainingMs, 3 * HR);

  // 2026-10-28: UK already fell back to GMT (UTC+0), US is still EDT (UTC-4)
  const oct = evaluateAllSessions(utc('2026-10-28T13:30:00Z'));
  const nyO = oct.find(s => s.id === 'ny');
  const lonO = oct.find(s => s.id === 'london');
  assert.equal(nyO.open, true);
  assert.equal(nyO.tzAbbr, 'EDT');
  assert.equal(lonO.open, true);
  assert.equal(lonO.tzAbbr, 'GMT');
  assert.equal(lonO.remainingMs, 3 * HR);
});

test('Tokyo has no DST and observes TSE morning, lunch break (11:30-12:30 JST), and afternoon sessions', () => {
  for (const date of ['2026-01-14', '2026-07-15']) {
    const morning = evaluateSession('tokyo', utc(`${date}T00:00:00Z`));
    assert.equal(morning.open, true);
    assert.equal(morning.tzAbbr, 'JST');
    assert.equal(morning.isDst, false);
    assert.equal(morning.localHM, '09:00');
    assert.equal(morning.nextEvent, 'break');
    assert.equal(morning.nextAt, utc(`${date}T02:30:00Z`));
    assert.equal(morning.remainingMs, 2 * HR + 30 * MIN);

    const lunch = evaluateSession('tokyo', utc(`${date}T03:00:00Z`));
    assert.equal(lunch.open, false);
    assert.equal(lunch.state, 'break');
    assert.equal(lunch.nextEvent, 'reopen');
    assert.equal(lunch.nextAt, utc(`${date}T03:30:00Z`));
    assert.equal(lunch.remainingMs, 30 * MIN);

    const afternoon = evaluateSession('tokyo', utc(`${date}T03:30:00Z`));
    assert.equal(afternoon.open, true);
    assert.equal(afternoon.nextEvent, 'close');
    assert.equal(afternoon.nextAt, utc(`${date}T06:30:00Z`));
    assert.equal(afternoon.remainingMs, 3 * HR);

    const closed = evaluateSession('tokyo', utc(`${date}T06:30:00Z`));
    assert.equal(closed.open, false);
    assert.equal(closed.state, 'closed');
    assert.equal(closed.remainingMs, 17 * HR + 30 * MIN);
  }

  // Weekend: Fri 2026-01-16 15:30 JST (06:30Z) -> Mon 2026-01-19 09:00 JST (00:00Z) = 65h 30m
  const friClose = evaluateSession('tokyo', utc('2026-01-16T06:30:00Z'));
  assert.equal(friClose.open, false);
  assert.equal(friClose.nextAt, utc('2026-01-19T00:00:00Z'));
  assert.equal(friClose.remainingMs, 65 * HR + 30 * MIN);
});

test('NSE uses nse-hours.js dated closes (15:30 cash, 15:30/15:40/15:45 F&O) without hard-coding', () => {
  // Before 2026-08-03: both cash and F&O close at 15:30 IST (10:00Z)
  const junCash = evaluateSession('nse', utc('2026-06-15T09:55:00Z'), { nseFutures: false });
  assert.equal(junCash.open, true);
  assert.equal(junCash.nextAt, utc('2026-06-15T10:00:00Z'));
  assert.equal(junCash.remainingMs, 5 * MIN);
  assert.equal(evaluateSession('nse', utc('2026-06-15T10:00:00Z'), { nseFutures: true }).open, false);

  // 2026-09-15 (between 2026-08-03 and 2026-12-06): cash closes 15:30 IST (10:00Z), F&O closes 15:40 IST (10:10Z)
  assert.equal(evaluateSession('nse', utc('2026-09-15T10:05:00Z'), { nseFutures: false }).open, false);
  const sepFo = evaluateSession('nse', utc('2026-09-15T10:05:00Z'), { symbolMeta: { root: 'NIFTY' } });
  assert.equal(sepFo.open, true);
  assert.equal(sepFo.venue, 'NSE F&O');
  assert.equal(sepFo.nextAt, utc('2026-09-15T10:10:00Z'));
  assert.equal(sepFo.remainingMs, 5 * MIN);

  // 2026-12-30 (on/after 2026-12-07): cash closes 15:30 IST, F&O closes 15:45 IST (10:15Z)
  assert.equal(evaluateSession('nse', utc('2026-12-30T10:10:00Z'), { symbolMeta: { root: 'NIFTY_SPOT', kind: 'INDEX' } }).open, false);
  const decFo = evaluateSession('nse', utc('2026-12-30T10:10:00Z'), { symbolMeta: { root: 'NIFTY', kind: 'FUT' } });
  assert.equal(decFo.open, true);
  assert.equal(decFo.nextAt, utc('2026-12-30T10:15:00Z'));
  assert.equal(decFo.remainingMs, 5 * MIN);
  assert.equal(evaluateSession('nse', utc('2026-12-30T10:15:00Z'), { nseFutures: true }).open, false);
});

test('NSE holidays: weekday closure skips to next trading day; Sunday Muhurat special session opens', () => {
  // Fri 2026-01-23 15:30 IST (10:00Z) -> skips Sat, Sun, Mon Republic Day -> Tue 2026-01-27 09:15 IST (03:45Z) = 89h 45m
  const fri = evaluateSession('nse', utc('2026-01-23T10:00:00Z'), { holidays: HOLIDAYS });
  assert.equal(fri.open, false);
  assert.equal(fri.nextAt, utc('2026-01-27T03:45:00Z'));
  assert.equal(fri.remainingMs, 89 * HR + 45 * MIN);
  assert.equal(fri.nextHoliday?.name, 'Republic Day');

  // Mon 2026-01-26 11:00 IST (05:30Z): holiday state, 22h 15m to Tue 09:15 IST
  const hol = evaluateSession('nse', utc('2026-01-26T05:30:00Z'), { holidays: HOLIDAYS });
  assert.equal(hol.open, false);
  assert.equal(hol.state, 'holiday');
  assert.equal(hol.holiday?.name, 'Republic Day');
  assert.equal(hol.remainingMs, 22 * HR + 15 * MIN);

  // Sun 2026-11-08 Diwali Muhurat 18:00-19:00 IST (12:30Z-13:30Z)
  const beforeSpecial = evaluateSession('nse', utc('2026-11-08T12:00:00Z'), { holidays: HOLIDAYS });
  assert.equal(beforeSpecial.open, false);
  assert.equal(beforeSpecial.nextAt, utc('2026-11-08T12:30:00Z'));
  assert.equal(beforeSpecial.remainingMs, 30 * MIN);

  const duringSpecial = evaluateSession('nse', utc('2026-11-08T12:45:00Z'), { holidays: HOLIDAYS });
  assert.equal(duringSpecial.open, true);
  assert.equal(duringSpecial.state, 'special');
  assert.equal(duringSpecial.nextAt, utc('2026-11-08T13:30:00Z'));
  assert.equal(duringSpecial.remainingMs, 45 * MIN);

  // Unannounced Sunday special session (2026-11-15) remains closed and opens Mon 09:15 IST
  const unannounced = evaluateSession('nse', utc('2026-11-15T12:30:00Z'), { holidays: HOLIDAYS });
  assert.equal(unannounced.open, false);
  assert.equal(unannounced.nextAt, utc('2026-11-16T03:45:00Z'));
});

test('CME holidays use exchange timezone (America/Chicago) and respect product filters', () => {
  // MLK Day 2026-01-19 (Mon): equity closes early at 12:00 CT = 13:00 EST = 18:00Z, reopens 17:00 CT = 18:00 EST = 23:00Z
  const eqOpen = evaluateSession('cme', utc('2026-01-19T16:00:00Z'), { holidays: HOLIDAYS, cmeProduct: 'equity' });
  assert.equal(eqOpen.open, true);
  assert.equal(eqOpen.state, 'early-close');
  assert.equal(eqOpen.nextAt, utc('2026-01-19T18:00:00Z'));
  assert.equal(eqOpen.remainingMs, 2 * HR);

  const eqClosed = evaluateSession('cme', utc('2026-01-19T19:00:00Z'), { holidays: HOLIDAYS, cmeProduct: 'equity' });
  assert.equal(eqClosed.open, false);
  assert.equal(eqClosed.state, 'holiday');
  assert.equal(eqClosed.nextEvent, 'reopen');
  assert.equal(eqClosed.nextAt, utc('2026-01-19T23:00:00Z'));
  assert.equal(eqClosed.remainingMs, 4 * HR);

  // Metals is NOT in products: ['equity'], so it remains open until regular 17:00 EST (22:00Z)
  const metalsOpen = evaluateSession('cme', utc('2026-01-19T19:00:00Z'), { holidays: HOLIDAYS, cmeProduct: 'metals' });
  assert.equal(metalsOpen.open, true);
  assert.equal(metalsOpen.state, 'open');
  assert.equal(metalsOpen.nextAt, utc('2026-01-19T22:00:00Z'));

  // Christmas Day 2026-12-25 (Fri) closed:
  // Thu 17:30 EST (22:30Z) should be Holiday (not 30m maintenance) with 72h 30m until Sun 18:00 EST (23:00Z)
  const thuEve = evaluateSession('cme', utc('2026-12-24T22:30:00Z'), { holidays: HOLIDAYS });
  assert.equal(thuEve.open, false);
  assert.equal(thuEve.state, 'holiday');
  assert.equal(thuEve.holiday?.name, 'Christmas Day');
  assert.equal(thuEve.nextAt, utc('2026-12-27T23:00:00Z'));
  assert.equal(thuEve.remainingMs, 72 * HR + 30 * MIN);

  // Fri Christmas morning 10:00 EST (15:00Z): Holiday, 56h to Sun 23:00Z
  const xmas = evaluateSession('cme', utc('2026-12-25T15:00:00Z'), { holidays: HOLIDAYS });
  assert.equal(xmas.open, false);
  assert.equal(xmas.state, 'holiday');
  assert.equal(xmas.remainingMs, 56 * HR);

  // New Year's Day 2026-01-01 (Thu, closed, reopen 17:00 CT = 23:00Z):
  // Wed 2025-12-31 18:30 EST (23:30Z) is trade date 2026-01-01 -> CLOSED for New Year's Day, reopens Thu 23:00Z (23h 30m)
  const nye = evaluateSession('cme', utc('2025-12-31T23:30:00Z'), { holidays: HOLIDAYS });
  assert.equal(nye.open, false);
  assert.equal(nye.state, 'holiday');
  assert.equal(nye.holiday?.name, "New Year's Day");
  assert.equal(nye.nextAt, utc('2026-01-01T23:00:00Z'));
  assert.equal(nye.remainingMs, 23 * HR + 30 * MIN);

  // Thu 2026-01-01 18:00 EST (23:00Z) -> OPEN (Friday trade date)
  const nydReopen = evaluateSession('cme', utc('2026-01-01T23:00:00Z'), { holidays: HOLIDAYS });
  assert.equal(nydReopen.open, true);
});

test('NYSE, LSE, and TSE holidays (closed, early-close, multi-day Golden Week) are honored', () => {
  // NYSE early close 2026-11-27 13:00 EST (18:00Z)
  const nyEarly = evaluateSession('ny', utc('2026-11-27T17:00:00Z'), { holidays: HOLIDAYS });
  assert.equal(nyEarly.open, true);
  assert.equal(nyEarly.state, 'early-close');
  assert.equal(nyEarly.nextAt, utc('2026-11-27T18:00:00Z'));
  assert.equal(nyEarly.remainingMs, HR);

  // LSE bank holiday 2026-05-04 (Mon) -> opens Tue 2026-05-05 08:00 BST (07:00Z)
  const lseHol = evaluateSession('london', utc('2026-05-04T10:00:00Z'), { holidays: HOLIDAYS });
  assert.equal(lseHol.open, false);
  assert.equal(lseHol.state, 'holiday');
  assert.equal(lseHol.nextAt, utc('2026-05-05T07:00:00Z'));
  assert.equal(lseHol.remainingMs, 21 * HR);

  // TSE consecutive holidays Mon 2026-05-04 & Tue 2026-05-05 -> skips both to Wed 2026-05-06 09:00 JST (00:00Z)
  const tseHol = evaluateSession('tokyo', utc('2026-05-04T02:00:00Z'), { holidays: HOLIDAYS });
  assert.equal(tseHol.open, false);
  assert.equal(tseHol.state, 'holiday');
  assert.equal(tseHol.nextAt, utc('2026-05-06T00:00:00Z'));
  assert.equal(tseHol.remainingMs, 46 * HR);
});

test('live marketStatus overrides and missing holiday year warnings behave accurately', () => {
  // Missing year in provided calendar warns honestly
  const partialHolidays = {
    exchanges: {
      NSE: { exchange: 'NSE', timezone: 'Asia/Kolkata', years: { '2025': { status: 'published', days: [] } } },
    },
  };
  const warned = evaluateSession('nse', utc('2026-06-15T06:00:00Z'), { holidays: partialHolidays });
  assert.equal(warned.calendarStatus, 'unloaded-year');
  assert.equal(warned.warning, '2026 holidays not loaded');

  // Live server CME holiday closes only equity, not metals
  const status = { cmeMarket: { equity: { holiday: true, name: 'Christmas Day' }, metals: { holiday: false } } };
  const cmeEq = evaluateSession('cme', utc('2026-12-25T15:00:00Z'), { marketStatus: status, cmeProduct: 'equity' });
  const cmeMet = evaluateSession('cme', utc('2026-12-25T15:00:00Z'), { marketStatus: status, cmeProduct: 'metals' });
  assert.equal(cmeEq.open, false);
  assert.equal(cmeEq.state, 'holiday');
  assert.equal(cmeMet.open, true);

  // Live server Dhan special session opens NSE on Sunday
  const dhanStatus = {
    dhan: { market: { date: '2026-11-08', kind: 'special', holiday: false, open: true, openMinute: 860, closeMinute: 940 } },
  };
  const nseLiveSpecial = evaluateSession('nse', utc('2026-11-08T09:30:00Z'), { marketStatus: dhanStatus });
  assert.equal(nseLiveSpecial.open, true);
  assert.equal(nseLiveSpecial.state, 'special');
});

test('formatCountdown, addDays, parseClock, localToUtc, and utcDaySegments edge cases', () => {
  assert.equal(formatCountdown(0), '0s');
  assert.equal(formatCountdown(-5000), '0s');
  assert.equal(formatCountdown(500), '1s');
  assert.equal(formatCountdown(45000), '45s');
  assert.equal(formatCountdown(60000), '1m 00s');
  assert.equal(formatCountdown(90 * MIN), '1h 30m');
  assert.equal(formatCountdown(90 * MIN, { long: true }), '1h 30m 00s');
  assert.equal(formatCountdown(48 * HR), '2d 0h');
  assert.equal(formatCountdown(64 * HR + 30 * MIN, { long: true }), '2d 16h 30m');

  assert.equal(addDays('2024-02-28', 1), '2024-02-29'); // leap year
  assert.equal(addDays('2026-12-31', 1), '2027-01-01'); // year boundary
  assert.equal(parseClock('09:15'), 555);
  assert.equal(parseClock('25:00'), null);
  assert.equal(localToUtc('America/New_York', '2026-03-08', 180), utc('2026-03-08T07:00:00Z'));

  // UTC day segments for CME on a regular Tuesday in EDT: 00:00-21:00Z and 22:00-24:00Z
  const cmeSegs = utcDaySegments('cme', utc('2026-06-16T12:00:00Z'));
  assert.equal(cmeSegs.length, 2);
  assert.equal(cmeSegs[0].startFrac, 0);
  assert.equal(cmeSegs[0].endFrac, 21 / 24);
  assert.equal(cmeSegs[1].startFrac, 22 / 24);
  assert.equal(cmeSegs[1].endFrac, 1);
});

test('summer CME early close (CDT) and 2025 DST clock changes match hand-worked UTC times', () => {
  // 2026-07-03 (Fri, CDT = UTC-5): 12:00 CDT = 13:00 EDT = 17:00 UTC (1h earlier in UTC than winter 12:00 CST = 18:00 UTC)
  const julOpen = evaluateSession('cme', utc('2026-07-03T16:00:00Z'), { holidays: HOLIDAYS, cmeProduct: 'equity' });
  assert.equal(julOpen.open, true);
  assert.equal(julOpen.state, 'early-close');
  assert.equal(julOpen.nextAt, utc('2026-07-03T17:00:00Z'));
  assert.equal(julOpen.remainingMs, HR);
  // After early close on Fri 2026-07-03 17:00Z -> next open Sun 2026-07-05 18:00 EDT (22:00Z) = 53h
  const julClosed = evaluateSession('cme', utc('2026-07-03T17:00:00Z'), { holidays: HOLIDAYS, cmeProduct: 'equity' });
  assert.equal(julClosed.open, false);
  assert.equal(julClosed.nextAt, utc('2026-07-05T22:00:00Z'));
  assert.equal(julClosed.remainingMs, 53 * HR);

  // 2025 US spring forward (Sun 2025-03-09 07:00Z) & fall back (Sun 2025-11-02 06:00Z)
  assert.equal(evaluateSession('cme', utc('2025-03-07T22:00:00Z')).remainingMs, 48 * HR);
  assert.equal(evaluateSession('cme', utc('2025-10-31T21:00:00Z')).remainingMs, 50 * HR);

  // 2025 UK spring forward (Sun 2025-03-30 01:00Z) & fall back (Sun 2025-10-26 01:00Z)
  assert.equal(evaluateSession('london', utc('2025-03-28T16:30:00Z')).remainingMs, 62 * HR + 30 * MIN);
  assert.equal(evaluateSession('london', utc('2025-10-24T15:30:00Z')).remainingMs, 64 * HR + 30 * MIN);
});
