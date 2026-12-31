import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { HolidayCalendar, calendars, cmeSession, holidaysPayload, validateCalendar } from '../src/holidays.js';
import { nseSession } from '../src/nse-session.js';

const ist = s => Date.parse(s + '+05:30'), utc = s => Date.parse(s + 'Z');
const source = [{ title: 'Circular', url: 'https://example.com/c.pdf', kind: 'official' }];
const file = (years, extra = {}) => ({ exchange: 'NSE', timezone: 'Asia/Kolkata', years, ...extra });
const year = (days, extra = {}) => ({ status: 'published', verifiedAt: '2026-12-30', sources: source, days, ...extra });
const holiday = date => ({ date, name: 'Test holiday', type: 'closed' });
function temp(t, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holidays-')), p = path.join(dir, 'nse.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = c => { fs.writeFileSync(p + '.tmp', typeof c === 'string' ? c : JSON.stringify(c)); fs.renameSync(p + '.tmp', p); };
  if (content !== undefined) write(content);
  const logs = [];
  return { p, write, logs, open: () => new HolidayCalendar({ path: p, exchange: 'NSE', timezone: 'Asia/Kolkata', checkMs: 0, log: m => logs.push(m) }) };
}

test('shipped calendars are valid and cover 2026 and 2027', () => {
  for (const c of Object.values(calendars)) {
    assert.equal(c.error, null);
    assert.deepEqual(validateCalendar(JSON.parse(fs.readFileSync(c.path, 'utf8'))), []);
    assert.deepEqual(Object.keys(c.data.years), ['2026', '2027']);
  }
  assert.equal(calendars.NSE.yearStatus(2027), 'published');
  assert.equal(calendars.CME.yearStatus(2027), 'provisional');
});

test('NSE 2027 has the ten weekday holidays from the circular', () => {
  const days = calendars.NSE.data.years[2027].days.map(d => calendars.NSE.day(d.date)).filter(d => !d.weekend).map(d => d.date);
  assert.deepEqual(days, ['2027-01-26', '2027-03-10', '2027-03-22', '2027-03-26', '2027-04-14', '2027-04-15', '2027-04-19', '2027-05-17', '2027-06-16', '2027-10-29']);
  assert.equal(calendars.NSE.isTradingDay('2027-10-29'), false);
});

test('NSE sessions: regular day, weekend and holiday', () => {
  assert.equal(nseSession(ist('2027-01-25T09:14:59')).open, false);
  assert.equal(nseSession(ist('2027-01-25T09:15:00')).open, true);
  assert.equal(nseSession(ist('2027-01-25T15:30:00')).open, false);
  assert.equal(nseSession(ist('2027-01-23T11:00:00')).state, 'Market closed');
  const republic = nseSession(ist('2027-01-26T11:00:00'));
  assert.deepEqual([republic.open, republic.holiday, republic.state, republic.name], [false, true, 'Market holiday', 'Republic Day']);
});

test('NSE special sessions open on their own clock', () => {
  assert.equal(nseSession(ist('2026-02-01T11:00:00')).state, 'Special session');
  assert.equal(nseSession(ist('2026-11-08T11:00:00')).open, false);
  assert.equal(nseSession(ist('2026-11-08T14:20:00')).open, true);
  assert.equal(nseSession(ist('2026-11-08T15:40:00')).open, false);
  const pending = nseSession(ist('2027-10-29T14:30:00'));
  assert.deepEqual([pending.open, pending.holiday, pending.kind], [false, true, 'special']);
});

test('NSE early close ends the session early', t => {
  const c = temp(t, file({ 2027: year([{ date: '2027-02-02', name: 'Short day', type: 'early-close', close: '13:00' }]) })).open();
  assert.equal(nseSession(ist('2027-02-02T12:59:00'), c).open, true);
  assert.equal(nseSession(ist('2027-02-02T13:00:00'), c).open, false);
});

test('a missing year is reported and never confirmed as a trading day', t => {
  const c = temp(t, file({ 2027: year([holiday('2027-01-26')]), 2028: { status: 'not-published' } })).open();
  for (const y of [2028, 2029]) {
    const s = nseSession(ist(`${y}-01-26T11:00:00`), c);
    assert.deepEqual([s.open, s.holiday, s.calendar, s.kind], [true, null, 'missing', 'unknown']);
    assert.match(s.warning, new RegExp(y));
    assert.equal(c.isTradingDay(`${y}-01-26`), null);
  }
  assert.deepEqual(c.nextTradingDay('2027-12-31'), { date: '2028-01-03', confirmed: false });
  assert.deepEqual(c.nextTradingDay('2027-01-25'), { date: '2027-01-27', confirmed: true });
  assert.deepEqual(c.warnings(ist('2028-01-05T10:00:00')).map(w => w.code), ['calendar-missing']);
  assert.deepEqual(c.warnings(ist('2027-12-01T10:00:00')).map(w => w.code), ['calendar-next-missing']);
  assert.deepEqual(c.warnings(ist('2027-11-30T10:00:00')), []);
});

test('the calendar year rolls over at IST midnight', t => {
  const c = temp(t, file({ 2027: year([holiday('2027-01-01')]) })).open();
  const before = nseSession(utc('2026-12-31T18:29:59'), c), after = nseSession(utc('2026-12-31T18:30:00'), c);
  assert.deepEqual([before.date, before.calendar, before.holiday], ['2026-12-31', 'missing', null]);
  assert.deepEqual([after.date, after.calendar, after.holiday], ['2027-01-01', 'published', true]);
  assert.equal(c.payload(utc('2026-12-31T18:30:00')).today.date, '2027-01-01');
});

