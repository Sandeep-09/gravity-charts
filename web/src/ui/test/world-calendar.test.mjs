import test from 'node:test';
import assert from 'node:assert/strict';
import { daysFor, monthStart, forSymbol, typicalMoves, parseCalendar } from '../../data/world-calendar.js';

test('the week strip begins Monday, even on Sundays, and months include leap days', () => {
  assert.equal(daysFor('2027-01-03')[0], '2026-12-28');
  assert.equal(monthStart('2026-12-31', 1), '2027-01-01');
  assert.ok(daysFor('2028-02-01', true).includes('2028-02-29'));
  assert.equal(daysFor('2026-03-31', true).length, 42);
});

test('calendar CSV supports quotes, commas, CRLF, and lines inside cells with JSON round trip', () => {
  const rows = parseCalendar('\uFEFFdate,type,title,country,actual\r\n2026-01-10,country,"One, ""two""\nthree",UK,0\r\n');
  assert.equal(rows[0].title, 'One, "two"\nthree');
  assert.equal(rows[0].actual, '0');
  assert.deepEqual(parseCalendar(JSON.stringify(rows)), rows);
});

test('invalid or ambiguous calendars are rejected before storage', () => {
  for (const row of ['2026-02-29,ipo,Title','2026-01-01,earnings,Title','2026-01-01,country,Title','2026-01-01,other,Title','2026-01-01,ipo,"Title','2026-01-01,ipo,Title,extra']) {
    assert.throws(() => parseCalendar('date,type,title\n' + row));
  }
  assert.throws(() => parseCalendar('date,type,title,title\n2026-01-01,ipo,a,a'));
  assert.throws(() => parseCalendar('[]'));
});

test('earnings filters match aliases and the median excludes same-day figures, other symbols and the future', () => {
  const rows = parseCalendar('date,type,title,symbol,movePct,typicalMovePct\n' +
    '2026-03-01,earnings,Test,XYZ,5,\n2026-01-01,earnings,Test,xyz,-3%,\n2026-01-01,earnings,Test,ABC,8,\n2026-02-01,earnings,Test,XYZ,2,\n2026-03-01,earnings,Test,XYZ,,\n2026-04-01,earnings,Test,XYZ,,4');
  const moves = typicalMoves(rows);
  assert.ok(forSymbol(rows[0], 'EQ:XYZ'));
  assert.ok(forSymbol(rows[0], 'FUT:OTHER', {underlying:'XYZ'}));
  assert.ok(!forSymbol(rows[0], 'EQ:ABC'));
  assert.equal(moves.has(rows[2]), false);
  assert.deepEqual(moves.get(rows[4]), {pct:2.5,count:2});
  assert.deepEqual(moves.get(rows[5]), {pct:4,count:0});
});
