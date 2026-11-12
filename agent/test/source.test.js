import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sourceConfiguration, runSourceJob, inspectSourceDiff } from '../source.js';
import { runChild, safeEnvironment } from '../providers.js';
import { AgentRunner } from '../runner.js';

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-source-test-'));
  const repo = path.join(base, 'repo'), bare = path.join(base, 'origin.git');
  fs.mkdirSync(repo); fs.mkdirSync(path.join(repo, 'web'));
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }));
  fs.writeFileSync(path.join(repo, 'web', 'baseline.js'), 'export const baseline = true;\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  fs.mkdirSync(path.join(repo, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.github/workflows/checks.yml'), 'name: Checks\npermissions:\n  contents: read\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          persist-credentials: false\n      - run: npm test\n');
  git('add', '.'); git('commit', '-m', 'baseline');
  execFileSync('git', ['clone', '--bare', repo, bare], { stdio: 'ignore' });
  git('remote', 'add', 'origin', 'https://github.com/gravity-fixture/source.git');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return { base, repo, bare, git, env: { ...process.env, GC_AGENT_REPO_DIR: repo } };
}

test('source capability requires a clean GitHub checkout and only accepts Codex', t => {
  const f = fixture(t);
  assert.equal(sourceConfiguration({}).available, false);
  assert.equal(sourceConfiguration(f.env).available, true);
  const runner = new AgentRunner({ dataDir: path.join(f.base, 'state'), env: f.env });
  assert.throws(() => runner.submit({ prompt: 'Change UI', mode: 'source', provider: 'claude' }), /Codex only/);
  fs.writeFileSync(path.join(f.repo, 'web', 'dirty.js'), '// dirty\n');
  assert.equal(sourceConfiguration(f.env).available, false);
  assert.throws(() => runner.submit({ prompt: 'Change UI', mode: 'source' }), /uncommitted changes/);
  runner.close();
});

test('source workflow checks an isolated diff, pushes a draft, waits for commit-bound GitHub CI and marks the PR ready', async t => {
  const f = fixture(t), jobDir = path.join(f.base, 'job'); fs.mkdirSync(jobDir);
  const calls = [];
  const command = async spec => {
    calls.push([spec.command, ...spec.args]);
    if (spec.command === 'gh') {
      if (spec.args[0] === 'repo') return { stdout: 'main\n' };
      if (spec.args[0] === 'run') return { stdout: JSON.stringify([{ headSha: spec.args[spec.args.indexOf('--commit') + 1], status: 'completed', conclusion: 'success', event: 'pull_request', url: 'https://github.com/gravity-fixture/source/actions/runs/1' }]) };
      if (spec.args[1] === 'view') return { stdout: f.git('rev-parse', 'agent/00000000-0000-0000-0000-000000000001') };
      return { stdout: 'https://github.com/gravity-fixture/source/pull/1\n' };
    }
    if (spec.command === 'git' && spec.args[0] === 'fetch') spec = { ...spec, args: ['fetch', f.bare, 'main'] };
    if (spec.command === 'git' && spec.args[0] === 'push') return { stdout: 'fixture push accepted' };
    return runChild(spec);
  };
  const result = await runSourceJob({ job: { id: '00000000-0000-0000-0000-000000000001', prompt: 'Improve toolbar', model: '' }, jobDir, env: f.env,
    commands: {}, makeInvocation: (_id, options) => { assert.equal(options.sourceMode, true); return { command: 'fixture', args: [], env: {} }; },
    execute: async spec => { fs.writeFileSync(path.join(spec.cwd, 'web', 'change.js'), 'export const improved = true;\n'); return { stdout: 'Implemented toolbar.' }; },
    onStage: () => {}, command, timeoutMs: 15000, maxBytes: 256000 });
  assert.equal(result.activated, false); assert.match(result.pullRequestUrl, /\/pull\/1$/); assert.equal(result.changedFiles[0], 'web/change.js');
  assert.equal(calls.some(([bin]) => bin === 'npm'), false, 'Candidate code must never execute on the worker.');
  assert.equal(calls.some(([bin, ...args]) => bin === 'gh' && args.includes('--body-file')), true);
  assert.equal(calls.some(([bin, ...args]) => bin === 'gh' && args[1] === 'create' && args.includes('--draft')), true);
  assert.equal(calls.some(([bin, ...args]) => bin === 'gh' && args[1] === 'ready'), true);
  assert.equal(fs.readFileSync(path.join(jobDir, 'pull-request.md'), 'utf8').includes('Improve toolbar'), false, 'Private prompt must not enter PR text.');
  assert.equal(fs.existsSync(path.join(f.repo, 'web', 'change.js')), false);
  assert.equal(f.git('status', '--porcelain'), ''); assert.equal(f.git('branch', '--show-current'), 'main');
  assert.equal(fs.existsSync(path.join(jobDir, 'source')), false);
});

