import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runChild, safeEnvironment } from './providers.js';

const PRIVATE_PATH = /(^|\/)(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|auth\.json$|node_modules|\.git|\.codex|\.claude|credentials?(?:\.|$)|secrets?(?:\.|$))|\.(?:db|sqlite\d*|jsonl|log|har|saz|pem|key|pcap)(?:$|[.-])/i;
const SECRETS = /(?:gh[pousr]_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{20,}|npm_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.)/;
const ALLOWED = /^(?:web\/|server\/(?:src|test)\/|docs\/|README\.md$)/;
const PROTECTED = new Set(['web/src/indicators/extensions.js', 'server/src/agent-proxy.js', 'server/src/config.js', 'server/src/dhan-credentials.js']);

function trustedWorkflow(repo) {
  const directory = path.join(repo, '.github/workflows');
  const files = fs.readdirSync(directory).filter(name => /\.ya?ml$/.test(name));
  if (files.some(name => name !== 'checks.yml')) throw new Error('Source changes require a dedicated checkout whose only workflow is the trusted Checks workflow.');
  const workflow = fs.readFileSync(path.join(directory, 'checks.yml'), 'utf8');
  if (!/permissions:\s*\n\s+contents:\s*read/.test(workflow) || !/persist-credentials:\s*false/.test(workflow) || /secrets\s*[.\[]|pull_request_target/.test(workflow)) throw new Error('Source changes require the trusted read-only Checks workflow without persisted credentials or secrets.');
}

export function sourceConfiguration(env = process.env) {
  if (!env.GC_AGENT_REPO_DIR) return { available: false, reason: 'Source changes need GC_AGENT_REPO_DIR pointing to a clean maintained GitHub checkout on this worker.' };
  let repo;
  try {
    repo = fs.realpathSync(env.GC_AGENT_REPO_DIR);
    const git = args => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 5000, maxBuffer: 64000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    if (git(['rev-parse', '--is-inside-work-tree']) !== 'true') throw new Error('Not a Git working tree.');
    if (git(['status', '--porcelain'])) throw new Error('The source checkout has uncommitted changes.');
    const origin = git(['remote', 'get-url', 'origin']);
    if (!/^(?:https:\/\/github\.com\/|git@github\.com:)[\w.-]+\/[\w.-]+(?:\.git)?$/.test(origin)) throw new Error('The source origin must be a GitHub repository without embedded credentials.');
    trustedWorkflow(repo);
    return { available: true, repo, origin };
  } catch (error) { return { available: false, reason: `Source changes unavailable: ${String(error.message).split('\n')[0]}` }; }
}

export function sourcePrompt(job) {
  return `Implement this Gravity Charts change in the isolated source checkout you are working in.
Use original code. Preserve broker/feed defaults, saved drawings and chart settings. Read AGENTS.md.
Allowed changes: web/, server/src/, new regression tests in server/test/, docs/, README.md. Do not modify existing tests, dependencies, package manifests, workflows, agent runner/validators, AGENTS.md, configuration, credentials, data captures, or private artifacts.
Do not commit, push, open PRs, run deployments, start background services or access external services. The host performs independent checks and the GitHub workflow after you finish.
Use read-only source inspection commands and file-edit/apply_patch tools only. Do not execute generated or application code, tests, package scripts, linters, build steps, project imports, or other project commands on this worker. Do not run npm, pnpm, yarn, node, python, or similar interpreters against project files. If repository instructions request local checks (including npm test), defer those checks to the host's GitHub CI workflow instead.
Add meaningful new regression coverage for changed behavior without running it here. The runner's independent validation executes tests only in isolated GitHub CI. No package installs or new dependencies.
When finished, respond with a concise summary; do not claim it is deployed.

USER REQUEST (JSON string): ${JSON.stringify(job.prompt)}\n`;
}

export async function inspectSourceDiff(cwd, run) {
  await run('git', ['diff', '--check'], cwd);
  const tracked = (await run('git', ['diff', '--name-only', '-z', 'HEAD'], cwd)).split('\0').filter(Boolean);
  const untracked = (await run('git', ['ls-files', '--others', '--exclude-standard', '-z'], cwd)).split('\0').filter(Boolean);
  const files = [...new Set([...tracked, ...untracked])];
  if (!files.length) throw new Error('The agent did not produce any source changes.');
  if (files.length > 60) throw new Error('Source changes exceed the 60-file review limit.');
  let bytes = 0;
  for (const name of files) {
    if (!ALLOWED.test(name) || PROTECTED.has(name) || PRIVATE_PATH.test(name) || /(^|\/)package(?:-lock)?\.json$/.test(name) || /(^|\/)AGENTS\.md$/.test(name)) throw new Error(`Source changes cannot include ${name}.`);
    if (tracked.includes(name) && (/(?:^|\/)(?:test|tests)\//.test(name) || /\.test\.(?:m?js)$/.test(name))) throw new Error(`Source jobs may add regression tests but cannot modify existing tests: ${name}.`);
    const target = path.resolve(cwd, name);
    if (!target.startsWith(cwd + path.sep)) throw new Error('Source path escaped the isolated checkout.');
    let stat;
    try { stat = fs.lstatSync(target); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Source changes must be ordinary files: ${name}.`);
    bytes += stat.size;
    if (stat.size > 500000 || bytes > 1500000) throw new Error('Source changes exceed the artifact size limit.');
    const content = fs.readFileSync(target);
    if (content.includes(0)) throw new Error(`Binary source artifacts are not accepted: ${name}.`);
    if (SECRETS.test(content.toString('utf8'))) throw new Error(`A possible credential was found in ${name}; it was not published.`);
  }
  const numstat = await run('git', ['diff', '--numstat', 'HEAD'], cwd);
  let lines = 0;
  for (const row of numstat.trim().split('\n').filter(Boolean)) {
    const [added, removed] = row.split('\t');
    if (added === '-' || removed === '-') throw new Error('Binary source changes are not accepted.');
    lines += Number(added) + Number(removed);
  }
  for (const name of untracked) if (fs.existsSync(path.join(cwd, name))) lines += fs.readFileSync(path.join(cwd, name), 'utf8').split('\n').length;
  if (lines > 6000) throw new Error('Source changes exceed the 6000-line review limit.');
  return files;
}

export async function runSourceJob({ job, jobDir, env, commands, execute, makeInvocation, signal, timeoutMs, maxBytes, onStage,
  command = runChild, onPublication = () => {}, ciTimeoutMs = 480000, pollMs = 10000 }) {
  const config = sourceConfiguration(env); if (!config.available) throw new Error(config.reason);
  const branch = 'agent/' + job.id;
  const cwd = path.join(jobDir, 'source');
  let created = false, pushed = false;
  const systemEnv = safeEnvironment(env);
  for (const key of Object.keys(systemEnv)) if (/KEY|TOKEN|CREDENTIAL|ANTHROPIC|OPENAI|GEMINI|GOOGLE/.test(key)) delete systemEnv[key];
  const publishEnv = { ...systemEnv };
  for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GIT_SSH_COMMAND', 'SSH_AUTH_SOCK']) if (env[key]) publishEnv[key] = env[key];
  const run = async (bin, args, dir, options = {}) => {
    if (!options.cleanup && signal?.aborted) throw new Error('Build cancelled.');
    const result = await command({ command: bin, args, cwd: dir, env: options.publish ? publishEnv : systemEnv, prompt: '',
      signal: options.cleanup ? undefined : signal, timeoutMs: options.timeoutMs || 30000, maxBytes: 2000000 });
    return result.stdout;
  };
  try {
    // Create from origin's current default branch instead of inheriting a feature branch.
    const repoName = config.origin.replace(/^(?:https:\/\/github\.com\/|git@github\.com:)/, '').replace(/\.git$/, '');
    const base = (await run('gh', ['repo', 'view', repoName, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'], config.repo, { publish: true })).trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,150}$/.test(base) || base.includes('..')) throw new Error('GitHub returned an invalid default branch.');
    await run('git', ['fetch', 'origin', base], config.repo, { publish: true });
    await run('git', ['worktree', 'add', '-b', branch, cwd, 'FETCH_HEAD'], config.repo); created = true;
    trustedWorkflow(cwd); // The fetched default branch may differ from the maintained checkout.
    onStage('running', 'Working on an isolated source branch.');
    const spec = makeInvocation('codex', { model: job.model, cwd, commands, env, sourceMode: true, outputPath: path.join(jobDir, 'response.txt') });
    await execute({ ...spec, cwd, prompt: sourcePrompt(job), signal, timeoutMs, maxBytes });
    onStage('validating', 'Checking source changes before publishing a draft pull request.');
    const files = await inspectSourceDiff(cwd, run);
    await run('git', ['add', '--', ...files], cwd);
    // Prompts can contain private information. Publish a neutral title/body, never the raw request.
    const title = `feat: update Gravity charts (${job.id.slice(0, 8)})`;
    await run('git', ['-c', 'user.name=Gravity Agent', '-c', 'user.email=gravity-agent@users.noreply.github.com', 'commit', '-m', title], cwd);
    const commit = (await run('git', ['rev-parse', 'HEAD'], cwd)).trim();
    onPublication({ branch, commit, changedFiles: files, published: false, publicationStarted: true });
    await run('git', ['push', '-u', 'origin', branch], cwd, { publish: true, timeoutMs: 60000 }); pushed = true;
    onPublication({ published: true });
    const bodyPath = path.join(jobDir, 'pull-request.md');
    fs.writeFileSync(bodyPath, `## Change\n\nUpdates Gravity chart behavior in these files:\n\n${files.map(name => '- ' + JSON.stringify(name)).join('\n')}\n\n## Validation\n\n- git diff --check passed\n- Source path, artifact size and credential checks passed\n- Tests will run in isolated GitHub CI; no candidate code ran on the worker\n\nThis draft pull request has not been merged or deployed. It becomes ready for review only after the trusted Checks workflow passes.\n`, { mode: 0o600 });
    const output = await run('gh', ['pr', 'create', '--draft', '--repo', repoName, '--base', base, '--head', branch, '--title', title, '--body-file', bodyPath], cwd, { publish: true, timeoutMs: 60000 });
    const pullRequestUrl = output.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/)?.[0];
    if (!pullRequestUrl) throw new Error(`Source branch ${branch} was pushed, but the pull-request URL could not be confirmed. Review the branch on GitHub before retrying.`);
    onPublication({ pullRequestUrl });
    onStage('validating', 'Draft pull request opened. Waiting for isolated GitHub Checks to pass.');
    const until = Date.now() + ciTimeoutMs;
    let passed = false;
    while (Date.now() < until) {
      if (signal?.aborted) throw new Error('Build cancelled. The published draft pull request remains available for review.');
      const checks = JSON.parse(await run('gh', ['run', 'list', '--repo', repoName, '--workflow', 'checks.yml', '--branch', branch,
        '--commit', commit, '--event', 'pull_request', '--json', 'databaseId,headSha,status,conclusion,event,url'], config.repo, { publish: true }));
      const trusted = Array.isArray(checks) ? checks.filter(check => check.headSha === commit && check.event === 'pull_request') : [];
      if (trusted.some(check => check.status === 'completed' && check.conclusion !== 'success')) throw new Error('GitHub Checks failed or were cancelled. The draft pull request remains available; no source changes were deployed.');
      if (trusted.length && trusted.every(check => check.status === 'completed' && check.conclusion === 'success')) {
        const head = (await run('gh', ['pr', 'view', pullRequestUrl, '--json', 'headRefOid', '--jq', '.headRefOid'], config.repo, { publish: true })).trim();
        if (head !== commit) throw new Error('The pull-request head changed during validation. Review its new checks before marking it ready.');
        onPublication({ checksUrl: trusted[0].url, checkedCommit: commit });
        passed = true; break;
      }
      await new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(new Error('Build cancelled.')); return; }
        const timer = setTimeout(done, Math.min(pollMs, Math.max(1, until - Date.now())));
        const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new Error('Build cancelled.')); };
        function done() { signal?.removeEventListener('abort', abort); resolve(); }
        signal?.addEventListener('abort', abort, { once: true });
      });
    }
    if (!passed) throw new Error('GitHub Checks did not pass within 8 minutes. The draft pull request remains available; no source changes were deployed.');
    fs.writeFileSync(bodyPath, `## Change\n\nUpdates Gravity chart behavior in these files:\n\n${files.map(name => '- ' + JSON.stringify(name)).join('\n')}\n\n## Validation\n\n- git diff --check passed\n- Source path, artifact size and credential checks passed\n- The trusted Checks workflow passed for commit ${commit}\n- Tests ran in isolated GitHub CI; no candidate code ran on the worker\n\nReady for review. This pull request has not been merged or deployed.\n`, { mode: 0o600 });
    await run('gh', ['pr', 'edit', pullRequestUrl, '--body-file', bodyPath], config.repo, { publish: true });
    await run('gh', ['pr', 'ready', pullRequestUrl], config.repo, { publish: true });
    onPublication({ checksPassed: true });
    return { branch, commit, pullRequestUrl, changedFiles: files, checksPassed: true, activated: false };
  } finally {
    if (created) {
      try { await run('git', ['worktree', 'remove', '--force', cwd], config.repo, { cleanup: true }); } catch { /* Retain owned worktree if cleanup fails. */ }
      if (!pushed) try { await run('git', ['branch', '-D', branch], config.repo, { cleanup: true }); } catch { /* Keep branch for inspection if still in use. */ }
    }
  }
}
