# Gravity agent runner

The runner is a separate Node.js 24+ process. It queues requests, invokes an installed coding CLI, validates the generated declarative extension, and optionally activates it. It never edits the market server or live application checkout. An open chart is not required for a build or installation to finish.

## Start

Configure a private random `GC_AGENT_TOKEN` of at least 24 characters in the environment for both this worker and the chart server's agent proxy. Keep it outside Git. Run `node agent/server.js`. Defaults:

| Environment | Default |
| --- | --- |
| `GC_AGENT_PORT` | `8794`, loopback only |
| `GC_AGENT_DATA_DIR` | `~/.local/share/gravity-agents` |
| `GC_AGENT_TIMEOUT_MS` | `180000` (10–900 seconds allowed) |
| `GC_AGENT_CODEX_COMMAND` | `codex` from PATH |
| `GC_AGENT_CLAUDE_COMMAND` | `claude` from PATH |
| `GC_AGENT_OPENCODE_COMMAND` | `opencode` from PATH |
| `GC_AGENT_GEMINI_COMMAND` | `gemini` from PATH |

Executable overrides must be absolute paths and are administrator configuration, never accepted from a browser request. Run the service as a dedicated non-root user. Authenticate the chosen CLI once as that same user, using its normal login process. Availability means the executable exists; it does not establish that its login, model entitlement, or quota is valid. Model errors appear as failed jobs and can be retried with a new request.

The worker preserves the user's CLI authentication environment and ordinary home-directory login storage. It passes only a small environment allowlist to child CLIs; the proxy token and unrelated service secrets are excluded. For extension-generation jobs, Codex runs with its read-only sandbox, shell and web search disabled, and without user configuration/rules. Claude uses restricted mode with tools disabled and no MCP servers. OpenCode uses deny-all tool permissions and a standalone session. Gemini uses plan mode plus a deny-all tool policy. Generated extension output is plain JSON, not executable source. No bypass-permission flags are used.

CLI names and model ids are not interchangeable: OpenCode expects the model string configured for its provider, commonly `provider/model#variant`; the other adapters accept that CLI's model id. An empty model selects the CLI/provider default.

## API contract

All endpoints require `X-Gravity-Agent-Token`. Requests must originate from a loopback connection and use a loopback Host. If an Origin header is present, it must match the service origin. The chart server should validate its own origin, attach the token server-side, and forward without exposing the token to the browser. No CORS access is enabled. POST requests require `Content-Type: application/json`.

| Method | Route | Result |
| --- | --- | --- |
| GET | `/api/agents/providers` | `{providers:[{id,name,available,modelHint,authentication}]}` |
| GET | `/api/agents/jobs` | `{jobs:[summary]}`, newest first |
| POST | `/api/agents/jobs` | `{job}` with HTTP 202 |
| GET | `/api/agents/jobs/:id` | `{job}`, including full prompt, lifecycle events and generated manifest |
| POST | `/api/agents/jobs/:id/cancel` | `{job}` |
| POST | `/api/agents/jobs/:id/retry` | `{job}`, a new id with `retryOf` |
| POST | `/api/agents/jobs/:id/activate` | `{job,extensions}` |
| GET | `/api/agents/extensions` | `{extensions:[{id,version,activeVersion,manifest,versions}]}` |
| POST | `/api/agents/extensions/:id/rollback` | `{extensions}` |
| GET | `/api/agents/events` | SSE `connected` and `update` events, 15s heartbeat |

Create-job body: `{prompt,provider:'codex'|'claude'|'opencode'|'gemini',model?:string,mode?:'extension'|'source',autoActivate?:boolean}`. `mode` defaults to extension. `autoActivate` defaults to true for extensions. Preview-only builds set it to false. Source jobs always use `autoActivate:false`. Cancel/retry/activate bodies are `{}`. Rollback body `{version:1}` chooses a retained version; `{version:0}` disables the extension; `{}` chooses the previous version (or disables when no previous version exists).

