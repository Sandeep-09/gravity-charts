# SDD ledger — plan: /home/hermes/projects/gravity-chart/docs/superpowers/plans/2026-11-03-kronos-overlay.md

Ruling: no git worktree, execute on the live Kira tree — the Mac checkout is stale per CONTRACT.md, the deployed tree is the source of truth, and the repo rule forbids commits. Cost if wrong: no per-task git rollback; mitigated by per-task backups in /home/hermes/chart-clean-backups/.
Pre-flight: no shared-interface conflicts. Task 1 emits {summary, band, forecast}; Task 2 forwards them verbatim; Task 3 returns them; Task 4 reads {status, forecast, band}; Task 5 sets {...d}. Consistent.
Ruling: forecast colour = T.drawing (existing blue annotation token), band = same at study opacity — reuses an established UI token instead of inventing a hue. Cost if wrong: clashes with user drawings, one token change to fix.

Task 1: complete (service.py _predict + POST /forecast_series; tests: test_forecast_series.py → OK 2227 ms; existing /forecast via test_api.py → 3/3 unchanged)
Task 2: complete (server/src/kronos.js KronosClient; tests: node --test test/kronos.test.js → 7/7)
Ruling: cache key is symbol:tf:lastBarT:horizon — the Node cache had masked a Python fix during verification, and without horizon two charts would serve each other's forecast. Cost if wrong: one extra compute per horizon.
Task 3: complete (GET /api/kronos on 8791; live: NQ 1h 200, GC 1h 200, tf=60 → 400, python stopped → 503, chart stayed active)
Task 4: complete (web/src/chart/kronos-layer.js drawKronos; tests: 5/5 including TZ=Asia/Kolkata)
Ruling: timestamps normalised at both ends — the API emits +00:00 and the layer treats a naive ISO string as UTC. Without it the browser (IST) shifted the forecast 5.5h, which read as a bug in xAtTime. Cost if wrong: none, both forms are handled.
Task 5: complete (studies.js entry, chart.js state/loader/draw, indicators.js autoscale; tests: web 66/66, server 79/79, live NQ 5m + NQ 1h + GC 5m rendered with label and band)
Ruling: draw order moved from after the LVN layer to after the bubbles layer — drawn earlier, the volume profile and candles painted over the forecast and it was invisible. Cost if wrong: forecast overlaps a bubble; z-order is one line.
Ruling: indicators.overlayRange now includes the forecast band — without it autoscale ignored the band and the overlay could sit outside the visible price range. Not in the plan; 6 lines. Cost if wrong: candles get slightly compressed when the band is far away (guarded by the same 15% rule as other overlays).
Ruling: setStudy('kronos') triggers KronosLoad, not setOpt — the Indicators dialog calls setStudy, so the plan's setOpt hook alone never fired. Cost if wrong: toggling the study needs a manual refresh.

Known quirk (pre-existing, not introduced): after a hard reload with cleared caches the chart can come up with panes=0 and no candles until layout() runs. Observed before this feature's draw code was in play; unrelated to Kronos.
Deferred minor: at 1h the default horizon of 30 bars extends past the right edge at default zoom; the Horizon input (5–120) is the lever.
Deferred minor: "Loading kronos…" can appear for one frame after ready; updateLoading is now called on every state change.

Final review: fresh subagent reviewer (ses_e60b64433ffe4NJgySEVzvPvvX), read-only, ran both suites and live checks. Graded 0 Critical, 3 Important, 3 Minor.
Final: fixed invisible errors — no user-visible state when Python was down or bars were short. Test 'shows an unavailable label when the forecast errored' RED→GREEN, suite 68/68. Verified live: python stopped → "Kronos: unavailable — kronos service unreachable: fetch failed", chart unaffected.
Final: fixed inert Horizon input — the client cache key omitted horizon, so changing it did nothing until the next bar. Test 'the key changes when the horizon changes' RED→GREEN, suite 68/68. Verified live: key NQ:300:...:30, 30 points.
Final: fixed forecast input on the forming candle — the history worker returns the still-open bucket; it was both the model input and the cache key. Test 'drops the forming bar so the model never sees a partial candle' RED→GREEN, suite 80/80. Verified live: lastBarT + tf <= now, python last_bar_t matches.
Final: re-graded minor (second pane on an already-loaded series never fetches) to Important by effect — a whole pane silently shows nothing for up to an hour. Fixed with one line at the end of attach(); verified live by switching NQ/GC workspaces. No unit test (DOM-bound).
Final: minor (deferred): lookback is not part of the Node cache key.
Final: minor (deferred): Python 4xx is reported to the browser as 503.
