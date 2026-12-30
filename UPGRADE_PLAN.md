# Upgrade plan

Integration branches: `feat/kira-upgrade` here, and `feat/kira-upgrade` in nse-quant-platform.
Status: todo / in progress / done / blocked. Nothing is pushed or deployed without the owner's confirmation.
The Stocks group alert services on Kira stay stopped.

| ID | Task | Status | Branch | Files | Approach |
|---|---|---|---|---|---|
| A1 | Save live-only Kira code in git | done | baseline/kira-live | web/, server/ | Snapshot, 3-way merge with main |
| A2 | Save NSE Quant engine in git | done | nse-quant feat/kira-upgrade | apps/web, packages | Snapshot |
| A3 | Nifty tabs and F&O list empty on Kira | partly done | up/fno-list | see N1 | Stock names are live. No Nifty data or stock prices: user decided 2026-12-30 not to connect Kira to HostBRR |
| A4 | Agents panel hangs | done (code) | up/agents-oi, merged | agent-proxy.js, agents.js, agent-connection.js | 4 s fast-fail and Retry. Cause: stale SSH session holding port 8874 on Kira (inferred from logs). Lasting server fix (sshd ClientAliveInterval) needs owner approval |
| A5 | Kronos unreachable | done (code) | up/kronos, merged | see N3 | Removed |
| A6 | 2027 NSE holidays | done (code) | up/holidays, merged | see N4 | Official NSE circulars |
| A7 | NSE Quant canvas font | done (code) | up/engine (nse-quant) | gravity-chart-engine.ts | Custom fix |
| A8 | NSE Quant engine gaps | done (code) | up/engine (nse-quant) | gravity-chart-engine.ts, candle-chart.tsx | Custom fix |
| A9 | MomenTrade test failures | done (code) | up/tests, merged | momentrade.js, registry tests | Standalone Delta Unwinding now finds setups |
| A10 | Open interest source | done (code) | up/agents-oi, merged | parity-ext.js, extdata/ | CFTC weekly Open_Interest_All, labelled weekly with as-of date. Browser check pending |
| A11 | Missing tests | done (code) | up/tests, merged | hub, heatmap, backfill, fastdepth, segreader | Fixed the bugs the tests found |
| A12 | Unreliable speed test | done | up/tests, merged | perf.test.mjs | Compares with a reference workload |
| A13 | Engine rebuilds all bars per redraw | done (code) | up/engine (nse-quant) | gravity-chart-engine.ts | Custom fix |
| N1 | Daily F&O stock list | done (live on Kira) | up/fno-list, merged | dhan-universe.js, registry.js, update-fno-universe.mjs, systemd timer | Existing adapter, public Dhan list. 224 stocks. Deploy: install timer, set GC_DHAN_UNIVERSE_FILE and GC_DHAN_CASH_ONLY=1. Optional: universeInfo in server.js status |
| N2 | Turn off HostBRR tunnel | done | Kira only | gravity-chart-tunnel.service | Stopped and disabled 2026-12-30 with user's okay; unit file kept. Both Mac tunnels stay on |
| N3 | Remove Kronos | done (code) | up/kronos, merged | server.js, chart.js, studies, docs | Deleted. Server leftovers, all inactive, need approval: gravity-kronos.service and /srv/gravity-kronos (HostBRR); kronos-forecast.service, /home/hermes/projects/kronos, /srv/gravity-kronos, /opt/kronos-plan (Kira) |
| N4 | Holidays list in app | done (code) | up/holidays, merged | holidays.js, nse-session.js, nse-hours.js, feed-status.js, main.js, panels.js | Panel in Panels menu. NSE official; CME secondary copies, 2027 provisional. F&O close dated: 15:40 from 2026-08-03, 15:45 from 2026-12-07 |
| N5 | Alerts with sound | done (code) | up/alerts, merged | data/alerts.js, ui/alerts.js, ui/sound.js, main.js | In browser only. Audible output and OS notifications not checked |

## Verification, 2026-12-30
- Gravity `npm test`: 858 of 858 pass. Browser smoke: 10 of 10. Holidays, open interest and Nifty hours checked in a browser with mock prices.
- NSE Quant: 66 of 66 tests, clean build, no type errors.
- Not checked: live data, audible sound, OS notifications.

## Known, not fixed
- `ingest-worker.js` can mark a damaged recording as finished, so backfill never retries it.
- `hub.js` does not retry a failed resync; the last CME bar is dropped on load when it has broker data but no trades.
- Older builds fail to start if a layout was saved with the Alerts panel open (matters for rollback).

## Deployed to Kira, 2026-12-30 17:11 IST
- One restart of `gravity-chart.service`. HostBRR, the tunnel, SSH settings and Kronos leftovers untouched.
- Backup: `/home/hermes/backups/gravity-chart-20261230-predeploy` (code, small data files, unit files; not the 6 GB database, whose layout did not change).
- Added `40-fno-list.conf` drop-in and the enabled `gravity-fno-universe.timer`.
- Roll back: close the Alerts panel, restore `app.tgz`, remove `40-fno-list.conf`, daemon-reload, restart.

## Decision, 2026-12-30
- User: send nothing to HostBRR. No relay from Kira and no HostBRR deploy, so its 15:30-15:45 Nifty capture gap stays until they say otherwise.
