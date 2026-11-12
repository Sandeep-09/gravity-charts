# Kronos forecast overlay for GC and NQ — design

2026-11-03 · status: awaiting approval

## Intent

Draw a Kronos-base forecast on the GC and NQ charts at 5-minute and 1-hour
timeframes, so the forecast is visible where the trading decision is made.

## Why

Kronos already runs on Kira (`kronos-forecast.service`, 127.0.0.1:8794) and
serves forecasts from the Nifty SQLite DB. The missing last mile is seeing the
result on the chart the trader actually looks at.

## Goals

- Dashed forecast close path plus a low/high band extending past the last bar.
- Works on the 8791 (GC/NQ) instance, following the chart's own timeframe.
- First open of a symbol/timeframe pays the compute once (~14s at 400/30);
  every later draw is instant until a new bar closes.
- On/off toggle like the existing studies.
- The existing API, ingest and rendering paths are untouched.

## Non-goals

- No trade signal, no alerts, no order routing.
- No other symbols (the 437 Dhan scrips are out of scope) and no other
  timeframes than 300s and 3600s.
- No fine-tuning, no claim that the forecast is accurate.

## Constraints

- Node chart server runs `MemoryMax=2G`, `Nice=10`; the Python service has
  `CPUQuota=800%`, `MemoryMax=6G`.
- Kronos has no KV cache: cost is roughly `context x horizon`. 400 bars / 30
  steps measured ~14s; 256 / 15 measured ~5s.
- Web app is plain ES modules + Canvas 2D, no build step.
- `history.run('bars', …)` is the only supported way for the server to read bars.
- CONTRACT.md: no public ports, no UFW changes, no commits.

## Approaches considered

**A. Lazy proxy with cache — chosen.** A new `/api/kronos` route reads bars from
the existing history worker, posts them to the Python service, caches by
`symbol:tf:lastBarT`. ~150 lines across three files. Nothing runs while idle.

**B. Precompute worker — rejected.** A timer would score both symbols at each
bar close. Charts never wait, and predictions accumulate for later scoring, but
it adds a table and a second moving part and burns CPU with no chart open. Can
be layered on later; the cache design already writes nothing.

**C. Client-side inference — rejected.** The model is 391MB and lives
server-side; the browser never sees it.

## Design

### Python (`/home/hermes/projects/kronos/service.py`)

New `POST /forecast_series`:

```json
{"bars":[{"t":ms,"o":..,"h":..,"l":..,"c":..,"v":..}], "horizon":30,
 "temperature":1.0, "top_p":0.9, "samples":1}
```

Returns the same shape as the existing `/forecast` (forecast array plus
summary). Rejects fewer than 64 bars, clamps lookback to 512 and horizon to
120. The existing DB-reading `/forecast` stays for the Nifty side.

### Node (`server/src/kronos.js` + one route in `server.js`)

```
GET /api/kronos?symbol=NQ&tf=300&horizon=30&lookback=400
```

1. Reject `tf` outside `{300, 3600}`.
2. `history.run('bars', {sym, tf, from: null, to: now, limit: lookback, fp: false})`.
3. If the last bar is unchanged, serve the cached result.
4. Otherwise POST to `http://127.0.0.1:8794/forecast_series` with a 120s timeout.
5. Store `{generatedAt, lastBarT, forecast, band, summary}` in a Map keyed
   `sym:tf:lastBarT`; store the in-flight promise so two panes do not compute
   the same thing twice.
6. `503 {"error": "..."}` when the Python service is down or slow.

No new table, no timer, nothing persisted.

### Web

- `web/src/chart/kronos-layer.js`: `drawKronos(chart, ctx, mp, a, b)` — dashed
  close polyline and a translucent band polygon, both clipped to the plot area.
- `Chart` holds `this.kronos = {status, tf, lastBarT, forecast, band}`; fetches
  on symbol or timeframe change when the study is on, and on bar close.
- Toggle registered as study `kronos` next to `lvn` / `svp`, persisted with the
  rest of the chart settings.
- While a forecast is in flight the legend shows `Kronos: computing…`; after
  ~14s it shows the predicted move and band.

## Decisions made

- Only `tf` 300 and 3600 are accepted; anything else returns 400.
- Default `horizon=30`, `lookback=400` (14s). A future fast mode can pass 256/15.
- Cache lives in process memory; a restart simply recomputes.
- The UI never blocks: the chart draws normally, the layer appears when ready.

## Left to the builder

- Colour tokens, dash pattern, band alpha (follow `theme.js`).
- Exact legend wording and whether the toggle sits under Studies.
- Test fixtures: a recorded `/api/kronos` response for the layer unit test.
- Whether to also write each computed forecast to SQLite for later scoring —
  explicitly deferred, not part of this build.
