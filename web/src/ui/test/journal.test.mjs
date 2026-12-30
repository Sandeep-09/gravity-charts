import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.location ??= { protocol: 'http:', host: 'fixture' };
globalThis.WebSocket = class { close() {} send() {} };
globalThis.fetch = async () => Response.json([]);
for (const name of ['setTimeout', 'setInterval']) { const start = globalThis[name]; globalThis[name] = (...a) => start(...a).unref(); }
const { period, movePeriod, periodTitle, cleanNote, mergeNotes, exportNotes, parseNotes, Journal } = await import('../journal.js');
const at = s => Date.parse(s), iso = r => r.map(t => new Date(t).toISOString().slice(0, 16));

test('day, week from Monday, and month follow the chart time zone', () => {
  const t = at('2026-10-04T20:00Z'); // Monday 01:30 in India, still Sunday in New York
  assert.deepEqual(iso(period('day', t, 'Asia/Kolkata')), ['2026-10-04T18:30', '2026-10-05T18:30']);
  assert.deepEqual(iso(period('week', t, 'Asia/Kolkata')), ['2026-10-04T18:30', '2026-10-11T18:30']);
  assert.deepEqual(iso(period('week', t, 'America/New_York')), ['2026-09-28T04:00', '2026-10-05T04:00']);
  assert.deepEqual(iso(period('month', at('2026-12-31T20:00Z'), 'Asia/Kolkata')), ['2026-12-31T18:30', '2027-01-31T18:30']);
  assert.equal(periodTitle('week', t, 'Asia/Kolkata'), '5 Oct to 11 Oct 2026'); assert.equal(periodTitle('day', t, 'America/New_York'), 'Sun 4 Oct 2026');
});
test('days around a clock change keep their real length and no day is skipped', () => {
  const tz = 'America/New_York', [a, b] = period('day', at('2026-11-01T12:00Z'), tz); assert.equal((b - a) / 3600000, 25);
  let t = at('2026-10-30T12:00Z'); const seen = []; for (let i = 0; i < 4; i++) { seen.push(periodTitle('day', t, tz)); t = movePeriod('day', t, 1, tz); } assert.deepEqual(seen, ['Fri 30 Oct 2026', 'Sat 31 Oct 2026', 'Sun 1 Nov 2026', 'Mon 2 Nov 2026']);
  assert.equal(periodTitle('month', movePeriod('month', at('2027-01-15T12:00Z'), -1, tz), tz), 'Dec 2026');
});
const note = (id, t, updated = t, text = 'x') => ({ id, t, root: 'NQ', tf: 300, price: 1, decimals: 2, text, created: t, updated });
test('bad entries are refused and unknown fields dropped', () => {
  for (const bad of [null, 5, {}, note('a', NaN), note('a', 1e17), note('a', 1, 1, '   '), { ...note('a', 1), root: '"><img>' }, { ...note('a', 1), text: { a: 1 } }]) assert.equal(cleanNote(bad), null);
  const n = cleanNote({ ...note('a', 1), evil: 1, tf: '5', decimals: 99, id: '"><b>' }); assert.equal('evil' in n, false); assert.deepEqual([n.tf, n.decimals, n.id], [null, 2, '1-NQ-1']);
});
test('export and import give the same notes; importing twice adds nothing; the newer edit wins', () => {
  const data = {}, j = new Journal({ get: (k, d) => (data[k] ? JSON.parse(data[k]) : d), set: (k, v) => { data[k] = JSON.stringify(v); return true; } });
  j.put(note('b', 20)); j.put(note('a', 10)); const file = exportNotes(j.all()); assert.deepEqual(parseNotes(file), { notes: j.all(), skipped: 0 }); assert.deepEqual(j.all().map(n => n.id), ['a', 'b']);
  assert.equal(j.add(parseNotes(file).notes), 0); j.add([note('a', 10, 99, 'newer'), note('b', 20, 1, 'older')]); assert.deepEqual(j.all().map(n => n.text), ['newer', 'x']);
  const gone = j.remove('a'); assert.equal(j.all().length, 1); j.put(gone); assert.equal(j.all().length, 2); assert.equal(mergeNotes([], []).length, 0);
  assert.throws(() => parseNotes('{'), /not a journal/); assert.throws(() => parseNotes('{"notes":[]}'), /not a journal/); assert.equal(parseNotes(JSON.stringify([note('c', 1), 7])).skipped, 1);
});
test('a full or blocked storage is reported, not ignored', () => { assert.throws(() => new Journal({ get: (k, d) => d, set: () => false }).put(note('a', 1)), /could not store/); });
