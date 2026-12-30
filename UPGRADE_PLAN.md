# Upgrade plan

Integration branches: `feat/kira-upgrade` here, and `feat/kira-upgrade` in nse-quant-platform.
Status: todo / in progress / done / blocked. Nothing is pushed or deployed without the owner's confirmation.
The Stocks group alert services on Kira stay stopped.

| ID | Task | Status | Branch | Files | Approach |
|---|---|---|---|---|---|
| A1 | Save live-only Kira code in git | done | baseline/kira-live | web/, server/ | Snapshot, 3-way merge with main |
| A2 | Save NSE Quant engine in git | done | nse-quant feat/kira-upgrade | apps/web, packages | Snapshot |
| A3 | Nifty tabs and F&O list empty on Kira | blocked | - | service config | Needs owner decision: depends on N2 |
| A4 | Agents panel hangs | done (code) | up/agents-oi, merged | agent-proxy.js, agents.js, agent-connection.js | 4 s fast-fail and Retry. Cause: stale SSH session holding port 8874 on Kira (inferred from logs). Lasting server fix (sshd ClientAliveInterval) needs owner approval |
| A5 | Kronos unreachable | done (code) | up/kronos, merged | see N3 | Removed |
| A6 | 2027 NSE holidays | done (code) | up/holidays, merged | see N4 | Official NSE circulars |
| A7 | NSE Quant canvas font | done (code) | up/engine (nse-quant) | gravity-chart-engine.ts | Custom fix |
| A8 | NSE Quant engine gaps | done (code) | up/engine (nse-quant) | gravity-chart-engine.ts, candle-chart.tsx | Custom fix |
| A9 | MomenTrade test contract | in progress | up/tests | registry.test.mjs | Custom fix |
| A10 | Open interest source | done (code) | up/agents-oi, merged | parity-ext.js, extdata/ | CFTC weekly Open_Interest_All, labelled weekly with as-of date. Browser check pending |
| A11 | Missing tests | in progress (NSE Quant done, 31 tests) | up/tests, up/engine | test files | node:test, vitest |
| A12 | Unreliable speed test | in progress | up/tests | perf.test.mjs | Custom fix |
| A13 | Engine rebuilds all bars per redraw | done (code) | up/engine (nse-quant) | gravity-chart-engine.ts | Custom fix |
| N1 | Daily F&O stock list | done (code; not installed) | up/fno-list, merged | dhan-universe.js, registry.js, update-fno-universe.mjs, systemd timer | Existing adapter, public Dhan list. 224 stocks. Deploy: install timer, set GC_DHAN_UNIVERSE_FILE and GC_DHAN_CASH_ONLY=1. Optional: universeInfo in server.js status |
| N2 | Turn off HostBRR tunnel | blocked | - | gravity-chart-tunnel.service | Dependencies mapped; waiting for owner's okay |
| N3 | Remove Kronos | done (code) | up/kronos, merged | server.js, chart.js, studies, docs | Deleted. Server leftovers, all inactive, need approval: gravity-kronos.service and /srv/gravity-kronos (HostBRR); kronos-forecast.service, /home/hermes/projects/kronos, /srv/gravity-kronos, /opt/kronos-plan (Kira) |
| N4 | Holidays list in app | in progress (server wired; panel and client session checks wait for up/alerts) | up/holidays, merged | holidays.js, nse-session.js, dhan.js, server.js, deploy.sh | NSE official; CME secondary copies, 2027 provisional. F&O close 15:45 from 2026-12-07, dated |
| N5 | Alerts and sound | in progress | up/alerts | main.js, new alert modules, styles | Web Audio, custom |