Statuses are `queued`, `running`, `validating`, `ready`, `failed`, `cancelled`, `interrupted`. A ready build has passed schema validation. It has `activated:true`, `extensionId`, and `version` only after installation. Runtime browser previews and interaction checks are distinct from schema validation. Errors never count as successful builds. Restarted unfinished jobs become interrupted; they do not silently restart or consume another provider request. Retry creates a new explicit job.

The queue runs one CLI at a time, with at most ten pending/running jobs, 200 retained jobs, 100 extension ids, and twenty retained versions per id. Old terminal job work directories are removed when history is pruned. Jobs and extension versions are stored atomically in private `state.json`; job files and state use mode 0600, directories 0700. Private request files stay outside the repository. Keep normal backups of this data directory. One PID lock prevents two CLI service instances writing the same store.

## Supported packages

Drawing packages use `schemaVersion:1`, `kind:'drawing'`, `id`, `name`, `base:'rect'`, optional `style:{color,fill,width,fillAlpha}`, `extendLeft`, and `extendRight`. The drawing host supplies rectangle interactions.

Indicator packages use the shared browser validator in `web/src/indicators/extensions.js`: numeric input definitions, overlay/pane position and line/histogram/area/step plots computed from a bounded expression AST. Supported fields are open/high/low/close/volume/delta, arithmetic, abs, and rolling SMA/EMA/RSI/sum/highest/lowest. There is no eval, JavaScript loading, arbitrary filesystem access, or external URL in an installed package. Built-in drawing/indicator ids and prototype ids are reserved, so generated packages cannot replace the platform registry.

## Reviewed source changes

Set `GC_AGENT_REPO_DIR` to a **clean maintained GitHub checkout**, separate from the live deployment. Authenticate Git and `gh` as the worker user. Source jobs currently support Codex only; provider metadata includes `sourceAvailable` and a `sourceReason` if unavailable. The dedicated source checkout must use only `.github/workflows/checks.yml`, with `contents: read`, `persist-credentials: false`, and no secrets or `pull_request_target` event. Both the maintained checkout and the freshly fetched default branch are checked before execution.

A source job fetches the GitHub default branch, creates its own `agent/<job-id>` worktree, and runs Codex with workspace-write permissions. It may change web source, server source, new regression tests, docs and README. Existing tests, dependencies/package files, workflows, agent validators, scripts, AGENTS.md, credentials, data captures, symlinks, binary files and large patches are rejected. The independent guard runs from the installed worker; it is outside the candidate write scope.

The source-job prompt instructs Codex to inspect and edit files only, and explicitly forbids running generated/application code, tests, package scripts, linters, builds or project commands on the worker, including checks suggested by repository instructions. Source jobs retain the shell tool for source inspection. These instructions are not an execution-isolation guarantee: workspace-write permissions constrain filesystem writes but do not categorically prevent an LLM shell tool from executing code. Run source jobs under a dedicated worker account and review their results accordingly.

The runner's own validation code does **not** execute candidate tests or package scripts on its credentialed host. After static checks it creates a commit and pushes a branch, opens a draft pull request with a neutral title/body (the private prompt is not published), and waits up to eight minutes for the exact pushed commit's `pull_request` run of `checks.yml` to succeed in isolated GitHub CI. It verifies the PR head still matches, updates the validation description, and marks the PR ready for review. It never merges or deploys source changes.

Source results include `branch`, `commit`, `published`, `pullRequestUrl`, `checksUrl`, `checkedCommit` and `checksPassed` when confirmed. Publication metadata is persisted as each step completes. On failed checks, timeout, or cancellation, the draft PR/branch remains available and the job is not ready. If cancellation interrupts a push, `publicationStarted:true` with `published:false` means the push outcome needs inspection before retrying. CLI build timeout and the eight-minute CI deadline are separate.

Run `node --test agent/test/*.test.js`. Tests use harmless local fixtures or injected CLI results; they do not call paid models.
