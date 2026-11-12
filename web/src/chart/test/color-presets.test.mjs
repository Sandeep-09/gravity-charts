import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {applyColorPreset,isPreviousColors} from '../color-presets.js';
import {applyTheme,T} from '../theme.js';
import {blockRange,blockColor,blockTextColor} from '../footprint-blocks.js';
import {previousBlockMaximum,previousStatsColor} from '../previous-colors.js';
const fixtures=JSON.parse(readFileSync(new URL('./fixtures/previous-color-presets.json',import.meta.url)));
test.afterEach(()=>{applyColorPreset('gocharting');applyTheme('dark');});
test('GoCharting is the default and theme and color preset are independent',()=>{
 const root={dataset:{},style:{}};assert.equal(isPreviousColors(),false);assert.equal(applyColorPreset(undefined,root),'gocharting');
 applyTheme('light',root);applyColorPreset('previous',root);assert.equal(root.dataset.theme,'light');assert.equal(root.dataset.colorPreset,'previous');
 applyTheme('dark',root);assert.ok(isPreviousColors());assert.equal(root.dataset.colorPreset,'previous');assert.equal(applyColorPreset('unknown',root),'gocharting');
});
test('Previous reproduces the verified first-release fills and text in both themes',()=>{
 for(const fixture of fixtures){applyTheme(fixture.theme);applyColorPreset('previous');const range=blockRange(fixture.rows),maximum=previousBlockMaximum(fixture.rows);assert.equal(maximum,fixture.maximum);
  for(const sample of fixture.samples){const fill=blockColor(sample.sell,sample.buy,range,maximum);assert.equal(fill,sample.fill);assert.equal(blockTextColor(fill),sample.text);assert.equal(blockTextColor(fill,true),sample.highlight);}
 }
});
test('round-trip switching restores corrected colors without mutating source flow/range',()=>{
 const rows=[[0,4,160],[1,15,5],[2,200,0]],original=structuredClone(rows),range=blockRange(rows),maximum=previousBlockMaximum(rows);
 applyTheme('light');const corrected=blockColor(4,160,range,maximum);applyColorPreset('previous');assert.notEqual(blockColor(4,160,range,maximum),corrected);
 applyColorPreset('gocharting');assert.equal(blockColor(4,160,range,maximum),corrected);assert.deepEqual(rows,original);
});
test('Previous statistics restores rounded copper/gray visible-maximum shading and explicit custom hex',()=>{
 for(const theme of ['light','dark']){applyTheme(theme);assert.equal(previousStatsColor({polarity:'magnitude'},50,100),'rgba(217,119,87,0.285)');assert.equal(previousStatsColor({polarity:'diverging'},-20,100),'rgba(206,206,206,0.140)');assert.equal(previousStatsColor({polarity:'diverging'},0,0),'rgba(217,119,87,0.080)');assert.equal(previousStatsColor({polarity:'magnitude',color:'#663399'},50,100),'rgba(102,51,153,0.330)');assert.equal(previousStatsColor({polarity:'none'},5,5),T.neutralCell);}
});
test('app preference round-trips with existing state without changing chart slots or customization',()=>{
 const charts=[{root:'NIFTY',spacing:132,studyInputs:{footprint:{style:'Full blocks',rowTicks:25}},indicators:[{id:'barstats',inputs:{vol_color:'#663399',statsGrading:'Daily'}}]}];
 const state={theme:'light',colorPreset:'gocharting',workspaces:[{charts},{charts:structuredClone(charts)}]},before=structuredClone(state.workspaces);
 state.colorPreset=applyColorPreset('previous');const restored=JSON.parse(JSON.stringify(state));applyTheme(restored.theme);applyColorPreset(restored.colorPreset);assert.ok(isPreviousColors());assert.deepEqual(restored.workspaces,before);
});
