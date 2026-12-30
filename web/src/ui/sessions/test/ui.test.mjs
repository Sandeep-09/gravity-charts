import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SESSION_PREFS,
  buildEvalOptions,
  evaluateAllSessions,
  loadSessionPrefs,
  normalizeSessionPrefs,
  renderPopupHTML,
  renderStripHTML,
  renderTimelineHTML,
  saveSessionPrefs,
} from '../index.js';

const utc = s => Date.parse(s);

test('strip renders all five sessions with accessible labels, and adds +N button when subset pinned', () => {
  const now = utc('2026-06-16T14:00:00Z'); // NY 10:00 EDT (open), LON 15:00 BST (open), TYO 23:00 JST (closed), CME (open), NSE 19:30 IST (closed)
  const snaps = evaluateAllSessions(now);
  const full = renderStripHTML(snaps, { pinned: ['ny', 'london', 'tokyo', 'cme', 'nse'], openPopupId: 'ny' });
  for (const id of ['ny', 'london', 'tokyo', 'cme', 'nse']) {
    assert.ok(full.includes(`data-sid="${id}"`), `missing ${id}`);
  }
  assert.match(full, /data-sid="ny"[^>]*aria-expanded="true"/);
  assert.match(full, /aria-label="New York: Open, Closes in 6h\. Open market sessions\."/);
  assert.doesNotMatch(full, /sess-more/);

  const subset = renderStripHTML(snaps, { pinned: ['cme', 'nse'] });
  assert.ok(subset.includes('data-sid="cme"'));
  assert.ok(subset.includes('data-sid="nse"'));
  assert.ok(!subset.includes('data-sid="tokyo"'));
  assert.match(subset, /data-sid="all"[^>]*aria-label="Show all 5 market sessions"[\s\S]*\+3/);
});

test('popup renders open counts, 24h UTC timeline marker, DST badges, and escapes holiday names', () => {
  const now = utc('2026-06-16T12:00:00Z'); // exactly 50.00% of UTC day
  const holidays = {
    exchanges: {
      NSE: {
        exchange: 'NSE',
        timezone: 'Asia/Kolkata',
        years: {
          '2026': {
            status: 'published',
            days: [{ date: '2026-06-16', name: '<img src=x onerror=alert(1)> Holiday', type: 'closed' }],
          },
        },
      },
      CME: {
        exchange: 'CME',
        timezone: 'America/Chicago',
        years: { '2025': { status: 'published', days: [] } },
      },
    },
  };
  const evalOpts = { holidays, nseFutures: true };
  const snaps = evaluateAllSessions(now, evalOpts);
  const html = renderPopupHTML(snaps, { now, prefs: DEFAULT_SESSION_PREFS, evalOpts, focusId: 'london', displayTz: 'Asia/Kolkata' });

  // London (13:00 BST) and CME (08:00 EDT) are open at 12:00 UTC -> 2/5 open
  assert.match(html, /2\/5 open/);
  assert.match(html, /12:00:00 UTC/);
  assert.match(html, /sess-tl-now" style="left:50\.00%"/);
  assert.match(html, /class="sess-card focused is-open" data-sid="london"/);
  assert.match(html, /BST · UTC\+1 · DST/);
  assert.match(html, /2026 holidays not loaded/);
  // XSS check: raw tag never appears, escaped text does
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; Holiday/);
});

test('timeline projects all 5 rows with valid percentage bounds', () => {
  const now = utc('2026-06-16T06:00:00Z');
  const snaps = evaluateAllSessions(now);
  const tl = renderTimelineHTML(snaps, now);
  assert.match(tl, /left:25\.00%/);
  for (const short of ['NY', 'LON', 'TYO', 'CME', 'NSE']) {
    assert.ok(tl.includes(`>${short}<`), `timeline missing ${short}`);
  }
});

test('session preferences normalize invalid inputs and persist through store', t => {
  const prev = globalThis.localStorage;
  const mem = new Map();
  globalThis.localStorage = {
    getItem: k => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: k => mem.delete(k),
  };
  t.after(() => { globalThis.localStorage = prev; });

  assert.deepEqual(normalizeSessionPrefs({ pinned: ['bad'], nseMode: 'weird', cmeProduct: 'oil' }), {
    pinned: ['ny', 'london', 'tokyo', 'cme', 'nse'],
    nseMode: 'auto',
    cmeProduct: 'auto',
  });

  saveSessionPrefs({ pinned: ['cme', 'nse', 'cme'], nseMode: 'fo', cmeProduct: 'metals' });
  assert.deepEqual(loadSessionPrefs(), {
    pinned: ['cme', 'nse'],
    nseMode: 'fo',
    cmeProduct: 'metals',
  });
  assert.ok(mem.has('gravity.sessions'));

  const evalAuto = buildEvalOptions({ nseMode: 'auto', cmeProduct: 'auto' }, { symbolMeta: { root: 'NIFTY' } });
  assert.equal(evalAuto.nseFutures, undefined);
  assert.equal(evalAuto.symbolMeta.root, 'NIFTY');
  assert.equal(buildEvalOptions({ nseMode: 'fo', cmeProduct: 'metals' }).nseFutures, true);
  assert.equal(buildEvalOptions({ nseMode: 'cash', cmeProduct: 'equity' }).nseFutures, false);
  assert.equal(buildEvalOptions({ nseMode: 'cash', cmeProduct: 'equity' }).cmeProduct, 'equity');
});
