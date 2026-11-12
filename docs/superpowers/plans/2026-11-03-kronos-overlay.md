# Kronos Forecast Overlay (GC/NQ) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Draw a Kronos-base forecast line and band on the NQ and GC charts at 5m and 1h, computed on demand and cached per bar.

**Architecture:** A new Python endpoint accepts bars in the request body. A Node module on the 8791 server pulls bars from the existing history worker, posts them to Python, and caches by `symbol:tf:lastBarT`. A pure Canvas layer draws the result, loaded by the chart when the `kronos` study is on.

**Tech Stack:** Python 3.12 + Flask/waitress + torch CPU (existing venv), Node 26 ES modules (no framework, no new deps), plain ES modules + Canvas 2D (no build step).

**Spec:** `docs/superpowers/specs/2026-11-03-kronos-overlay-design.md`

## Global Constraints

- Edit the live tree on Kira: `/home/hermes/projects/gravity-chart/`. The Mac checkout is stale; do not deploy from it.
- No git commits. The repo rule is "do not commit"; each task backs up changed files to `/home/hermes/chart-clean-backups/<name>-before-<UTC timestamp>/` instead.
- No new npm dependencies. Node 26 plain ES modules only.
- No new Python dependencies. Use the existing venv `/home/hermes/projects/kronos/.venv`.
- `tf` gate: only `300` and `3600`. Anything else is rejected before any compute.
- Defaults: `horizon=30`, `lookback=400`, `temperature=1.0`, `top_p=0.9`, `samples=1`.
- The chart server keeps `MemoryMax=2G` and `Nice=10`; the Python service keeps `CPUQuota=800%`, `MemoryMax=6G`. Do not change either unit.
- Never open a public port. `8794` stays bound to `127.0.0.1`.
- Never run `stop`/`restart` on `gravity-chart.service` while a live session is capturing unless the task says so; restart is allowed and required after server changes, and it re-attaches its feeds.
- Tests run with `node --test` from the directory that owns them.

## Review Focus

- **Python service down or slower than the timeout.** The chart must still draw candles and must not throw an unhandled rejection or spin. Owned by Task 3 (route) and Task 5 (UI state).
- **A new bar closes while a cached forecast exists.** A forecast computed on bar N must never be shown as if it were for bar N+1. Owned by Task 2 (cache key).
- **Two panes open on the same symbol and timeframe.** They must share one compute, not run two 14s jobs. Owned by Task 2 (in-flight map).
- **A timeframe other than 300/3600, including 1m and daily.** Must return a clean 400 and never call Python. Owned by Task 2 and Task 3.
- **Fewer than 64 bars available (new contract, first bars of a session).** Must fail cleanly with a readable error, not a stack trace or a NaN forecast. Owned by Task 1 and Task 2.

---

### Task 1: Python `POST /forecast_series`

**Files:**
- Modify: `/home/hermes/projects/kronos/service.py` (add route; extract the shared prediction path)

**Interfaces:**
- Consumes: existing `_state["predictor"]`, `_lock`, `MODEL_DIR`.
- Produces: `POST /forecast_series` accepting
  `{"bars":[{"t":ms,"o":f,"h":f,"l":f,"c":f,"v":f}],"horizon":30,"temperature":1.0,"top_p":0.9,"samples":1}`
  and returning
  `{"model":"Kronos-base","horizon":int,"inference_ms":int,"last_bar_t":int,"last_close":float,"summary":{"pred_close_last":float,"pred_return_pct":float,"pred_band_low":float,"pred_band_high":float,"pred_step_vol_pct":float},"band":{"low":float,"high":float},"forecast":[{"t":iso,"open":float,"high":float,"low":float,"close":float,"volume":float}]}`.
  Errors: `400 {"error":str}` for fewer than 64 bars or bad payload.

- [ ] **Step 1: Add the failing smoke test**

Create `/home/hermes/projects/kronos/test_forecast_series.py`:

```python
import json, subprocess, sys
bars = json.load(open("/home/hermes/projects/kronos/test_bars.json"))
payload = json.dumps({"bars": bars, "horizon": 15})
out = subprocess.run(["curl", "-s", "-X", "POST", "http://127.0.0.1:8794/forecast_series",
                      "-H", "Content-Type: application/json", "-d", payload],
                     capture_output=True, text=True).stdout
d = json.loads(out)
assert "error" not in d, d
assert len(d["forecast"]) == 15
assert d["band"]["low"] <= d["band"]["high"]
print("OK", d["inference_ms"], "ms")
```

