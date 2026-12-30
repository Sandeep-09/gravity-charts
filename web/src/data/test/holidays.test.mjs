import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exchangeDate, holidayBadge, relativeDay, upcomingRows, yearChoices, yearRows } from '../holidays.js';
import { renderRow, renderUpcoming, renderYear } from '../../ui/holidays.js';

const load = name => JSON.parse(readFileSync(new URL(`../../../../server/data/${name}-holidays.json`, import.meta.url), 'utf8'));
const NSE = load('nse'), CME = load('cme'), at = Date.parse;

test('today rolls over at IST midnight', () => {
  assert.equal(exchangeDate(at('2026-12-31T18:29:59Z'), 'Asia/Kolkata'), '2026-12-31');
  assert.equal(exchangeDate(at('2026-12-31T18:30:00Z'), 'Asia/Kolkata'), '2027-01-01');
});

test('upcoming crosses into the next year and skips weekend holidays', () => {
  assert.deepEqual(upcomingRows(NSE, '2026-12-30', 3).map(r => r.date), ['2027-01-26', '2027-03-10', '2027-03-22']);
  assert.equal(yearRows(NSE, 2027).find(r => r.date === '2027-03-06').weekend, true);
  assert.equal(relativeDay('2026-12-31', '2027-01-01'), 'Tomorrow');
});

test('CME rows combine products that keep different hours', () => {
  const mlk = yearRows(CME, 2027).find(r => r.date === '2027-01-18');
  assert.deepEqual(mlk.hours, ['Equity index: Closes 12:00 CT, reopens 17:00', 'Metals: Closes 13:30 CT, reopens 17:00']);
  assert.equal(yearRows(CME, 2026).find(r => r.date === '2026-04-03').type, 'mixed');
});

test('badge covers trading day, holiday, weekend and missing year', () => {
  const badge = s => holidayBadge(NSE, at(s + 'T11:00:00+05:30'));
  assert.equal(badge('2026-12-30').text, 'Regular trading day');
  assert.match(badge('2026-12-30').detail, /Republic Day, Tue 26 Jan 2027/);
  assert.equal(badge('2027-01-26').text, 'Closed today: Republic Day');
  assert.equal(badge('2027-01-23').text, 'Weekend');
  assert.deepEqual([badge('2028-01-03').tone, badge('2028-01-03').text], ['warn', '2028 holidays not loaded']);
  assert.deepEqual(yearChoices(NSE, '2028-01-03'), ['2026', '2027', '2028']);
});

test('views show the missing state, provisional sources and escaped names', () => {
  assert.match(renderUpcoming(NSE, '2028-01-03'), /2028 holidays not loaded/);
  assert.match(renderYear(NSE, '2028', '2028-01-03'), /cannot be confirmed/);
  assert.match(renderYear(CME, '2027', '2026-12-30'), /Provisional/);
  assert.match(renderYear(NSE, '2027', '2027-01-26'), /aria-current="date"/);
  const row = { ...yearRows(NSE, 2027)[0], name: '<img src=x>' };
  assert.doesNotMatch(renderRow(row, '2027-01-01', true), /<img/);
});