test('source diff guard blocks private artifacts, package changes, symlinks and credential patterns', async t => {
  const f = fixture(t);
  const run = async (command, args, cwd) => (await runChild({ command, args, cwd, env: safeEnvironment(), prompt: '', timeoutMs: 15000 })).stdout;
  const cases = [
    ['web/.env', 'TOKEN=private'],
    ['web/package.json', '{}'],
    ['web/leak.js', 'const value = "ghp_' + 'A'.repeat(30) + '";'],
  ];
  for (const [name, content] of cases) {
    const target = path.join(f.repo, name); fs.writeFileSync(target, content);
    await assert.rejects(inspectSourceDiff(f.repo, run), /cannot include|credential/);
    fs.unlinkSync(target);
  }
  const link = path.join(f.repo, 'web', 'linked.js'); fs.symlinkSync(path.join(f.repo, 'package.json'), link);
  await assert.rejects(inspectSourceDiff(f.repo, run), /ordinary files/);
  fs.unlinkSync(link); fs.symlinkSync('/nonexistent/gravity-private-file', link);
  await assert.rejects(inspectSourceDiff(f.repo, run), /ordinary files/);
  fs.unlinkSync(link);
  fs.mkdirSync(path.join(f.repo, 'web/src/indicators'), { recursive: true });
  fs.writeFileSync(path.join(f.repo, 'web/src/indicators/extensions.js'), '// replace validator\n');
  await assert.rejects(inspectSourceDiff(f.repo, run), /cannot include/);
});

test('failed GitHub CI preserves a draft PR and never marks it ready or deploys', async t => {
  const f = fixture(t), jobDir = path.join(f.base, 'failed-job'); fs.mkdirSync(jobDir);
  const calls = [];
  const command = async spec => {
    calls.push([spec.command, ...spec.args]);
    if (spec.command === 'gh') {
      if (spec.args[0] === 'repo') return { stdout: 'main\n' };
      if (spec.args[0] === 'run') return { stdout: JSON.stringify([{ headSha: spec.args[spec.args.indexOf('--commit') + 1], status: 'completed', conclusion: 'failure', event: 'pull_request' }]) };
      return { stdout: 'https://github.com/gravity-fixture/source/pull/2\n' };
    }
    if (spec.command === 'git' && spec.args[0] === 'fetch') spec = { ...spec, args: ['fetch', f.bare, 'main'] };
    if (spec.command === 'git' && spec.args[0] === 'push') return { stdout: 'fixture push accepted' };
    return runChild(spec);
  };
  await assert.rejects(runSourceJob({ job: { id: '00000000-0000-0000-0000-000000000002', prompt: 'Break toolbar', model: '' }, jobDir,
    env: f.env, commands: {}, makeInvocation: () => ({ command: 'fixture', args: [], env: {} }),
    execute: async spec => { fs.writeFileSync(path.join(spec.cwd, 'web', 'change.js'), '// change\n'); return { stdout: '' }; },
    onStage: () => {}, command, timeoutMs: 15000, maxBytes: 256000 }), /GitHub Checks failed/);
  assert.equal(calls.some(([bin, ...args]) => bin === 'git' && args[0] === 'push'), true);
  assert.equal(calls.some(([bin, ...args]) => bin === 'gh' && args[1] === 'ready'), false);
  assert.equal(calls.some(([bin]) => bin === 'npm'), false);
  assert.equal(f.git('status', '--porcelain'), '');
});

