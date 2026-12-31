import test from 'node:test';
import assert from 'node:assert/strict';
import { INDICATORS } from '../../../indicators/index.js';
import { OF_INDICATORS } from '../../../chart/of-indicators.js';
import { STUDIES } from '../../../chart/studies.js';
import { INDICATOR_GUIDES, STUDY_GUIDES, getGuide } from '../guides.js';
import { guideHTML } from '../browser.js';

const FORBIDDEN_PROFIT_CLAIMS = /\b(profit|profitable|profits|guaranteed|guarantee|win rate|winning trade|make money|surefire|easy money|beat the market|get rich|never lose|buy signal|sell signal|risk-free)\b/i;

test('every indicator in web/src/indicators has a complete how-to-use guide', () => {
  const ids = Object.keys(INDICATORS);
  assert.ok(ids.length >= 62, `expected at least 62 library indicators, got ${ids.length}`);

  for (const id of ids) {
    const guide = getGuide(id);
    assert.ok(guide, `missing guide for indicator "${id}"`);
    assert.equal(typeof guide.shows, 'string', `${id}.shows`);
    assert.equal(typeof guide.howToRead, 'string', `${id}.howToRead`);
    assert.equal(typeof guide.dataNeeds, 'string', `${id}.dataNeeds`);
    assert.equal(typeof guide.limits, 'string', `${id}.limits`);
    assert.ok(guide.shows.trim().length >= 25, `${id}.shows is too short`);
    assert.ok(guide.howToRead.trim().length >= 25, `${id}.howToRead is too short`);
    assert.ok(guide.dataNeeds.trim().length >= 15, `${id}.dataNeeds is too short`);
    assert.ok(guide.limits.trim().length >= 25, `${id}.limits is too short`);
    assert.ok(Array.isArray(guide.plainWords) && guide.plainWords.length >= 2, `${id}.plainWords needs at least 2 entries`);
  }
});

test('every OF_INDICATOR and built-in STUDY also has a complete guide', () => {
  for (const id of Object.keys(OF_INDICATORS)) {
    const g = getGuide(id, { isStudy: false });
    assert.ok(g && g.shows && g.howToRead && g.dataNeeds && g.limits, `missing guide for OF indicator "${id}"`);
  }
  for (const st of STUDIES) {
    const g = getGuide(st.id, { isStudy: true });
    assert.ok(g && g.shows && g.howToRead && g.dataNeeds && g.limits, `missing guide for study "${st.id}"`);
  }
  // Library cvd and built-in study:cvd stay distinct
  assert.notEqual(getGuide('cvd', { isStudy: false }).shows, getGuide('cvd', { isStudy: true }).shows);
});

test('no indicator or study guide makes profit or signal claims', () => {
  const all = [
    ...Object.entries(INDICATOR_GUIDES).map(([id, g]) => [`ind:${id}`, g]),
    ...Object.entries(STUDY_GUIDES).map(([id, g]) => [`study:${id}`, g]),
  ];
  for (const [key, guide] of all) {
    for (const field of ['shows', 'howToRead', 'dataNeeds', 'limits']) {
      assert.doesNotMatch(
        guide[field],
        FORBIDDEN_PROFIT_CLAIMS,
        `${key}.${field} contains forbidden profit/signal claim: "${guide[field]}"`,
      );
    }
  }
});

test('guideHTML renders all four sections and escapes HTML characters', () => {
  const html = guideHTML({
    shows: 'Shows <price> & volume',
    howToRead: 'Read "carefully"',
    dataNeeds: 'OHLCV bars',
    limits: 'Lags > 0',
  });
  assert.match(html, /What it shows/);
  assert.match(html, /How to read it/);
  assert.match(html, /Data needed/);
  assert.match(html, /Limits/);
  assert.doesNotMatch(html, /<price>/);
  assert.match(html, /&lt;price&gt; &amp; volume/);
  assert.match(html, /&quot;carefully&quot;/);
});