- [ ] **Step 2: Run it and watch it fail**

Run: `.venv/bin/python test_forecast_series.py`
Expected: `KeyError: 'forecast'` or a 404 HTML body — the route does not exist yet.

- [ ] **Step 3: Extract `_predict` and add the route**

In `service.py`, move the body of `forecast()` after bar fetching into
`def _predict(df, step_ms, pred_len, temperature, top_p, samples)` returning the
same dict `forecast()` returns today. `forecast()` keeps its DB read and calls it.
Then add:

```python
@app.post("/forecast_series")
def forecast_series_route():
    body = request.get_json(silent=True) or {}
    bars = body.get("bars") or []
    try:
        if len(bars) < 64:
            raise ValueError(f"need >= 64 bars, got {len(bars)}")
        df = pd.DataFrame(
            [{"t": b["t"], "open": b["o"], "high": b["h"], "low": b["l"],
              "close": b["c"], "volume": b["v"]} for b in bars]
        ).sort_values("t").reset_index(drop=True)
        out = _predict(df, int(body.get("step_ms", 60000)),
                       int(body.get("horizon", 30)),
                       float(body.get("temperature", 1.0)),
                       float(body.get("top_p", 0.9)),
                       int(body.get("samples", 1)))
        return jsonify(out)
    except Exception as exc:
        return jsonify(error=str(exc)), 400
```

`_predict` must set `"band": {"low": ..., "high": ...}` alongside `"summary"`.

- [ ] **Step 4: Create the bar fixture and run the test**

Copy 100 one-minute bars from the GC/NQ DB into
`/home/hermes/projects/kronos/test_bars.json` as
`[{"t":ms,"o":..,"h":..,"l":..,"c":..,"v":..}, ...]` (read-only SQLite query, no
writes), restart the unit, then run the test.
Run: `systemctl restart kronos-forecast && sleep 4 && .venv/bin/python test_forecast_series.py`
Expected: `OK <n> ms` and `len(forecast) == 15`.

- [ ] **Step 5: Verify the existing endpoint still works**

Run: `python3 /tmp/test_api.py`
Expected: the same three lines as before (NIFTYX6 and EQ:360ONE), no errors.

- [ ] **Step 6: Back up and record**

```bash
mkdir -p /home/hermes/chart-clean-backups/kronos-series-$(date -u +%Y%m%dT%H%M%SZ)
cp /home/hermes/projects/kronos/service.py <that dir>/service.py
```

---

### Task 2: Node `KronosClient` with cache and in-flight dedupe

**Files:**
- Create: `server/src/kronos.js`
- Test: `server/test/kronos.test.js`

**Interfaces:**
- Consumes: `history.run(op, args, {signal})` returning a JSON `Buffer` shaped
  `{symbol, tick, tf, bars:[{t,o,h,l,c,v,bv,sv,n}]}`; global `fetch`.
- Produces: `export class KronosClient` with
  `constructor({ history, fetchImpl = fetch, url = process.env.KRONOS_URL || 'http://127.0.0.1:8794', timeoutMs = 120000 } = {})`
  and `async forecast({ sym, tf, horizon = 30, lookback = 400 })` returning
  `{symbol, tf, generatedAt, lastBarT, inferenceMs, lastClose, summary, band, forecast}`.
  Throws `Error` with `.status = 400` for a bad `tf` or too few bars, `.status = 503`
  when the upstream call fails or times out.

- [ ] **Step 1: Write the failing tests**

`server/test/kronos.test.js`, four cases:

```js
test('rejects a timeframe outside 300/3600 without calling history', ...)
test('caches by symbol:tf:lastBarT and does not refetch for the same bar', ...)
test('dedupes two concurrent calls into one upstream request', ...)
test('maps an upstream failure to status 503', ...)
```

Use a fake `history = { run: async () => Buffer.from(JSON.stringify({symbol:'NQZ6',tick:.25,tf:300,bars:makeBars(400)})) }`
and a fake `fetchImpl` that counts calls.

- [ ] **Step 2: Run and watch them fail**

Run: `cd /home/hermes/projects/gravity-chart/server && node --test test/kronos.test.js`
Expected: `Cannot find module '../src/kronos.js'`.

- [ ] **Step 3: Implement `KronosClient`**

- Gate `tf` with `new Set([300, 3600])`; throw `Object.assign(new Error('unsupported tf'), {status:400})`.
- `lastBarT = bars.at(-1).t`; key = `${sym}:${tf}:${lastBarT}`.
- Cache is a `Map` of key → result; in-flight is a `Map` of key → Promise. Delete the
  in-flight entry in `finally`.