test('cancelling after publication stops CI waiting and retains recoverable draft metadata', async t => {
  const f = fixture(t), jobDir = path.join(f.base, 'cancelled-job'); fs.mkdirSync(jobDir);
  const controller = new AbortController(), metadata = {}, calls = [];
  const command = async spec => {
    calls.push([spec.command, ...spec.args]);
    if (spec.command === 'gh') {
      if (spec.args[0] === 'repo') return { stdout: 'main\n' };
      if (spec.args[0] === 'run') { controller.abort(); return { stdout: '[]' }; }
      return { stdout: 'https://github.com/gravity-fixture/source/pull/3\n' };
    }
    if (spec.command === 'git' && spec.args[0] === 'fetch') spec = { ...spec, args: ['fetch', f.bare, 'main'] };
    if (spec.command === 'git' && spec.args[0] === 'push') return { stdout: 'fixture push accepted' };
    return runChild(spec);
  };
  await assert.rejects(runSourceJob({ job: { id: '00000000-0000-0000-0000-000000000003', prompt: 'Cancel this change', model: '' }, jobDir,
    env: f.env, commands: {}, signal: controller.signal, makeInvocation: () => ({ command: 'fixture', args: [], env: {} }),
    execute: async spec => { fs.writeFileSync(path.join(spec.cwd, 'web', 'change.js'), '// change\n'); return { stdout: '' }; },
    onStage: () => {}, onPublication: value => Object.assign(metadata, value), command, timeoutMs: 15000, maxBytes: 256000 }), /cancelled/);
  assert.equal(metadata.published, true); assert.equal(metadata.pullRequestUrl, 'https://github.com/gravity-fixture/source/pull/3');
  assert.match(metadata.branch, /^agent\//); assert.match(metadata.commit, /^[a-f\d]{40}$/);
  assert.equal(calls.some(([bin, ...args]) => bin === 'gh' && args[1] === 'ready'), false);
  assert.equal(fs.existsSync(path.join(jobDir, 'source')), false);
});

test('fetched default-branch workflow is revalidated before any coding or publication', async t => {
  const f = fixture(t), jobDir = path.join(f.base, 'unsafe-default-job'); fs.mkdirSync(jobDir);
  const remoteWork = path.join(f.base, 'remote-work');
  execFileSync('git', ['clone', f.bare, remoteWork], { stdio: 'ignore' });
  execFileSync('git', ['-C', remoteWork, 'config', 'user.name', 'Fixture']); execFileSync('git', ['-C', remoteWork, 'config', 'user.email', 'fixture@example.test']);
  fs.writeFileSync(path.join(remoteWork, '.github/workflows/checks.yml'), 'name: Unsafe\npermissions:\n  contents: write\n');
  execFileSync('git', ['-C', remoteWork, 'commit', '-am', 'unsafe workflow'], { stdio: 'ignore' }); execFileSync('git', ['-C', remoteWork, 'push'], { stdio: 'ignore' });
  let ranAgent = false;
  const command = async spec => {
    if (spec.command === 'gh') return { stdout: 'main\n' };
    if (spec.command === 'git' && spec.args[0] === 'fetch') spec = { ...spec, args: ['fetch', f.bare, 'main'] };
    return runChild(spec);
  };
  await assert.rejects(runSourceJob({ job: { id: '00000000-0000-0000-0000-000000000004', prompt: 'Make a change', model: '' }, jobDir,
    env: f.env, commands: {}, makeInvocation: () => ({ command: 'fixture', args: [], env: {} }),
    execute: async () => { ranAgent = true; return { stdout: '' }; }, onStage: () => {}, command, timeoutMs: 15000, maxBytes: 256000 }), /trusted read-only Checks/);
  assert.equal(ranAgent, false);
});
