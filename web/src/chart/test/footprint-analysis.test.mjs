import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceLevels, analyzeRows, bigRows, metric, sessionScales, shade } from '../footprint-analysis.js';
import { rowImbalance } from '../footprint-imbalance.js';
import { footprintUnavailable, guardFootprint, studyDefaults, studyVisible } from '../studies.js';

const defaults = studyDefaults('footprint', 'NQ');
function analyze(rows, options = {}, g = 1, src = rows) {
  const m = new Map(rows.map(([k,s,b]) => [k,[s,b]]));
  return analyzeRows({ rows, src, m, g }, { ...defaults, ...options });
}

test('same row compares 12 against 4, diagonal compares 12 against 5', () => {
  const rows = new Map([[98,[5,0]], [100,[4,12]]]);
  assert.equal(rowImbalance(rows,100,2).buy,false);
  assert.equal(rowImbalance(rows,100,2,3,2,true).buy,true);
  assert.equal(rowImbalance(rows,98,2,3,2,true,true).sell,false);
  assert.equal(rowImbalance(rows,98,2,3,2,true,false).sell,true);
});

test('stacks include all consecutive grouped prices on one side and stop at gaps', () => {
  const cells = analyze([[2,1,6],[4,1,9],[6,1,12],[10,1,18],[12,8,1]],
    {stack:3, search:'Stack', searchVolume:10, searchDelta:9},2);
  assert.deepEqual([...cells.values()].map(c=>c.stacked),[true,true,true,false,false]);
  assert.deepEqual([...cells].filter(([,c])=>c.found).map(([k])=>k),[6]);
});

test('auction requires two sides at the same extreme tick', () => {
  const cells = analyze([[10,4,5],[12,3,7]],{},2,[[10,4,0],[11,0,5],[13,3,7]]);
  assert.equal(cells.get(10).auction,false);
  assert.equal(cells.get(12).auction,true);
  assert.equal(analyze([[11,2,3]]).get(11).auction,true);
  assert.equal(analyze([]).size,0);
});

test('absolute delta filter includes the boundary, highlight leaves other rows visible', () => {
  const rows = [[10,11,4],[11,6,8]];
  const opts = { filter:'Show only', filterMetric:'Absolute delta', filterMin:7 };
  const cells = analyze(rows,opts);
  assert.equal(cells.get(10).visible,true);
  assert.equal(cells.get(11).visible,false);
  const highlighted = analyze(rows,{...opts,filter:'Highlight'});
  assert.equal(highlighted.get(10).highlight,true);
  assert.equal(highlighted.get(11).visible,true);
  assert.equal(highlighted.get(11).highlight,false);
});

test('newest two naked levels survive until a later bar touches any grouped tick', () => {
  const levels = new Map(), opt = {nakedPoc:true,levelLimit:2};
  for (const k of [100,104,108]) {
    const fr = {g:2, va:{poc:k}, cells:analyze([[k,1,2]],{},2)};
    advanceLevels(levels,{l:k/4,h:k/4},fr,k,.25,opt);
  }
  assert.deepEqual([...levels.keys()],[104,108]);
  advanceLevels(levels,{l:26.25,h:26.5},null,109,.25,opt);
  assert.deepEqual([...levels.keys()],[108]);
});

test('big trades use aggregate side, rounded ticks and a half-open time window', () => {
  const trades = [[0,20,500,1],[60000,21.26,70,-1],[119999,21.5,60,1],[120000,21.5,90,1]];
  assert.deepEqual(bigRows(trades,{t:60000},60,'NQ',.25),[[85,70,0],[86,0,60]]);
});

test('delta percentage and stepped opacity have hand-worked endpoints', () => {
  assert.equal(metric('Delta %',6,2),-50);
  assert.equal(metric('Delta',6,2),-4);
  assert.equal(metric('Volume',6,2),8);
  assert.ok(Number.isNaN(metric('Delta %',0,0)));
  assert.deepEqual([0,.01,.25,.26,.99,2].map(r=>shade(r,4)),[0,.25,.25,.5,1,1]);
});

test('NSE running maxima start at 09:15 IST, stop at gaps and never look ahead', () => {
  const open = Date.parse('2026-10-26T09:15:00+05:30');
  const bars = [0,1,2,4].map(i=>({t:open+i*60000}));
  const scales = data => sessionScales(data,'NIFTY',60,0,data.length-1,i=>({maxCell:[12,7,40,50][i]}));
  assert.deepEqual([...scales(bars).values()],[12,12,40]);
  assert.equal(scales(bars.slice(1)).size,0);
  assert.equal(scales([]).size,0);
});

test('price-only instruments carry an explicit reason and defaults retain the original style', () => {
  assert.match(footprintUnavailable('NIFTY_SPOT'),/Price only/);
  assert.equal(footprintUnavailable('NIFTY'),'');
  const button = {querySelector:()=>null};
  guardFootprint(button,'NIFTY_SPOT');
  assert.equal(button.disabled,true);
  assert.match(button.title,/Price only/);
  assert.equal(studyVisible({root:'NIFTY_SPOT',type:'footprint'},'footprint'),false);
  assert.equal(defaults.style,'Profile');
  assert.equal(defaults.imbRule,'Diagonal');
  assert.equal(defaults.skipEmpty,false);
  assert.equal(defaults.scale,'Default');
});