- `AbortSignal.timeout(this.timeoutMs)` on the fetch; non-2xx or throw → `.status = 503`.
- Send only `{bars: bars.map(({t,o,h,l,c,v}) => ({t,o,h,l,c,v})), horizon}` — never the footprint.

- [ ] **Step 4: Run the tests**

Run: `node --test test/kronos.test.js`
Expected: 4 passing.

- [ ] **Step 5: Back up the new file location**

```bash
mkdir -p /home/hermes/chart-clean-backups/kronos-client-$(date -u +%Y%m%dT%H%M%SZ)
cp src/kronos.js test/kronos.test.js <that dir>/
```

---

### Task 3: `GET /api/kronos` route

**Files:**
- Modify: `server/src/server.js` (import + one case in `api()`)

**Interfaces:**
- Consumes: `KronosClient` from Task 2, `history` already constructed in `server.js`, `symParam`, `intParam`, `sendJson`.
- Produces: `GET /api/kronos?symbol=NQ&tf=300&horizon=30&lookback=400`.

- [ ] **Step 1: Wire the route**

Add `const kronos = new KronosClient({ history });` beside the other instances, and:

```js
case '/api/kronos': {
  const sym = symParam(q);
  const tf = intParam(q, 'tf', 300);
  const horizon = intParam(q, 'horizon', 30, 1, 120);
  const lookback = intParam(q, 'lookback', 400, 64, 512);
  return sendJson(req, res, 200, await kronos.forecast({ sym, tf, horizon, lookback }));
}
```

- [ ] **Step 2: Restart and verify live**

Run: `systemctl restart gravity-chart && sleep 5 && curl -s 'http://127.0.0.1:8791/api/kronos?symbol=NQ&tf=3600' | head -c 400`
Expected: JSON with `forecast` of 30 entries and a `band`.

- [ ] **Step 3: Verify the rejections**

Run: `curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:8791/api/kronos?symbol=NQ&tf=60'`
Expected: `400`.
Run: `systemctl stop kronos-forecast && curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:8791/api/kronos?symbol=GC&tf=3600' && systemctl start kronos-forecast`
Expected: `503`, then the unit is started again. Confirm with `systemctl is-active kronos-forecast`.

- [ ] **Step 4: Confirm ingest is unaffected**

Run: `curl -s 'http://127.0.0.1:8791/api/status' | head -c 300`
Expected: the usual status payload, no error. `systemctl status gravity-chart --no-pager | head -5` shows `active (running)`.

---

### Task 4: Canvas layer `drawKronos`

**Files:**
- Create: `web/src/chart/kronos-layer.js`
- Test: `web/src/chart/test/kronos-layer.test.mjs`

**Interfaces:**
- Consumes: a chart-like object exposing `xAtTime(t)`, `y(pane, price)`, `tick`, `decimals`, `plotW`, `studyIn(id)`, and `kronos = {status, lastBarT, forecast:[{t,close,high,low}], band:{low,high}}`.
- Produces: `export function drawKronos(ch, ctx, pane)`.

- [ ] **Step 1: Write the failing tests**

Match the style of `lvn-overlay.test.mjs` (fake ctx recording calls):

```js
test('draws nothing unless status is ready', ...)      // calls.length === 0
test('draws a band polygon and a dashed close path', ...) // save/restore, setLineDash non-empty, >=2 stroke calls
test('clips to the plot rect and respects opacity input', ...) // first fillStyle assignment uses studyIn('kronos').opacity
```

- [ ] **Step 2: Run and watch them fail**

Run: `cd /home/hermes/projects/gravity-chart/web && node --test src/chart/test/kronos-layer.test.mjs`
Expected: `Cannot find module '../kronos-layer.js'`.

- [ ] **Step 3: Implement `drawKronos`**

- Return immediately unless `ch.kronos?.status === 'ready'` and `forecast.length > 0`.
- `ctx.save()`, clip a rect of `(0, pane.top, ch.plotW, pane.h)`, `restore()` at the end.
- Band: `beginPath()`, `moveTo` along `high` left→right, `lineTo` back along `low`
  right→left, `closePath()`, `fill()` with `fillStyle` set from
  `ch.studyIn('kronos').opacity`.
- Close path: `setLineDash([4,3])`, `stroke()`.
- Colour from `theme.js` tokens already used for forecast/annotation; no hard-coded hex.

