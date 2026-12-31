import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlainAlert } from '../parser.js';

const NOW = 1_700_000_000_000;
const SYMBOLS = [
  { root: 'NQ', symbol: 'NQZ6', decimals: 2 },
  { root: 'GC', symbol: 'GCZ6', decimals: 1 },
  { root: 'NIFTY', symbol: 'NIFTYZ6', decimals: 2 },
  { root: 'NIFTY_SPOT', symbol: 'NIFTY_SPOT', decimals: 2 },
  { root: 'EQ:RELIANCE', symbol: 'RELIANCE', underlying: 'RELIANCE', decimals: 2 },
];
const ctx = (extra = {}) => ({
  defaultRoot: 'NQ',
  defaultTf: 300,
  knownSymbols: SYMBOLS,
  decimalsFor: r => SYMBOLS.find(s => s.root === r)?.decimals ?? 2,
  now: NOW,
  ...extra,
});

test('parses brief example "NQ crosses above 30000" and price variations', () => {
  const r = parsePlainAlert('NQ crosses above 30000', ctx());
  assert.equal(r.ok, true);
  assert.deepEqual(r.draft, {
    kind: 'price', root: 'NQ', decimals: 2, op: 'above', level: 30000,
    check: 'touch', tf: null, repeat: false, expiresAt: null, showLine: true,
  });
  assert.match(r.summary, /NQ crosses above 30,000\.00/);

  const comma = parsePlainAlert('NQ crosses below 29,850.75', ctx());
  assert.equal(comma.ok, true);
  assert.equal(comma.draft.op, 'below');
  assert.equal(comma.draft.level, 29850.75);

  const implicitSym = parsePlainAlert('crosses 4125.5', ctx({ defaultRoot: 'GC' }));
  assert.equal(implicitSym.ok, true);
  assert.equal(implicitSym.draft.root, 'GC');
  assert.equal(implicitSym.draft.op, 'cross');
  assert.equal(implicitSym.draft.level, 4125.5);

  const compactOp = parsePlainAlert('GC>4100', ctx());
  assert.equal(compactOp.ok, true);
  assert.equal(compactOp.draft.root, 'GC');
  assert.equal(compactOp.draft.op, 'above');
  assert.equal(compactOp.draft.level, 4100);
});

test('resolves contract symbols, 1! aliases, NSE stocks and index names', () => {
  assert.equal(parsePlainAlert('NQ1! above 30000', ctx()).draft.root, 'NQ');
  assert.equal(parsePlainAlert('NQZ6 below 29500', ctx()).draft.root, 'NQ');
  assert.equal(parsePlainAlert('RELIANCE crosses above 1300', ctx()).draft.root, 'EQ:RELIANCE');
  assert.equal(parsePlainAlert('NIFTY INDEX crosses above 24500', ctx()).draft.root, 'NIFTY_SPOT');
});

test('parses trailing modifiers: bar close, timeframe, repeat, expiry, hide line', () => {
  const r = parsePlainAlert('NQ crosses above 30000 on 15m close repeating expires in 2h hide line', ctx());
  assert.equal(r.ok, true);
  assert.equal(r.draft.check, 'close');
  assert.equal(r.draft.tf, 900);
  assert.equal(r.draft.repeat, true);
  assert.equal(r.draft.expiresAt, NOW + 2 * 3600000);
  assert.equal(r.draft.showLine, false);

  const r2 = parsePlainAlert('GC drops below 4100 on bar close for 30m', ctx({ defaultTf: 60 }));
  assert.equal(r2.ok, true);
  assert.equal(r2.draft.check, 'close');
  assert.equal(r2.draft.tf, 60);
  assert.equal(r2.draft.expiresAt, NOW + 30 * 60000);
});

