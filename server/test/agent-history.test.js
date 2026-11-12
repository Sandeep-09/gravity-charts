import test from 'node:test';
import assert from 'node:assert/strict';
import { filterBuildHistory } from '../../web/src/ui/agent-history.js';

const jobs = Object.freeze([
  Object.freeze({ id: 'zone', manifest: Object.freeze({ name: 'Expandable Zone' }), prompt: 'Draw a blue rectangle', provider: 'codex', createdAt: 100 }),
  Object.freeze({ id: 'ema', manifest: Object.freeze({ name: 'Custom EMA' }), prompt: 'Calculate a moving average', provider: 'claude', createdAt: 300 }),
  Object.freeze({ id: 'source', mode: 'source', prompt: 'Improve keyboard navigation', provider: 'codex', createdAt: 200 }),
]);
const ids = result => result.map(job => job.id);

test('history matches extension names, request text and providers independently', () => {
  assert.deepEqual(ids(filterBuildHistory(jobs, 'expandable')), ['zone']);
  assert.deepEqual(ids(filterBuildHistory(jobs, 'moving average')), ['ema']);
  assert.deepEqual(ids(filterBuildHistory(jobs, 'codex')), ['zone', 'source']);
  assert.deepEqual(ids(filterBuildHistory(jobs, 'keyboard')), ['source']);
});

test('history search ignores case and surrounding whitespace, keeping phrase matching', () => {
  assert.deepEqual(ids(filterBuildHistory(jobs, ' \tCUSTOM ema\n')), ['ema']);
  assert.deepEqual(ids(filterBuildHistory(jobs, ' CLAUDE ')), ['ema']);
  assert.deepEqual(ids(filterBuildHistory(jobs, 'BLUE RECT')), ['zone']);
  assert.deepEqual(filterBuildHistory(jobs, 'moving   average'), []);
});

test('history searches the full request even when a manifest supplies the displayed name', () => {
  const longRequest = { id: 'long', manifest: { name: 'Short title' }, prompt: 'x'.repeat(90) + ' hidden request suffix', provider: 'codex' };
  assert.deepEqual(filterBuildHistory([longRequest], 'request suffix'), [longRequest]);
});

test('blank or cleared searches restore every build in input order in a new array', () => {
  for (const query of [undefined, '', ' \n\t ']) {
    const result = filterBuildHistory(jobs, query);
    assert.deepEqual(result, jobs);
    assert.notEqual(result, jobs);
    assert.equal(result[0], jobs[0]);
  }
  assert.deepEqual(filterBuildHistory(jobs, 'no such build'), []);
  assert.deepEqual(ids(filterBuildHistory(jobs, '')), ['zone', 'ema', 'source']);
});

test('filtering and sorting its result leave source order and selected job identity intact', () => {
  const selected = jobs[0];
  const result = filterBuildHistory(jobs, 'codex').sort((a, b) => b.createdAt - a.createdAt);
  assert.deepEqual(ids(result), ['source', 'zone']);
  assert.deepEqual(ids(jobs), ['zone', 'ema', 'source']);
  assert.equal(jobs.find(job => job.id === selected.id), selected);
  assert.equal(filterBuildHistory(jobs, 'claude').includes(selected), false);
  assert.equal(filterBuildHistory(jobs, '').find(job => job.id === selected.id), selected);
});

test('missing searchable fields and empty histories are safe', () => {
  const incomplete = [{ id: 'queued' }, { id: 'failed', manifest: null, prompt: null, provider: null }];
  assert.deepEqual(filterBuildHistory(incomplete, 'codex'), []);
  assert.deepEqual(filterBuildHistory(incomplete, ''), incomplete);
  assert.deepEqual(filterBuildHistory([], 'codex'), []);
  assert.deepEqual(filterBuildHistory([], ''), []);
});

test('queries are literal text and returned text remains untouched for escaped rendering', () => {
  const name = '<img src=x onerror="alert(1)"> & [Zone].*';
  const job = Object.freeze({ id: 'literal', manifest: Object.freeze({ name }), prompt: 'a+b?', provider: 'codex' });
  for (const query of ['<IMG', '[Zone].*', 'a+b?']) {
    const result = filterBuildHistory([job], query);
    assert.equal(result[0], job);
    assert.equal(result[0].manifest.name, name);
  }
  assert.deepEqual(filterBuildHistory(jobs, '.*'), []);
  assert.deepEqual(filterBuildHistory(jobs, '['), []);
});

test('search does not match unrelated job metadata or span separate fields', () => {
  const job = { id: 'secret-id', status: 'failed', model: 'special-model', manifest: { name: 'Zone' }, prompt: 'Draw', provider: 'codex' };
  for (const query of ['secret-id', 'failed', 'special-model', 'zone draw']) {
    assert.deepEqual(filterBuildHistory([job], query), []);
  }
});
