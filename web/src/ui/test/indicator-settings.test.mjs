import test from 'node:test';
import assert from 'node:assert/strict';
import { extraFieldHTML, resolveSuggestions, suggestionItemsHTML } from '../indicator-settings.js';

test('extraFieldHTML renders escaped text input with maxLength and placeholder', () => {
  const html = extraFieldHTML(
    { name: 'note"x', label: '<b>Note</b>', type: 'text', maxLength: 32, placeholder: 'Type "<tag>" & \'hi\'' },
    '<img src=x onerror="alert(\'1\')"> & ok',
    'set1-i-note"x',
  );
  assert.match(html, /type="text"/);
  assert.match(html, /data-kind="text"/);
  assert.match(html, /maxlength="32"/);
  assert.match(html, /id="set1-i-note&quot;x"/);
  assert.match(html, /data-n="note&quot;x"/);
  assert.match(html, /placeholder="Type &quot;&lt;tag&gt;&quot; &amp; &#39;hi&#39;"/);
  assert.match(html, /value="&lt;img src=x onerror=&quot;alert\(&#39;1&#39;\)&quot;&gt; &amp; ok"/);
  assert.match(html, /data-start="&lt;img src=x onerror=&quot;alert\(&#39;1&#39;\)&quot;&gt; &amp; ok"/);
  assert.match(html, /role="alert" hidden/);
  assert.doesNotMatch(html, /<img/);
});

test('extraFieldHTML renders symbol combobox capped at 24 chars with escaped values and labels', () => {
  const html = extraFieldHTML(
    { name: 'sym', label: 'Symbol <1>', type: 'symbol', maxLength: 80, placeholder: 'e.g. M&M' },
    'M&M"<x>',
    'set2-i-sym',
  );
  assert.match(html, /type="text"/);
  assert.match(html, /data-kind="symbol"/);
  assert.match(html, /maxlength="24"/);
  assert.match(html, /role="combobox"/);
  assert.match(html, /aria-autocomplete="list"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-controls="set2-i-sym-list"/);
  assert.match(html, /role="listbox" aria-label="Symbol &lt;1&gt; suggestions" hidden/);
  assert.match(html, /placeholder="e\.g\. M&amp;M"/);
  assert.match(html, /value="M&amp;M&quot;&lt;x&gt;"/);
  assert.doesNotMatch(html, /<x>/);
});

test('extraFieldHTML uses default maxLength 120 and handles null/undefined values', () => {
  const html = extraFieldHTML({ name: 't', type: 'text' }, null, 'p-t');
  assert.match(html, /maxlength="120"/);
  assert.match(html, /value=""/);
  assert.match(html, /data-start=""/);
  assert.doesNotMatch(html, /placeholder=/);
  assert.match(extraFieldHTML({ name: 't0', type: 'text', maxLength: 0 }, undefined, 'p-t0'), /maxlength="0"/);
});

test('resolveSuggestions normalizes, filters, ranks, deduplicates, and drops invalid symbols', () => {
  const raw = [
    'm&m',
    { symbol: 'l&t', name: 'Larsen & <b>Toubro</b>' },
    'M&M',
    { value: 'NIFTY-I', label: 'Nifty Futures' },
    'NIFTY50.NS',
    'BANK_NIFTY',
    'BAD$SYM',
    'NIFTY 50',
    '<script>alert(1)</script>',
    'A'.repeat(25),
    123,
    null,
    'RELIANCE',
  ];
  const all = resolveSuggestions({ name: 'sym', type: 'symbol' }, raw, '');
  assert.deepEqual(all, [
    { value: 'M&M', label: '' },
    { value: 'L&T', label: 'Larsen & <b>Toubro</b>' },
    { value: 'NIFTY-I', label: 'Nifty Futures' },
    { value: 'NIFTY50.NS', label: '' },
    { value: 'BANK_NIFTY', label: '' },
    { value: 'RELIANCE', label: '' },
  ]);

  // Prefix matches rank ahead of substring/label matches
  const q = resolveSuggestions({ name: 'sym', type: 'symbol' }, raw, 'nifty');
  assert.deepEqual(q.map(x => x.value), ['NIFTY-I', 'NIFTY50.NS', 'BANK_NIFTY']);

  // Respects smaller maxLength on the input
  assert.deepEqual(
    resolveSuggestions({ name: 'sym', type: 'symbol', maxLength: 6 }, raw, '').map(x => x.value),
    ['M&M', 'L&T'],
  );

  // Label search works case-insensitively
  assert.deepEqual(
    resolveSuggestions({ name: 'sym', type: 'symbol' }, raw, 'toubro').map(x => x.value),
    ['L&T'],
  );
});

test('resolveSuggestions supports per-field map, callback, input precedence, error safety, and 50 cap', () => {
  assert.deepEqual(resolveSuggestions({ name: 'a' }, { a: ['nq'], b: ['gc'] }, ''), [{ value: 'NQ', label: '' }]);
  assert.deepEqual(resolveSuggestions({ name: 'a', suggestions: ['es'] }, { a: ['nq'] }, ''), [{ value: 'ES', label: '' }]);

  const seen = [];
  const fnRes = resolveSuggestions({ name: 'a' }, (q, inp) => { seen.push([q, inp.name]); return ['cl', 'ng']; }, 'c');
  assert.deepEqual(seen, [['C', 'a']]);
  assert.deepEqual(fnRes, [{ value: 'CL', label: '' }]);

  assert.deepEqual(resolveSuggestions({ name: 'a' }, () => { throw new Error('boom'); }, ''), []);
  assert.deepEqual(resolveSuggestions({ name: 'a' }, () => 'not-an-array', ''), []);

  const many = Array.from({ length: 80 }, (_, k) => `SYM${k}`);
  assert.equal(resolveSuggestions({ name: 'a' }, many, '').length, 50);
});

test('suggestionItemsHTML escapes symbol and label and marks only the active option', () => {
  const html = suggestionItemsHTML(
    [
      { value: 'M&M', label: '<img src=x onerror=alert(1)>"\'' },
      { value: 'NIFTY-I', label: 'Nifty & Futures' },
    ],
    'set1-i-sym',
    1,
  );
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /id="set1-i-sym-opt-0" role="option" aria-selected="false" data-sym="M&amp;M"/);
  assert.match(html, /<span>M&amp;M<\/span><span[^>]*>&lt;img src=x onerror=alert\(1\)&gt;&quot;&#39;<\/span>/);
  assert.match(html, /id="set1-i-sym-opt-1" role="option" aria-selected="true" data-sym="NIFTY-I"/);
  assert.match(html, /Nifty &amp; Futures/);
});