test('parses percent moves over N bars', () => {
  const up = parsePlainAlert('NQ up 1.5% over 5 bars', ctx());
  assert.equal(up.ok, true);
  assert.deepEqual(up.draft, {
    kind: 'pct', root: 'NQ', decimals: 2, op: 'above', pct: 1.5, bars: 5, tf: 300,
    check: 'touch', repeat: false, expiresAt: null, showLine: true,
  });

  const dn = parsePlainAlert('GC drops 2% in 10 bars on 1h close', ctx());
  assert.equal(dn.ok, true);
  assert.equal(dn.draft.root, 'GC');
  assert.equal(dn.draft.op, 'below');
  assert.equal(dn.draft.pct, 2);
  assert.equal(dn.draft.bars, 10);
  assert.equal(dn.draft.tf, 3600);
  assert.equal(dn.draft.check, 'close');

  const both = parsePlainAlert('moves 0.75% in 3 bars', ctx());
  assert.equal(both.ok, true);
  assert.equal(both.draft.op, 'cross');
  assert.equal(both.draft.pct, 0.75);
  assert.equal(both.draft.bars, 3);
});

test('parses indicator alerts: indicator vs value, price vs indicator, indicator vs indicator', () => {
  const rsi = parsePlainAlert('NQ RSI(14) crosses above 70 on 5m close', ctx());
  assert.equal(rsi.ok, true);
  assert.equal(rsi.draft.kind, 'indicator');
  assert.equal(rsi.draft.root, 'NQ');
  assert.deepEqual(rsi.draft.lhs, { source: 'indicator', indId: 'rsi', plotId: 'rsi', inputs: { period: 14 } });
  assert.deepEqual(rsi.draft.rhs, { source: 'value', value: 70 });
  assert.equal(rsi.draft.op, 'above');
  assert.equal(rsi.draft.tf, 300);
  assert.equal(rsi.draft.check, 'close');

  const pxEma = parsePlainAlert('NQ crosses above EMA(20)', ctx());
  assert.equal(pxEma.ok, true);
  assert.deepEqual(pxEma.draft.lhs, { source: 'price' });
  assert.deepEqual(pxEma.draft.rhs, { source: 'indicator', indId: 'ema', plotId: 'ema', inputs: { period: 20 } });

  const macd = parsePlainAlert('MACD crosses above signal on 15m close', ctx());
  assert.equal(macd.ok, true);
  assert.deepEqual(macd.draft.lhs, { source: 'indicator', indId: 'macd', plotId: 'macd', inputs: {} });
  assert.deepEqual(macd.draft.rhs, { source: 'indicator', indId: 'macd', plotId: 'signal', inputs: {} });

  const dualEma = parsePlainAlert('EMA(9) crosses above EMA(21)', ctx());
  assert.equal(dualEma.ok, true);
  assert.deepEqual(dualEma.draft.lhs, { source: 'indicator', indId: 'ema', plotId: 'ema', inputs: { period: 9 } });
  assert.deepEqual(dualEma.draft.rhs, { source: 'indicator', indId: 'ema', plotId: 'ema', inputs: { period: 21 } });
});

test('parses suggested level shorthands and reports unavailable levels clearly', () => {
  const levels = [
    { id: 'poc', label: 'POC', price: 30040.5, available: true, reason: '' },
    { id: 'priorLow', label: 'Prior Low', price: null, available: false, reason: 'Prior session not fully loaded' },
  ];
  const ok = parsePlainAlert('NQ crosses above POC', ctx({ suggestedLevels: levels }));
  assert.equal(ok.ok, true);
  assert.equal(ok.draft.level, 30040.5);
  assert.equal(ok.draft.sourceLabel, 'POC');

  const missing = parsePlainAlert('NQ crosses below prior low', ctx({ suggestedLevels: levels }));
  assert.equal(missing.ok, false);
  assert.match(missing.error, /not available/i);
});

test('rejects invalid inputs cleanly without throwing', () => {
  assert.equal(parsePlainAlert('', ctx()).ok, false);
  assert.equal(parsePlainAlert('NQ crosses above 0', ctx()).ok, false);
  assert.equal(parsePlainAlert('NQ crosses above -50', ctx()).ok, false);
  assert.equal(parsePlainAlert('UNKNOWN crosses above 100', ctx()).ok, false);
  assert.equal(parsePlainAlert('NQ up 0% in 5 bars', ctx()).ok, false);
  assert.equal(parsePlainAlert('NQ up 2% in 0 bars', ctx()).ok, false);
  assert.equal(parsePlainAlert('hello world', ctx()).ok, false);
});