test('bad files at startup report missing instead of crashing', t => {
  for (const content of ['{ broken', undefined, file({ 2027: year([]) })]) {
    const f = temp(t, content), c = f.open();
    assert.ok(c.error); assert.equal(f.logs.length, 1);
    assert.equal(c.yearStatus(2027), 'missing');
    assert.deepEqual(c.warnings(ist('2027-02-01T10:00:00')).map(w => w.code), ['calendar-error', 'calendar-missing']);
  }
});

test('hot reload picks up edits and keeps the last good calendar on a bad edit', t => {
  const f = temp(t, file({ 2027: year([holiday('2027-02-02')]) })), c = f.open(), at = ist('2027-02-03T11:00:00');
  assert.equal(nseSession(at, c).open, true);
  f.write(file({ 2027: year([holiday('2027-02-02'), holiday('2027-02-03')]) }));
  assert.equal(nseSession(at, c).holiday, true);
  f.write('{ half written');
  assert.equal(nseSession(at, c).holiday, true); nseSession(at, c);
  assert.ok(c.error); assert.equal(f.logs.length, 1);
  f.write(file({ 2027: year([holiday('2027-02-02')]) }));
  assert.equal(nseSession(at, c).open, true); assert.equal(c.error, null);
});

test('legacy date lists and GC_NSE_HOLIDAYS still work', t => {
  const f = temp(t, { source: 'https://www.nseindia.com/x', verifiedAt: '2026-10-25', dates: ['2026-11-10'] }), c = f.open();
  assert.equal(c.day('2026-11-10').kind, 'closed'); assert.equal(c.yearStatus(2027), 'missing');
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `const {nseSession}=await import(${JSON.stringify(new URL('../src/nse-session.js', import.meta.url).href)});console.log(nseSession(${ist('2026-11-10T11:00:00')}).state)`], { env: { ...process.env, GC_NSE_HOLIDAYS: f.p }, encoding: 'utf8' });
  assert.equal(run.stdout.trim(), 'Market holiday', run.stderr);
});

test('validation names each mistake', () => {
  const bad = days => validateCalendar(file({ 2027: year(days) })).join('\n');
  assert.match(bad([holiday('2027-02-30')]), /invalid date/);
  assert.match(bad([holiday('2026-02-02')]), /wrong year/);
  assert.match(bad([holiday('2027-02-02'), holiday('2027-02-02')]), /duplicate/);
  assert.match(bad([{ ...holiday('2027-02-02'), type: 'shut' }]), /type must/);
  assert.match(bad([{ ...holiday('2027-02-02'), type: 'early-close' }]), /needs a close/);
  assert.match(bad([{ ...holiday('2027-02-02'), type: 'special', open: '10:00' }]), /both open and close/);
  assert.match(bad([{ ...holiday('2027-02-02'), products: ['oil'] }]), /products/);
  assert.match(bad([null]), /invalid date/);
  assert.match(validateCalendar(file({ 2027: year([holiday('2027-02-02')], { sources: [{ title: 'x', url: 'javascript:alert(1)', kind: 'official' }] }) })).join(), /https url/);
});

test('CME closures, early closes and evening sessions follow Chicago time', () => {
  const at = (s, product) => cmeSession(Date.parse(s), product);
  // Martin Luther King Jr. Day 2027 (CST, UTC-6)
  assert.equal(at('2027-01-18T11:59:00-06:00').open, true);
  assert.equal(at('2027-01-18T12:00:00-06:00').open, false);
  assert.equal(at('2027-01-18T12:00:00-06:00', 'metals').open, true);
  assert.equal(at('2027-01-18T13:30:00-06:00', 'metals').open, false);
  assert.equal(at('2027-01-18T17:00:00-06:00').open, true);
  assert.equal(at('2027-01-17T17:00:00-06:00').open, true);
  // Good Friday 2027 (CDT, UTC-5): no Thursday evening session
  assert.equal(at('2027-03-25T15:59:00-05:00').open, true);
  assert.equal(at('2027-03-25T17:30:00-05:00').open, false);
  assert.equal(at('2027-03-26T10:00:00-05:00').holiday, true);
  assert.equal(at('2027-03-28T17:00:00-05:00').open, true);
  // Good Friday 2026: equity index traded until 08:15, metals did not trade
  assert.equal(at('2026-04-03T08:00:00-05:00').open, true);
  assert.equal(at('2026-04-02T18:00:00-05:00', 'metals').open, false);
  // New Year: no evening session on 31 December 2026
  assert.equal(at('2026-12-31T17:30:00-06:00').open, false);
  assert.equal(at('2026-12-30T16:30:00-06:00').open, false);
  assert.equal(at('2027-12-31T17:30:00-06:00').calendar, 'missing');
  assert.throws(() => at('2027-01-18T12:00:00-06:00', 'corn'), /Unknown CME product/);
});

test('payload lists both exchanges with today in their own time zones', () => {
  const p = holidaysPayload(ist('2027-01-01T09:00:00'));
  assert.equal(p.exchanges.NSE.today.date, '2027-01-01');
  assert.equal(p.exchanges.CME.today.date, '2026-12-31');
  assert.deepEqual(JSON.parse(JSON.stringify(p)).exchanges.NSE.warnings, []);
});

test('the command line check fails on a bad file', t => {
  const f = temp(t, file({ 2027: year([holiday('2027-02-30')]) }));
  const run = spawnSync(process.execPath, [new URL('../src/holidays.js', import.meta.url).pathname, f.p], { encoding: 'utf8' });
  assert.equal(run.status, 1); assert.match(run.stderr, /invalid date/);
});
