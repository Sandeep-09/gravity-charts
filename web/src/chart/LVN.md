# Session LVN Zones

Enable: Indicators → search “Session LVN Zones” → Add. Expand the chart legend to change settings or hide/remove the study. Settings are saved with the workspace.

The amber bands identify bounded low-total-volume valleys between two higher-volume areas. Session Volume Profile and the detector share `/api/profile` rows from the entire recorded session selected by the rightmost visible bar. Changing zoom or intraday candle interval does not change the input price profile for that session. Panning to another session selects that session. ETH rolls at 18:00 America/New_York with daylight-saving handling; Session VP’s RTH-only setting applies to both studies, including when its histogram is hidden. NQ RTH is 09:30–16:00 ET; GC is 08:20–13:30 ET. Daily and higher intervals are unsupported.

Symbol defaults: NQ uses 8-tick bins and a 12-bin shoulder search; GC uses 4-tick bins and a 24-bin shoulder search. Both smooth with a centered 3-bin mean and require valley volume ≤45% of the smaller shoulder and that shoulder ≥10% of the maximum smoothed bin. Extend boundaries through contiguous bins ≤50% of the smaller shoulder. Reject zones wider than 8 bins, profile tails and sessions with less than 200 recorded volume. Rank by relative valley depth and shoulder significance, keep at most 5 non-overlapping zones. All thresholds are configurable engineering defaults, not rules attributed to Yush. Ranking is not a win probability.

A developing profile refreshes at most once every 2 seconds, shared across chart panes for the same symbol/session/settings. Zones may move or disappear as volume builds. Closed sessions use their complete recorded profile, including trades later than a historical candle being viewed: this is a structural map, not a causal replay/backtest signal. Disconnects and request failures mark retained zones stale; switching symbol/session clears the old zones. Polling stops when no visible study needs the data.

The input is recorded executed volume (buy + sell). Missing internal price rows are treated as zero recorded volume; an incomplete recording can therefore affect the shape. This version does not independently certify feed coverage. It does not infer resting liquidity, absorption, trade direction, or guaranteed support/resistance. It does not place trades or generate entry alerts. Session-profile valleys and light areas within individual footprints are related observations but are not interchangeable signals.

Modules: `lvn.js` is the pure shape detector; `../data/session-profile.js` manages session ranges and shared requests; `session-profile-layer.js` manages chart lifecycle; `lvn-overlay.js` renders bands and labels without changing autoscale.

Validation: detector fixtures, inclusive tick geometry, DST/session boundaries, shared requests, throttling, reconnect/error handling and late-response cancellation. Run `node --test web/src/chart/test/*.test.mjs web/src/data/test/*.test.mjs web/src/indicators/test/*.test.mjs` from the project root; backend regression tests use `npm test` in `server/`.

The Defaults button restores the preset for the chart symbol. Saved custom LVN inputs override these defaults. Presets are provisional ETH shape settings from `research/lvn-settings-20261022/REPORT.md`, not optimized trading signals.
