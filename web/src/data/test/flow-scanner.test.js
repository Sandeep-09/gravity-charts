import test from 'node:test';
import assert from 'node:assert/strict';
import {scannerRows} from '../flow-scanner.js';

test('scanner follows watchlist membership, excludes expired contracts, and sorts blanks last', () => {
  const symbols = new Map([['NQ',{symbol:'NQH7'}],['GC',{symbol:'GCG7'}],['ES',{symbol:'ESH7'}]]);
  const rows = [['NQ','NQZ6',77],['NQ','NQH7',-2],['GC','GCG7',5],['ES','ESH7',null],['CL','CLH7',12]]
    .map(([root,symbol,delta]) => ({root,symbol,delta,last:1}));
  const read = opts => scannerRows({at:2000, rows},symbols,{sort:'delta',...opts}).map(r=>r.root);
  assert.deepEqual(read({}),['GC','NQ','ES']);
  assert.deepEqual(read({direction:1}),['NQ','GC','ES']);
  assert.deepEqual(read({filter:'sell'}),['NQ']);
  assert.deepEqual(read({query:'gc'}),['GC']);
});
