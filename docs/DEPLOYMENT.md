# Deployment

The market service runs on Kira at `/home/hermes/projects/gravity-chart`, loopback `8791`, using its existing systemd service and drop-ins. Broker credentials, history, recorder paths, subscriptions, and market databases are runtime state; do not copy them into Git or a development checkout.

## Chart application

After checks pass and the maintained branch is clean:

1. Back up the deployed server/web source and contract, excluding databases, market-data directories, and `node_modules`.
2. Run `server/deploy.sh` (`GC_DEPLOY_HOST` defaults to `kira`). It synchronizes source, preserves runtime `server/data` and dependencies, installs dependencies only when the lock changes, and restarts only `gravity-chart.service`.
3. Check `/api/status`, both NQ/GC event ages and book availability, the UI, and the agent proxy. Keep the source backup and release commit id for rollback.

The Nifty recorder remains a separate service; this script does not restart it. When changing shared Dhan source, explicitly restart `gravity-nifty.service` after synchronization and verify its existing socket budget and credentials. Unrelated dashboards are separate deployments. `server/data/nse-holidays.json` is maintained source metadata and is copied explicitly.

## Unified market origin

The maintained installation runs Probe on `gravity-chart.service` (`8791`) and Dhan on `gravity-nifty.service` (`8793`), using the same deployed source and separate data directories. Keep Dhan disabled on the Probe process. A dedicated `40-unified-markets.conf` drop-in on the main service sets:

```ini
[Service]
Environment=GC_DHAN_UPSTREAM=http://127.0.0.1:8793
```

The gateway merges only Dhan-owned index/futures/cash symbols; it excludes stock-futures watchlist rows and never overrides Probe NQ/GC metadata. It uses loopback HTTP/WebSocket connections rather than new broker sockets. Restart the main service after changing the drop-in. The Dhan process defaults to the additional `NIFTY_SPOT` ticker on its existing quote socket; index depth is unavailable.

Back up both services' unit/drop-in configuration before the first unified deployment. Validate `/api/symbols` at `8791` contains NQ, GC, NIFTY, NIFTY_SPOT and EQ stocks without FUT stock rows, inspect `/api/status`, and open each market through the main URL. A rollback restores source plus that dedicated drop-in, retaining both data directories.

## Agent worker on the Mac

The selected installation runs the worker under the signed-in Mac user so it can reuse the user's installed Codex, Claude Code, OpenCode, and Gemini CLI logins. No provider OAuth credentials are copied to the VPS. It runs as a separate LaunchAgent, survives chart/browser closure, and requires the Mac to remain awake and connected.

Private config: `~/.config/gravity/agents.json` (0600), containing string values for `GC_AGENT_TOKEN`, `GC_AGENT_DATA_DIR`, `GC_AGENT_REPO_DIR`, and optional timeout/executable settings. The maintained Git checkout is the source directory; the deployed VPS directory must never be the source-job workspace. See [worker details](../agent/README.md).

The `com.gravity.charts.agents` LaunchAgent runs `node scripts/run-agent.mjs` with the maintained checkout as its working directory. It reads the private configuration at runtime. A separate `com.gravity.charts.agent-tunnel` LaunchAgent runs SSH with this loopback-only reverse forward:

```sh
ssh -NT -o BatchMode=yes -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
  -R 127.0.0.1:8874:127.0.0.1:8794 kira
```

launchd restarts a failed worker/tunnel. Stopping the chart UI does not stop either process. If the Mac sleeps, existing installed extensions remain cached in the browser; new requests show the worker as unavailable until connectivity returns.

Kira's chart service reads the same proxy token from `/home/hermes/.config/gravity/agents.env` via a dedicated systemd drop-in, with `GC_AGENT_PORT=8874`. Kira's port 8794 belongs to another service and is left untouched. The browser never receives the token. The proxy accepts loopback chart hosts by default; an intentional external hostname must be listed in `GC_AGENT_ALLOWED_HOSTS`. Do not use wildcard hostnames.

## Source-change requests

Source requests use clean `origin/main` in an isolated worktree, protect the runner/workflows/dependency manifests/existing tests, check diffs for secrets and private artifacts, push a new branch, and create a draft pull request. The runner executes candidate tests only in GitHub Actions, where the workflow has read-only permissions and does not persist checkout credentials. The source agent is instructed to inspect and edit files without executing project code; its standard CLI sandbox and shell access are not a guarantee that an LLM cannot attempt a project command. Exact head-commit CI success is required before the worker marks the PR ready. Source jobs never merge or deploy automatically.

To roll back an extension, choose its retained version in Agents. To roll back application source, restore the previous checked release (or the pre-deployment code backup), preserve runtime data, and restart only the affected chart service.
