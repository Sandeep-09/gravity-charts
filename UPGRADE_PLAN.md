# Upgrade plan

Integration branches: `feat/kira-upgrade` here, and `feat/kira-upgrade` in nse-quant-platform.
Status: todo / in progress / done / blocked. Nothing is pushed or deployed without the owner's confirmation.
The Stocks group alert services on Kira stay stopped.

| ID | Task | Status | Branch | Files | Approach |
|---|---|---|---|---|---|
| A1 | Save live-only Kira code in git | done | baseline/kira-live | web/, server/ | Snapshot, 3-way merge with main |
| A2 | Save NSE Quant engine in git | done | nse-quant feat/kira-upgrade | apps/web, packages | Snapshot |
| A3 | Nifty tabs and F&O list empty on Kira | blocked | - | service config | Needs owner decision: depends on N2 |
| A4 | Agents panel hangs | in progress | up/agents-oi | server/src/agent-proxy.js, agent/ | Custom fix |
| A5 | Kronos unreachable | in progress | up/kronos | see N3 | Resolved by removal |
| A6 | 2027 NSE holidays | in progress | up/holidays | see N4 | Official source |
| A7 | NSE Quant canvas font | in progress | up/engine (nse-quant) | gravity-chart-engine.ts | Custom fix |
| A8 | NSE Quant engine gaps | in progress | up/engine (nse-quant) | gravity-chart-engine.ts, candle-chart.tsx | Custom fix |
| A9 | MomenTrade test contract | in progress | up/tests | registry.test.mjs | Custom fix |
| A10 | Open interest source | in progress | up/agents-oi | ext data, parity-ext.js | Existing public data, labelled honestly |
| A11 | Missing tests | in progress | up/tests, up/engine | test files | node:test, vitest |
| A12 | Unreliable speed test | in progress | up/tests | perf.test.mjs | Custom fix |
| A13 | Engine rebuilds all bars per redraw | in progress | up/engine (nse-quant) | gravity-chart-engine.ts | Custom fix |
| N1 | Daily F&O stock list | done (code; not installed) | up/fno-list, merged | dhan-universe.js, registry.js, update-fno-universe.mjs, systemd timer | Existing adapter, public Dhan list. 224 stocks. Deploy: install timer, set GC_DHAN_UNIVERSE_FILE and GC_DHAN_CASH_ONLY=1. Optional: universeInfo in server.js status |
| N2 | Turn off HostBRR tunnel | blocked | - | gravity-chart-tunnel.service | Dependencies mapped; waiting for owner's okay |
| N3 | Remove Kronos | in progress | up/kronos | server.js, chart.js, UI, docs | Deletion |
| N4 | Holidays list in app | in progress | up/holidays | nse-session.js, data, new UI module | Custom, wired in batch 2 |
| N5 | Alerts and sound | in progress | up/alerts | main.js, new alert modules, styles | Web Audio, custom |
