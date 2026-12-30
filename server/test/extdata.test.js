// Offline tests for the external reference-data proxies: parsers, cache TTL, URL selection and the
// unavailable paths. Every network call is injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cachedValue } from '../src/extdata/http.js';
import { parseCboeCsv, volIndex } from '../src/extdata/volindex.js';
import { parseCotRows, cotUrl, cot, COT_CODES } from '../src/extdata/cot.js';
import { parseFredCsv, validFredId, fred } from '../src/extdata/fred.js';
import { openInterest, OI_UNAVAILABLE } from '../src/extdata/openinterest.js';

const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'gc-ext-'));
const textResponse = body => ({ ok: true, status: 200, text: async () => body });
const jsonResponse = body => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });

test('Cboe CSV: BOM, header, MM/DD/YYYY dates and bad rows', () => {
  const csv = '\uFEFFDATE,OPEN,HIGH,LOW,CLOSE\n09/14/2009,26.41,26.48,24.81,24.93\n09/15/2009,,,,\n09/16/2009,25,26,24,25.5\n';
  const p = parseCboeCsv(csv);
  assert.equal(p.length, 2);
  assert.deepEqual(p[0], [Date.UTC(2009, 8, 14), 24.93]);
  assert.deepEqual(p[1], [Date.UTC(2009, 8, 16), 25.5]);
  assert.deepEqual(parseCboeCsv('DATE,GVZ\n09/18/2009,22.620000\n'), [[Date.UTC(2009, 8, 18), 22.62]]);
});

test('FRED CSV: header, missing "." values and ascending dates', () => {
  const csv = 'observation_date,DGS10\n1962-01-02,4.03\n1962-01-03,.\n1962-01-04,4.05\n';
  assert.deepEqual(parseFredCsv(csv), [[Date.parse('1962-01-02'), 4.03], [Date.parse('1962-01-04'), 4.05]]);
  assert.equal(validFredId('DGS10'), true);
  assert.equal(validFredId('../../etc/passwd'), false);
});

test('COT rows: both nets and open interest, report-date order', () => {
  const rows = [{
    report_date_as_yyyy_mm_dd: '2026-10-27T00:00:00.000',
    noncomm_positions_long_all: '84567', noncomm_positions_short_all: '35728',
    comm_positions_long_all: '136338', comm_positions_short_all: '198430',
    open_interest_all: '268508', change_in_open_interest_all: '-912', pct_of_open_interest_all: '100',
  }];
  assert.deepEqual(parseCotRows(rows), [[Date.UTC(2026, 9, 27), 48839, -62092, 268508]]);
});

test('COT URL selects the verified market code and newest report first', () => {
  const url = cotUrl(COT_CODES.NQ, 5);
  assert.match(url, /cftc_contract_market_code%3D%27209742%27/);
  assert.match(url, /%24limit=5/);
  assert.match(COT_CODES.GC, /^088691$/);
});

test('disk cache: fresh hits do not call load, stale entries refresh', async () => {
  const dir = await tmp();
  const file = path.join(dir, 'x.json');
  let calls = 0;
  const load = async () => ++calls;
  const a = await cachedValue(file, 1000, load, { now: 1000 });
  const b = await cachedValue(file, 1000, load, { now: 1500 });
  const c = await cachedValue(file, 1000, load, { now: 2500 });
  assert.deepEqual([a.cached, b.cached, c.cached], [false, true, false]);
  assert.deepEqual([a.value, b.value, c.value], [1, 1, 2]);
  assert.equal(calls, 2);
});

test('cache clock functions are evaluated, persisted as numbers, and honor TTL', async () => {
  const dir = await tmp(), file = path.join(dir, 'clock.json');
  let clock = 1000, calls = 0;
  const now = () => clock, load = async () => ++calls;
  assert.equal((await cachedValue(file, 1000, load, { now })).at, 1000);
  clock = 1500;
  assert.equal((await cachedValue(file, 1000, load, { now })).cached, true);
  clock = 2001;
  assert.equal((await cachedValue(file, 1000, load, { now })).cached, false);
  assert.equal(calls, 2);
  assert.equal(typeof JSON.parse(await fs.readFile(file, 'utf8')).at, 'number');
});

test('volindex: NQ maps to VXN, parses and caches; failures are reported', async () => {
  const dir = await tmp();
  let calls = 0, seen = '';
  const fetchImpl = async url => { calls++; seen = url; return textResponse('DATE,OPEN,HIGH,LOW,CLOSE\n01/02/2026,20,21,19,20.5\n'); };
  const a = await volIndex('NQZ6', { fetchImpl, dir, now: 1000 });
  assert.equal(a.status, 'ready');
  assert.equal(a.series, 'VXN');
  assert.deepEqual(a.points, [[Date.UTC(2026, 0, 2), 20.5]]);
  assert.match(seen, /VXN_History\.csv/);
  const b = await volIndex('NQZ6', { fetchImpl, dir, now: 2000 });
  assert.equal(b.cached, true);
  assert.equal(calls, 1);
  const bad = await volIndex('NQZ6', { fetchImpl: async () => ({ ok: false, status: 503 }), dir: await tmp(), now: 1000 });
  assert.equal(bad.status, 'unavailable');
  const unsupported = await volIndex('ESZ6', { dir, now: 1000 });
  assert.equal(unsupported.status, 'unsupported');
});

test('cot: fetches the market code, parses nets and caches', async () => {
  const dir = await tmp();
  let url = '';
  const fetchImpl = async u => { url = u; return jsonResponse([{ report_date_as_yyyy_mm_dd: '2026-10-27', noncomm_positions_long_all: '10', noncomm_positions_short_all: '4', comm_positions_long_all: '7', comm_positions_short_all: '12', open_interest_all: '100' }]); };
  const a = await cot('GCZ6', { fetchImpl, dir, now: 1000 });
  assert.equal(a.status, 'ready');
  assert.match(url, /088691/);
  assert.deepEqual(a.points, [[Date.UTC(2026, 9, 27), 6, -5, 100]]);
  assert.equal((await cot('GCZ6', { fetchImpl, dir, now: 2000 })).cached, true);
  assert.equal((await cot('ESZ6', { dir, now: 1000 })).status, 'unsupported');
});

test('fred: fetches a series by id and rejects an invalid id', async () => {
  const dir = await tmp();
  let url = '';
  const fetchImpl = async u => { url = u; return textResponse('observation_date,DGS10\n2026-10-30,4.10\n'); };
  const a = await fred('dgs10', { fetchImpl, dir, now: 1000 });
  assert.equal(a.status, 'ready');
  assert.match(url, /fredgraph\.csv\?id=DGS10$/);
  assert.deepEqual(a.points, [[Date.parse('2026-10-30'), 4.1]]);
  assert.equal((await fred('bad id!', { dir, now: 1000 })).status, 'unsupported');
});

test('open interest reports the documented unavailable status', () => {
  const r = openInterest('NQZ6');
  assert.equal(r.status, 'unavailable');
  assert.equal(r.reason, OI_UNAVAILABLE);
  assert.match(r.reason, /^Open interest unavailable for this feed$/);
  assert.equal(r.symbol, 'NQ');
  assert.match(r.checked.feed, /No supported open-interest/);
  assert.equal(r.weekly, '/api/ext/cot');
});
