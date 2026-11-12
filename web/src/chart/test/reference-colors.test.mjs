import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {applyTheme} from '../theme.js';
import {blockRange,blockColor,blockTextColor} from '../footprint-blocks.js';
import {statsColor,statsRanges,statsTextColor} from '../stats-colors.js';
const blocks=JSON.parse(readFileSync(new URL('./fixtures/reference-block-colors.json',import.meta.url)));
const stats=JSON.parse(readFileSync(new URL('./fixtures/reference-stats-colors.json',import.meta.url)));
const channels=color=>color.match(/[\d.]+/g).map(Number);
test('complete progression matches independently executed public footprint renderer/d3 fixtures',()=>{
 applyTheme('light');
 for(const fixture of blocks){const range=blockRange(fixture.rows);for(const sample of fixture.samples){const fill=blockColor(sample.sell,sample.buy,range);if(sample.sell===sample.buy){assert.equal(fill,null);continue;}const actual=channels(fill);sample.expected.forEach((v,i)=>assert.ok(Math.abs(actual[i]-v)<1e-6,`${fixture.id}, row ${sample.price}, channel ${i}`));}}
});
test('signed extrema and alpha prevent every bar receiving an arbitrary darkest row',()=>{
 applyTheme('light');const range=blockRange([[0,500,500],[1,90,100],[2,100,85]]);
 const [r,g,b,a]=channels(blockColor(90,100,range));assert.ok(r>240&&g>240&&b>240&&a<.14);
 assert.equal(blockTextColor('rgba(0,0,0,1)'),'#000000');assert.equal(blockTextColor('rgba(0,0,0,1)',true),'#0000ff');
});
test('statistics reproduce blue volume, green CVD and signed red/green progression',()=>{
 applyTheme('light');
 for(const row of stats)for(const sample of row.samples){const actual=channels(statsColor(row,sample.value,row.range,'Blue / Red'));assert.deepEqual(actual,sample.expected);}
 assert.equal(statsTextColor('rgb(28,47,253)'),'#ffffff');assert.equal(statsTextColor('rgb(255,255,255)'),'#000000');
});
test('saved palette and explicit volume-color overrides remain meaningful',()=>{
 applyTheme('light');const row={id:'volume',polarity:'magnitude'},range={min:0,max:100};
 const colors=['Candle colors','Teal / Rose','Viridis','Inferno','Blue / Red','Monochrome'].map(theme=>statsColor(row,100,range,theme));assert.equal(new Set(colors).size,colors.length);
 assert.equal(statsColor({...row,color:'#663399'},100,range,'Reference'),'rgba(102,51,153,1)');
});
test('Daily/Whole statistics include off-screen bars; Visible range remains an explicit choice',()=>{
 const t=Date.parse('2026-10-27T09:15:00+05:30');const bars=[0,1,2].map(i=>({t:t+i*300000}));const row={values:[100,20,40]};
 assert.deepEqual(statsRanges(row,bars,{grading:'Daily',root:'NIFTY',a:1,b:2})(2),{min:20,max:100});
 assert.deepEqual(statsRanges(row,bars,{grading:'Visible range',a:1,b:2})(2),{min:20,max:40});
 assert.deepEqual(statsRanges(row,bars,{grading:'Rolling',lookback:2})(2),{min:20,max:40});
 const nextDay=[...bars,{t:t+86400000}];assert.deepEqual(statsRanges({values:[100,20,40,500]},nextDay,{grading:'Daily',root:'NIFTY'})(0),{min:20,max:100});
});
test('dark keeps fixed light/blue text and saturated theme endpoints with identical intensity driver',()=>{
 const range=blockRange([[0,120,5],[1,5,120],[2,0,0]]);applyTheme('dark');const dark=blockColor(5,120,range);assert.equal(blockTextColor(dark),'#f2f4f8');assert.equal(blockTextColor(dark,true),'#a5bcff');
 applyTheme('light');const light=blockColor(5,120,range);assert.equal(channels(dark)[3],channels(light)[3]);assert.notEqual(dark,light);
});

test('dark extreme rows cap endpoint luminance rather than losing fixed light text contrast',()=>{
 applyTheme('dark');const range={maxSell:100,minBuy:0,maxBuy:100,minSell:0};
 assert.equal(blockColor(0,1000,range),'rgba(16,121,45,1)');assert.equal(blockColor(1000,0,range),'rgba(186,38,57,1)');
 applyTheme('light');
});
