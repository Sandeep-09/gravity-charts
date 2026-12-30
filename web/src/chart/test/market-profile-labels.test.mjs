import test from 'node:test';
import assert from 'node:assert/strict';
import { drawMarketProfiles } from '../market-profile-renderer.js';
import { applyTheme, T } from '../theme.js';

function makeRecorder() {
  const strokes = [], fills = [];
  const state = { strokeStyle: '', fillStyle: '', lineWidth: 0, lineJoin: '', textBaseline: '' };
  const ctx = new Proxy({
    strokeText: (text, x, y) => strokes.push({ text, x, y, strokeStyle: state.strokeStyle, lineWidth: state.lineWidth, lineJoin: state.lineJoin }),
    fillText: (text, x, y) => fills.push({ text, x, y, fillStyle: state.fillStyle, textBaseline: state.textBaseline }),
  }, {
    get: (o, k) => k in o ? o[k] : (k in state ? state[k] : () => {}),
    set: (o, k, v) => { if (k in state) state[k] = v; return true; },
  });
  return { ctx, strokes, fills };
}

test('standard TPO and Nifty MP level labels draw a theme-bg halo in light and dark themes', () => {
  const bars = [0, 60000, 120000].map(t => ({ t }));
  const ch = { bars, spacing: 100, plotW: 400, decimals: 0, xAt: i => i * 100, y: (_p, v) => 200 - v * 10 };
  const tpoProfile = {
    start: 0, end: 180000, step: 1, val: 1, vah: 3, poc: 2, brackets: 3, rowTicks: 1, singlePrints: [],
    poorHigh: true, poorLow: true,
    rows: [{ price: 1, count: 2, letters: [0, 1] }, { price: 2, count: 3, letters: [0, 1, 2] }, { price: 3, count: 2, letters: [0, 2] }],
  };
  const niftyProfile = {
    ...tpoProfile, renderMode: 'nifty-mp', rowAnchor: 'upper', periodCount: 3, lastObserved: 120000,
    rows: tpoProfile.rows.map(r => ({ ...r, texts: r.letters.map(() => 'A') })),
  };
  for (const theme of ['dark', 'light']) {
    applyTheme(theme);
    const tpoRec = makeRecorder();
    drawMarketProfiles(ch, tpoRec.ctx, { top: 0, h: 200 }, { profiles: [tpoProfile], profileOptions: { showVA: true, showPoor: true } }, 0, 2);
    for (const label of ['POC 2', 'VAH 3', 'VAL 1', 'Poor high 3', 'Poor low 1']) {
      const s = tpoRec.strokes.find(x => x.text === label);
      assert.ok(s, `TPO ${theme}: missing halo for ${label}`);
      assert.equal(s.strokeStyle, T.bg);
      assert.equal(s.lineWidth, 3);
      assert.equal(s.lineJoin, 'round');
    }

    const niftyRec = makeRecorder();
    drawMarketProfiles(ch, niftyRec.ctx, { top: 0, h: 200 }, { profiles: [niftyProfile], profileOptions: { showVALabels: true, showPocLabel: true, showPoor: true } }, 0, 2);
    for (const label of ['VAH 3', 'VAL 1', 'POC 2', 'Poor high 3', 'Poor low 0']) {
      const s = niftyRec.strokes.find(x => x.text === label);
      assert.ok(s, `Nifty MP ${theme}: missing halo for ${label}`);
      assert.equal(s.strokeStyle, T.bg);
      assert.equal(s.lineWidth, 3);
      assert.equal(s.lineJoin, 'round');
      const f = niftyRec.fills.find(x => x.text === label);
      assert.equal(f.textBaseline, 'middle');
    }
  }
  applyTheme('dark');
});
