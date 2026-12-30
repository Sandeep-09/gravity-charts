import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentRunner, buildPrompt } from '../runner.js';
import { parseManifestOutput, validateDrawingExtension, validateManifest } from '../manifest.js';
import { invocation, runChild, safeEnvironment, validateModel } from '../providers.js';

const rectangle = { schemaVersion: 1, id: 'custom_rectangle', name: 'Expandable rectangle', kind: 'drawing', base: 'rect', style: { color: '#d97757', width: 2, fillAlpha: .2 }, extendLeft: true };
function fixture(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-runner-test-'));
  const runner = new AgentRunner({ dataDir, makeInvocation: () => ({ command: process.execPath, args: [], env: {} }),
    execute: async () => ({ stdout: JSON.stringify(rectangle) }), ...options });
  t.after(() => { runner.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return runner;
}
async function finished(runner, id) {
  for (let count = 0; count < 200; count++) {
    const job = runner.getJob(id);
    if (['ready', 'failed', 'cancelled', 'interrupted'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Build did not finish in time.');
}

test('a queued build validates and installs a persistent version without an open chart', async t => {
  const runner = fixture(t);
  const { id } = runner.submit({ prompt: 'Make an expandable rectangle', provider: 'codex', model: 'configured-model' });
  const job = await finished(runner, id);
  assert.equal(job.status, 'ready'); assert.equal(job.activated, true); assert.equal(job.version, 1);
  assert.equal(job.manifest.extendLeft, true);
  const library = runner.extensions(); assert.equal(library[0].manifest.id, rectangle.id); assert.equal(library[0].version, 1);
  const persisted = JSON.parse(fs.readFileSync(path.join(runner.dataDir, 'state.json')));
  assert.equal(persisted.jobs[0].model, 'configured-model'); assert.equal(persisted.extensions[rectangle.id].activeVersion, 1);
  assert.equal(fs.statSync(path.join(runner.dataDir, 'state.json')).mode & 0o777, 0o600);
});

test('preview mode stays uninstalled; repeat activation is idempotent; rollback restores a prior manifest', async t => {
  let current = rectangle;
  const runner = fixture(t, { execute: async () => ({ stdout: JSON.stringify(current) }) });
  const first = runner.submit({ prompt: 'First rectangle', autoActivate: false }); await finished(runner, first.id);
  assert.equal(runner.extensions().length, 0);
  await runner.activate(first.id); await runner.activate(first.id);
  assert.equal(runner.extensions()[0].versions.length, 1);
  current = { ...rectangle, name: 'Version two', extendRight: true };
  const second = runner.submit({ prompt: 'Change rectangle' }); await finished(runner, second.id);
  assert.equal(runner.extensions()[0].version, 2);
  await runner.rollback(rectangle.id);
  assert.equal(runner.extensions()[0].manifest.name, rectangle.name);
  await runner.rollback(rectangle.id, 0); assert.equal(runner.extensions()[0].manifest, null);
  await assert.rejects(runner.rollback(rectangle.id, 1000), /existing extension version/);
});

test('invalid generated artifacts fail without installing anything and can be retried', async t => {
  let output = '{"kind":"drawing","base":"rect","schemaVersion":1,"id":"bad","name":"Unsafe","style":{"fill":"url(https://bad)"}}';
  const runner = fixture(t, { execute: async () => ({ stdout: output }) });
  const initial = runner.submit({ prompt: 'Make a rectangle' });
  const failed = await finished(runner, initial.id); assert.equal(failed.status, 'failed'); assert.match(failed.error, /color/);
  assert.equal(runner.extensions().length, 0);
  output = JSON.stringify(rectangle);
  const retry = runner.retry(initial.id); const ready = await finished(runner, retry.id);
  assert.equal(ready.status, 'ready'); assert.equal(ready.retryOf, initial.id);
});

test('sequential queue never runs two providers together and supports queued and running cancellation', async t => {
  let concurrent = 0, peak = 0;
  const runner = fixture(t, { execute: ({ signal }) => new Promise((resolve, reject) => {
    concurrent++; peak = Math.max(peak, concurrent);
    const done = () => { concurrent--; reject(new Error('Build cancelled.')); };
    signal.addEventListener('abort', done, { once: true });
  }) });
  const first = runner.submit({ prompt: 'First' }); const second = runner.submit({ prompt: 'Second' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runner.getJob(first.id).status, 'running');
  runner.cancel(second.id); runner.cancel(first.id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(peak, 1); assert.equal(concurrent, 0);
  assert.equal(runner.getJob(second.id).status, 'cancelled'); assert.equal(runner.getJob(first.id).status, 'cancelled');
});

test('worker restart marks unfinished builds interrupted rather than claiming success', t => {
  const runner = fixture(t);
  const job = runner.submit({ prompt: 'An unfinished build' });
  runner.closed = true; runner.persist();
  const reloaded = new AgentRunner({ dataDir: runner.dataDir });
  assert.equal(reloaded.getJob(job.id).status, 'interrupted'); assert.match(reloaded.getJob(job.id).error, /restarted/);
  reloaded.close();
});

test('bounded queue, model validation and manifest parser reject executable payloads', t => {
  const runner = fixture(t);
  for (let i = 0; i < 10; i++) runner.submit({ prompt: 'Queued request ' + i });
  assert.throws(() => runner.submit({ prompt: 'Queue overflow' }), /queue is full/);
  assert.throws(() => validateModel('model; touch /tmp/unsafe'), /Invalid model/);
  assert.throws(() => validateDrawingExtension({ ...rectangle, base: 'function(){}' }), /rect base/);
  assert.throws(() => parseManifestOutput('function() { return document.cookie }'), /valid extension JSON/);
  const providerOutput = JSON.stringify({ type: 'result', result: '```json\n' + JSON.stringify(rectangle) + '\n```' });
  assert.equal(parseManifestOutput(providerOutput).id, rectangle.id);
  assert.equal(parseManifestOutput(JSON.stringify({ type: 'text', part: { text: JSON.stringify(rectangle) } })).id, rectangle.id);
  assert.doesNotMatch(buildPrompt({ prompt: 'rectangle' }), /gravity-platform|\/home\/hermes\/projects/);
});

test('indicator manifests use the same browser validator', async t => {
  const indicator = { schemaVersion: 1, id: 'custom_average', name: 'Average', kind: 'indicator', position: 'overlay', inputs: [], plots: [{ id: 'close', type: 'line', color: '#d97757', expression: { op: 'field', name: 'close' } }] };
  const runner = fixture(t, { execute: async () => ({ stdout: JSON.stringify(indicator) }) });
  const job = runner.submit({ prompt: 'Draw close' }); assert.equal((await finished(runner, job.id)).status, 'ready');
});

test('a real harmless child receives stdin and is killed on timeout or output overflow', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-child-test-')); t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const result = await runChild({ command: process.execPath, args: ['-e', 'process.stdin.pipe(process.stdout)'], cwd, env: safeEnvironment(), prompt: 'a harmless fixture', timeoutMs: 15000 });
  assert.equal(result.stdout, 'a harmless fixture');
  await assert.rejects(runChild({ command: process.execPath, args: ['-e', 'setInterval(()=>{}, 1000)'], cwd, env: safeEnvironment(), prompt: '', timeoutMs: 30 }), /build limit/);
  await assert.rejects(runChild({ command: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(10000))'], cwd, env: safeEnvironment(), prompt: '', maxBytes: 100 }), /output limit/);
});

test('provider argument lists never use shell or broad permission bypasses; private proxy token is not inherited', () => {
  const env = { ...process.env, GC_AGENT_TOKEN: 'private-proxy-value', UNRELATED_SECRET: 'no' };
  for (const id of ['codex', 'claude', 'opencode', 'gemini']) {
    const spec = invocation(id, { cwd: '/tmp', model: 'provider/model#max', commands: { [id]: process.execPath }, env });
    assert.equal(spec.command, process.execPath);
    assert.doesNotMatch(spec.args.join(' '), /dangerously|yolo|bypassPermissions|--auto/);
    assert.equal(spec.env.GC_AGENT_TOKEN, undefined); assert.equal(spec.env.UNRELATED_SECRET, undefined);
    assert.equal(spec.args.includes('provider/model#max'), true);
  }
});

test('built-in and prototype extension ids cannot overwrite the host registry', async () => {
  for (const id of ['rect', 'rsi', 'bsratio', 'constructor', 'prototype']) await assert.rejects(validateManifest({ ...rectangle, id }), /built-in|reserved/);
});

test('timeout kills a TERM-resistant descendant even when its parent exits promptly', async t => {
  if (process.platform === 'win32') { t.skip('Process group behavior is POSIX-specific.'); return; }
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-group-test-')); t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const code = `const fs=require('fs'),{spawn}=require('child_process');const p=spawn(process.execPath,['-e','process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync('descendant.pid',String(p.pid));process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);`;
  await assert.rejects(runChild({ command: process.execPath, args: ['-e', code], cwd, env: safeEnvironment(), prompt: '', timeoutMs: 3000 }), /build limit/); // long enough to start both processes on a busy machine
  const pid = Number(fs.readFileSync(path.join(cwd, 'descendant.pid'), 'utf8'));
  let running = true;
  for (const until = Date.now() + 10000; running && Date.now() < until;) {
    await new Promise(resolve => setTimeout(resolve, 100));
    try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') running = false; else throw error; }
  }
  if (running) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  assert.equal(running, false, 'A detached child must not survive the build timeout.');
});