- [ ] **Step 4: Run the tests**

Run: `node --test src/chart/test/kronos-layer.test.mjs`
Expected: 3 passing.

---

### Task 5: Chart integration and toggle

**Files:**
- Modify: `web/src/chart/studies.js` (STUDIES entry)
- Modify: `web/src/chart/chart.js` (state, load, draw call, legend)
- Test: `web/src/chart/test/kronos-state.test.mjs`

**Interfaces:**
- Consumes: `drawKronos` (Task 4), `/api/kronos` (Task 3), `studyVis`/`studyIn`.
- Produces: chart method `KronosLoad()` and `chart.kronos` state.

- [ ] **Step 1: Add the study entry**

```js
{ id: 'kronos', flag: 'kronos', title: 'Kronos Forecast', position: 'overlay',
  desc: 'Kronos-base forecast for the next bars, drawn past the last candle. 5m and 1h only.',
  inputs: [num('horizon', 'Horizon (bars)', 30, 5, 120, 5, 'Display'),
           num('opacity', 'Band opacity', .12, .03, .4, .01, 'Display')] }
```

Default the flag off (`kronos: false`) so nothing computes until it is switched on.

- [ ] **Step 2: Add state and loader to `chart.js`**

`this.kronos = { status: 'idle' }` in the constructor. Then:

```js
async KronosLoad() {
  const tf = this.s.tf;
  if (!this.studyVis('kronos') || (tf !== 300 && tf !== 3600)) { this.kronos = { status: 'idle' }; return; }
  const key = this.s.root + ':' + tf + ':' + (this.bars.at(-1)?.t ?? 0);
  if (this.kronos.key === key && this.kronos.status !== 'error') return;
  this.kronos = { status: 'loading', key };
  this.invalidate(); this.legend?.render();
  try {
    const r = await fetch(`/api/kronos?symbol=${encodeURIComponent(this.s.root)}&tf=${tf}&horizon=${this.studyIn('kronos').horizon}`, { cache: 'no-store' });
    const d = await r.json();
    this.kronos = r.ok ? { status: 'ready', key, ...d } : { status: 'error', key, error: d.error || r.status };
  } catch (e) { this.kronos = { status: 'error', key, error: String(e.message || e) }; }
  this.invalidate(); this.legend?.render();
}
```

Call `this.KronosLoad()` at the end of `attach()` and from `setOpt` when the key
being set is `kronos`. A new bar arrives through the existing bar-close path;
call `KronosLoad()` there too — the changed `lastBarT` makes the key differ.

- [ ] **Step 3: Draw and label**

In `drawMain()`, next to `drawLVNZones`: `if (!hidePrice && this.studyVis('kronos')) drawKronos(this, ctx, mp);`.
In the legend loading list, add `if (this.kronos.status === 'loading') L.push('kronos');`
and when ready render `Kronos 30x5m  <pred_return_pct>%  [low–high]`; when error render `Kronos: unavailable`.

- [ ] **Step 4: Write the state test**

`web/src/chart/test/kronos-state.test.mjs` with a fake chart:
- `tf=60` → state stays `idle` and `fetch` is never called.
- `tf=300`, study off → `idle`, no fetch.
- `tf=300`, study on → one fetch, state `ready`.
- fetch rejects → state `error`, no throw.

- [ ] **Step 5: Run all web tests**

Run: `cd /home/hermes/projects/gravity-chart/web && node --test src/chart/test/*.test.mjs`
Expected: the existing suite still passes plus the new files.

- [ ] **Step 6: Deploy check**

The web app is served from disk with no build step, so a hard reload picks it up.
Verify by opening `http://kira:8791`, switching to NQ 5m, enabling **Kronos Forecast**
under Studies, and confirming the dashed line and band appear after the compute.
Capture a screenshot for the record.

- [ ] **Step 7: Back up before/after**

```bash
mkdir -p /home/hermes/chart-clean-backups/kronos-overlay-$(date -u +%Y%m%dT%H%M%SZ)
cp web/src/chart/studies.js web/src/chart/chart.js web/src/chart/kronos-layer.js <that dir>/
```

---

## Self-review notes

- Spec sections map: Python endpoint → Task 1; Node client/cache → Task 2; route → Task 3; canvas layer → Task 4; toggle/state/legend → Task 5.
- Deferred by design: writing forecasts to SQLite for later scoring (spec "Left to the builder").
- All five Review Focus items have an owning test.
