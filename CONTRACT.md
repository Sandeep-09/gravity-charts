# Gravity Chart — shared contract (v1)

Our own order-flow chart for live CME **NQ** and **GC** from the Rithmic MBO (L3) DataProbe recorder
on the `trading` VPS. The look and UX follow the OpenMarket (Kiyotaka) chart closely,
but **all code, names and logos are our own**. Never copy OpenMarket code, logos or the
"openmarket" / "kiyotaka" names into this project. Lucide icons (ISC) and Google fonts (OFL) are fine.

## Layout and ownership (one owner per folder, so nobody touches anyone else's files)

| Path | Owner | What |
|---|---|---|
| `spec/` | UI-spec agent | `UI-SPEC.md`, `tokens.json`, `screens/*.png`, `icons/` (reference only) |
| `server/` | server agent | Node 26 engine, API, WebSocket, deploy script, systemd unit |
| `web/` (except `web/src/indicators/`) | web agent | Frontend app: plain ES modules + Canvas 2D, **no build step** |
| `web/src/indicators/` | indicators agent | Indicator library (pure functions) + tests |
| `CONTRACT.md` | lead (main session) | Change only by asking the lead |

- Local repo: `/Users/sandeep/Projects/trading-dashboards/gravity-chart` (git initialised; **do not commit**).
- Deploy target: `trading:/home/hermes/projects/gravity-chart/` (owned by `hermes`). Copy with `server/deploy.sh`.
- The service runs as `hermes` on **127.0.0.1:8791** and serves `web/` at `/`, the API at `/api/*` and the WebSocket at `/ws`.
- Reach it from the Mac with `ssh -N -o ExitOnForwardFailure=yes -L 8791:127.0.0.1:8791 trading`. First check whether `curl -s localhost:8791/api/status` already answers: another agent may already have a tunnel open.
- Never open a public port and never change UFW, other services, MotiveWave or the probe.
  The `trading` box has 4 cores and is already busy. Run under `Nice=10` and keep CPU modest.

## Data source (read-only)

- Probe events: `/home/hermes/MotiveWave Extensions/logs/DataProbe/events/<CONTRACT>-<instance>/`.
  - Files are `YYYY-MM-DD-<session>-NNNNNN.jsonl`. The live file grows; closed files are gzipped to `.jsonl.gz`.
  - A new `<CONTRACT>-<instance>` folder appears whenever MotiveWave or the watchdog restarts a chart.
- Status snapshots: `.../DataProbe/<CONTRACT>-<instance>.json`. They are rewritten every second; check `written_at_ms`.
- Each JSON line carries `seq`, `session`, `received_at_ms` and `type`. Types:
  - `trade`, with `data`: `source_at_ms`, `price`, `volume_float`, `bid_price`, `ask_price`, `is_ask_tick` (true = buy aggressor),
    `exchange_order_id` (resting order), `aggregate_exchange_order_id` (aggressor order).
  - `depth_diff`, with `data.upsert` = `{ "bid:N"|"ask:N": {is_ask, price, size, order_count_reported, orders:[{exchange_order_id, quantity}]}}`
    and `data.deleted` = [keys]. **Keys are level indexes (0 = best), not prices.** When the best price moves, many keys are re-upserted.
    An upsert replaces the whole level.
  - `depth_pdiff` (probe 1.4.0+, replaces `depth_diff`): same level objects, keyed `"bid@<price>"`/`"ask@<price>"`; `data.deleted` lists price keys. Rows are best-first by price, so a new level no longer re-sends every deeper row. Apply in writer `seq` order after the latest checkpoint; a size-0 level removes that price.
  - `checkpoint`, with `data.book` = the full book in the same key format. One is written at every segment start.
  - Ignore `instrument_property`, `metrics` and `segment_start`; they are L1 property noise and probe health.
- An existing trade-only store, `/home/hermes/orderflow/data/trades.db` (SQLite, read-only for us), has a table
  `trades(contract, ts, price, vol, buy, oid, agg, session, seq)` going back to 2026-10-21 05:30 IST. Use it for fast trade backfill.
- Big Trades rules (MotiveWave AggregateFilter) are in `/home/hermes/projects/bigtrades-tap/bigtrades.py`:
  1. Merge consecutive fills with the same non-zero aggressor id.
  2. Merge consecutive groups with the same side and price while `t - group_first_t <= 100 ms`.
  3. Keep groups with size >= min. Price is the VWAP; time, side and id come from the last fill.

## Conventions

- Time is epoch **milliseconds** (UTC). Trades use `source_at_ms`; book and heatmap use `received_at_ms`.
- Price ticks: `pt = Math.round(price / tick)`. Footprint, profile, heatmap and book levels use integer `pt`; `o/h/l/c` are floats.
- Side: `+1` = buy aggressor (`is_ask_tick: true`), `-1` = sell aggressor.
- Symbols: `NQ` → tick 0.25, point value $20, 2 decimals. `GC` → tick 0.1, point value $100, 1 decimal.
  The API accepts the root (`NQ`) or a contract (`NQZ6`); the root resolves to the newest live contract.
- Sessions: CME Globex trading day opens 18:00 America/New_York and closes 17:00. RTH: NQ 09:30–16:00 ET, GC 08:20–13:30 ET.
- Intraday bar time `t = floor(ts / tfms) * tfms`. Daily bars (`tf=86400`) are anchored to the 18:00 ET session open.

## HTTP API (all JSON, gzip when `Accept-Encoding: gzip`)

- `GET /api/symbols` →
  `[{"symbol":"NQZ6","root":"NQ","name":"E-mini Nasdaq-100","exchange":"CME","tick":0.25,"pointValue":20,"decimals":2,"live":true,"lastPrice":30049.75,"lastTs":1792601688500,"prevClose":29717.0,"dayVolume":613700,"session":{"tz":"America/New_York","open":"18:00","close":"17:00","rthOpen":"09:30","rthClose":"16:00"}}]`
- `GET /api/bars?symbol=NQ&tf=300&from=&to=&limit=500&fp=1`
  - `tf` in seconds: 1,5,10,15,30,60,120,180,300,600,900,1800,3600,7200,14400,86400.
  - With no `from`: the last `limit` bars (default 500, max 5000) ending at `to` (default now).
  - Returns `{"symbol":"NQZ6","tick":0.25,"tf":300,"bars":[{"t":..,"o":..,"h":..,"l":..,"c":..,"v":..,"bv":..,"sv":..,"n":..,"fp":[[pt,sellVol,buyVol],...]}]}`.
    `fp` is only present when `fp=1`, sorted by `pt` ascending. `n` = number of fills. Delta = `bv - sv`.
- `GET /api/trades?symbol=NQ&from=&to=&limit=5000` → `{"symbol":"NQZ6","trades":[[ts,price,size,side,aggId,oid],...]}`, ascending.
- `GET /api/bigtrades?symbol=NQ&from=&to=&min=1` → `{"symbol":"NQZ6","trades":[[ts,price,size,side,fills,aggId],...]}`, using the MotiveWave merge rules above.
- `GET /api/profile?symbol=NQ&from=&to=&va=0.7` → `{"symbol":"NQZ6","tick":0.25,"rows":[[pt,sellVol,buyVol],...],"poc":pt,"vah":pt,"val":pt,"total":v}`.
  - Value area: start at the POC (the highest total). Repeatedly add the larger of the row directly below and the row directly above (a tie goes to the row below) until the total reaches `va` × total.
- `GET /api/heatmap?symbol=NQ&from=&to=&res=1000&lo=<pt>&hi=<pt>` →
  `{"symbol":"NQZ6","tick":0.25,"res":1000,"cols":[{"t":ms,"b":[[pt,size],...],"a":[[pt,size],...]}]}`.
  - The base resolution is 1000 ms, from resting book snapshots of about ±400 ticks around mid.
  - When `res` is larger, each output level is the maximum size seen in its window. `lo`/`hi` clip the price range.
- `GET /api/book?symbol=NQ&depth=50&orders=0|1` → `{"symbol":"NQZ6","ts":ms,"bids":[[pt,size,count],...],"asks":[[pt,size,count],...]}`.
  - Bids are sorted best first (descending), asks best first (ascending).
  - With `orders=1` each level gains a 4th item: `[[oid,qty],...]` in queue order.
- `GET /api/status` → health per symbol: `instance`, `session`, `lastEventAgeMs`, `tradesToday`, `bookLevels`, `probeDroppedCallbacks`, `backfill`, `errors`.

## WebSocket `/ws` (JSON text frames)

Client → server:
- `{"op":"subscribe","symbol":"NQ","channels":["trades","book","heat"],"depth":100}`
- `{"op":"unsubscribe","symbol":"NQ"}`

Server → client:
- `{"ch":"hello","serverTime":ms,"symbols":[...same as /api/symbols...]}`
- `{"ch":"trades","symbol":"NQZ6","data":[[ts,price,size,side,aggId,oid],...]}`. Batched; flushed every ≤50 ms when not empty.
- `{"ch":"book","symbol":"NQZ6","ts":ms,"bids":[[pt,size,count],...],"asks":[[pt,size,count],...]}`. Top `depth` levels per side, at most 10 per second.
- `{"ch":"heat","symbol":"NQZ6","t":ms,"b":[[pt,size],...],"a":[[pt,size],...]}`. One heatmap column per second, in the `/api/heatmap` format.
- `{"ch":"status", ...}` every 5 s; `{"ch":"ping","t":ms}` every 15 s.

The client builds the forming bar, its footprint and CVD itself from `trades`, using the same bar alignment as the server.

## Indicator module interface (`web/src/indicators/`)

```js
// web/src/indicators/index.js
export const INDICATORS = { [id]: definition, ... };
// definition:
{
  id: "rsi", title: "RSI", group: "Momentum",
  position: "overlay" | "pane",            // overlay = drawn on the price chart, pane = its own sub-pane
  inputs: [{ name, label, type: "number"|"boolean"|"select"|"color"|"color[]"|"source", default, min, max, step, options }],
  needs: ["bars"] | ["bars","trades"] | ["bars","footprint"],
  compute(ctx) // ctx = { bars, inputs, tick, trades?, symbol } -> result
}
// result:
{
  plots:  [{ id, title, type: "line"|"histogram"|"area"|"step"|"dots", color, width, values: Float64Array /*NaN = gap*/, colors?: (string|null)[] }],
  fills:  [{ from: plotId, to: plotId, color }],
  levels: [{ value, color, dash: true }],          // horizontal reference lines in a pane
  shapes: [{ i, price, kind: "circle"|"label"|"line", size, color, text, ... }] // bubbles, labels, zigzag lines
}
```
Bars passed to `compute` are `{t,o,h,l,c,v,bv,sv,n}`, ascending.

## Indicator result extensions (v1.1, added by the lead)
The indicator library (done, 36 entries, 142 tests passing) returns more fields than the base result format.
The renderer must support all of them. The authoritative table is in `web/src/indicators/README.md` (around lines 45–65):
- **plot fields**
  - `visible:false`: anchor series; don't stroke it and leave it out of the legend
  - `breaks:[i]`: don't join bar i-1 to bar i
  - `widths` per bar
  - `type:"candles"` with `open/high/low/close`
  - `ext`/`extColors`: values projected past the last bar, one bar interval apart
- **fill fields**
  - `from`/`to` may be a **number**, meaning a constant level
  - `colors`/`extColors`: a colour per bar
- **shape fields**
  - `t`/`atTime`
  - `kind` is one of `line` (`i2`, `t2`, `price2`, `width`, `dash`, `extend`), `label` (`position`, `background`), `circle`/`square` (`size` = diameter in CSS px, `stroke`, `text`, `tooltip`, `glow`), or `triangle-up`/`triangle-down`
- **result fields**
  - `rows` + definition `display:"table"`: the Bar Statistics table under the bars
  - `table:{position,rows}`: a readout box
- **helper:** `defaultInputs(id)` returns the default settings for an indicator

## v1.2 additions (server, append-only)

### `GET /api/init` — chart bootstrap in one round trip
`GET /api/init?symbol=NQ&tf=300&limit=500` returns everything a chart needs to open, in ONE response (gzip when `Accept-Encoding: gzip`).
Each nested object has exactly the body of the matching single endpoint, plus the echo fields marked *(echo)*.

```jsonc
{
  "serverTime": 1792654000000,
  "symbols":   [ /* exactly GET /api/symbols */ ],
  "symbol": "NQZ6", "tick": 0.25, "tf": 300,
  "bars":      { "symbol": "NQZ6", "tick": 0.25, "tf": 300,
                 "bars": [ { "t":..,"o":..,"h":..,"l":..,"c":..,"v":..,"bv":..,"sv":..,"n":..,"fp":[[pt,sellVol,buyVol],...] } ] },
                 // = GET /api/bars?symbol&tf&limit&to&fp=1 (the last `limit` bars ending at `to`)
  "profile":   { "symbol": "NQZ6", "tick": 0.25, "from": ms, "to": ms /*(echo)*/,
                 "rows": [[pt,sellVol,buyVol],...], "poc": pt, "vah": pt, "val": pt, "total": v },
                 // = GET /api/profile, default range = current session (18:00 ET open .. to)
  "bigtrades": { "symbol": "NQZ6", "from": ms, "to": ms, "min": 1 /*(echo)*/,
                 "trades": [[ts,price,size,side,fills,aggId],...] },
                 // = GET /api/bigtrades, default range = current session, default min = 1
  "heatmap":   { "symbol": "NQZ6", "tick": 0.25, "res": 1000, "from": ms, "to": ms /*(echo)*/,
                 "cols": [ { "t": ms, "b": [[pt,size],...], "a": [[pt,size],...] } ] }
                 // = GET /api/heatmap, default = the last 300 columns at `res` ending at `to`
}
```

Query parameters (all optional except `symbol`):

| Param | Default | Meaning |
|---|---|---|
| `tf`, `limit`, `to` | 300, 500 (max 5000), now | bars (`fp=1` always) |
| `profileFrom`, `va` | session open of `to`, 0.7 | profile range start / value area |
| `bigFrom`, `min` | session open of `to`, 1 | big trades (scan capped at 3 days) |
| `heatRes`, `heatFrom`, `heatLo`, `heatHi` | 1000, `to − 300·heatRes`, — , — | heatmap slice (max 5000 columns) |

`/api/init` is always `Cache-Control: no-cache` without an ETag (it carries live fields).

### History caching (all history endpoints: bars, trades, bigtrades, profile, heatmap)
- Every response has a strong `ETag` (content hash). Send it back as `If-None-Match` to get `304 Not Modified` when nothing changed.
- When the request has an explicit `to` older than 5 minutes (a closed range), the response is `Cache-Control: private, max-age=300`,
  so the browser may reuse it for 5 minutes without asking. Otherwise it is `no-cache` (revalidate with the ETag).
  The max-age is bounded, not `immutable`: backfill can still fill old gaps (e.g. heatmap history from the archives).

### `/api/status` additions
`backfill.zst` (and `symbols[].backfill.zst`): heatmap-history replay from the probe-zstd day packs —
`{archives, done, segments, columns, trades, bytes, oldestDay, current:{file,contract,date,segments,todo,bytes,pos}, error}`.

## v1.3 — Dhan F&O watchlist (production rollout, 25 October 2026)

Canonical ids are `EQ:<exchange trading symbol>` and `FUT:<exchange trading symbol>`.
Punctuation is preserved, for example `EQ:M&M` and `FUT:BAJAJ-AUTO`. Encode query values
using URLSearchParams (`EQ%3AM%26M`). These ids bypass CME contract parsing. FUT ids resolve
to the nearest unexpired stock future; Nifty's contract ids and CME ids remain unchanged.

`/api/symbols` adds stock records with `id, symbol, root, provider, kind, underlying, name,
securityId, segment, tradingSymbol, tick, lotSize, quantityUnit, expiry, tz, session,
bookType, orderFlow`. Provider is Dhan, bookType MBP, orderFlow estimated. Quantities are
shares for EQ and lots for FUT. All existing history/book endpoints and WS symbol
subscriptions accept these ids. Dhan bar `flowCoverage` is unavailable/partial/estimated;
broker OHLCV/OI never creates prints or footprints. Nifty's browser-only /10 projection is
unchanged; stock quantities are raw canonical units.

`GET /api/watchlist` returns an array of rows kept in the ingest worker, without history
SQL per call. Responses support gzip. Row fields: `id, underlying, name, kind, ltp,
chgPct, dayVolume, dayDelta, cvdCaptured, oi, depthLevels, lastQuoteAgeMs, flowCoverage,
recordingStartedAt`. `chgPct = (ltp / previous close - 1) * 100`; dayDelta and cvdCaptured
cover received estimated prints only. Missing quotes/previous close are null; unavailable
flow is explicitly labelled. OI is populated for FUT. No historical trades are fabricated.

WS additions:

- `{"op":"subscribe","channels":["watch"]}` needs no symbol. Initial frame is
  `{"ch":"watch","full":true,"rows":[...],"pins":[...]}`. Later frames, at most once/second,
  carry changed `rows`, `removed` ids and `pins`.
- `{"op":"focus","symbol":"EQ:SBIN"}` chooses the active chart; null clears focus.
  Most recently active connected client controls focused 200-depth. Open chart
  subscriptions across clients form the union considered for 20-depth.
- `{"op":"pin","symbols":["EQ:SBIN",...]}` replaces the single-user pin list,
  persisted in `kv` by the ingest writer.

Book frames and `/api/book` add `depthLevels` (5 quote / 20 / 200). Heat is recorded only
from fresh 20/200 MBP books. No stock chart requests individual order queues.
`/api/status.dhan` reports safe socket kinds/state/counts, budget, universe/unmatched,
history queue, quote freshness, token-file mtime, auth error code and NSE market state.
It never exposes account credentials or authenticated URLs. Auth expiry pauses live NSE
reconnect/history attempts with 60-second backoff; replacing the private credentials file
allows recovery. Renewal and trading/order endpoints are outside this contract.

The production rollout enables continuous quote-derived flow and volume profiles for all
213 stocks, with 427 quote subscriptions including Nifty. Stock deep-book/heat connections
are disabled (max sockets 2, stock depth20 max 0); Nifty retains 200-depth. The user explicitly
authorized deployment before market-session checks. Live capture and full-universe capacity
remain unverified off-session, as recorded in server/README.md.

The stock row's optional `chgReference` distinguishes `quote_previous_close` from
`broker_previous_session_close`. The latter uses the prior traded session's latest available
broker candle and is displayed with `≈`; it does not assert an official exchange close.
Directory NSETEST instruments are excluded with user approval; the current full universe
contains 213 real underlyings (426 cash/future ids). The maintained holiday calendar covers
regular NSE sessions, with special-session times requiring manual maintenance.

## v1.4 — Market profile and read-only options snapshots

`GET /api/options?symbol=<known id>` returns `{status,...}`. The status is one of
`ready`, `disabled`, `unsupported`, `unavailable`, `auth-expired`, `rate-limited`
or `busy`. Successful responses contain `provider: "Dhan"`, `underlying`,
`expiry`, `fetchedAt` (retrieval time in epoch milliseconds), `spot`, `rows`,
`oiUnit`, `basis` and `model`. Each row is `{strike, ce?, pe?}`; each leg contains
`oi`, `gamma` and `delta`. Missing Greeks are `null`. Credentials, authenticated
URLs and transport error bodies are excluded. Cash and FUT ids share the cash
underlying's nearest-expiry cache. CME symbols are unsupported. Snapshots are
cached for 60 seconds; requests use a bounded serial REST queue with 3.2-second
spacing and do not add WebSockets or database writes.

GEX assumes OI underlying quantity, gamma × OI × spot² × 0.01 and call+/put−
signs. It is an OI-based proxy; dealer inventory and gamma flip are unknown.
DEX is delta × OI × spot. Walls and max pain refer only to returned strikes of
the selected nearest expiry. Futures basis is not adjusted. `fetchedAt` does
not establish an exchange quote timestamp. Historical GEX is not synthesized.

Indicator definitions may declare `needs: ["bars", "sessionBars"]` to receive
independent observed 1-minute session history. Results may include `profiles`
and `profileOptions` for the TPO renderer, or `optionsProfile` for strike-based
exposure bars. `status` is a plain-text source/coverage readout in the legend;
empty or unsupported sources are explained on the chart. Existing plot/fill/
shape/table results and saved indicator settings remain compatible. TPO counts
one opportunity per price row per observed bracket, rather than volume, and
never interpolates missing brackets. These studies require intraday charts.


### v1.4 TPO correction

The two TPO study ids default to separate daily exchange sessions, a 30-tick
price grid and two-row value-area expansion. rowTicks=0 from early layouts
resolves to 30; explicit positive overrides are preserved. Initial balance in
the TPO profile refers to quantized row centres. The standalone OHLC initial-
balance indicator is unchanged. Profile-only rendering preserves the saved
underlying chart settings. Visible TPO studies fit recent sessions once;
hidden studies and existing non-TPO layouts do not migrate their viewport.
Numerical reference validation is scoped to the recorded NQ sessions documented
in the server README. No API/WS or stored-market-data contract changed.

## v1.5 — Chart-scoped settings and Nifty MP

Frontend layout schema `chartSettingsVersion:1` keeps preferences on each chart
slot across symbol changes. `symbolPresets` caches are obsolete; the current
saved chart state is retained. Workspaces and their nested settings are
independent. Browser-local saves flush on page hide/hidden visibility, and the
active symbol URL follows chart selection without choosing another same-symbol
workspace on reload. No market-data API or WebSocket schema changed.

Indicator `marketprofile` is the optional Nifty Market Profile surface. Its
independent period defaults to 15 minutes and its row grid to 50 Nifty ticks
(₹5). It consumes observed minute price history, with actual-only closing
snapshots, and separately consumes recorded `/api/profile` rows for optional
session VP. It cannot synthesize executions, delta or VAP from OHLCV. Current
Dhan/reference feed differences and incomplete captured VP remain explicit.
Existing CME TPO definitions and Nifty footprint `/10` projection are unchanged.

## v1.6 — Order-by-order (MBO) events

Additive and opt-in. Existing endpoints, frames, defaults and `data/gravity.db` are unchanged. The engine runs
in its own thread with its own database, `data/mbo.db`.

Conventions: times are epoch ms; prices are integer `pt` ticks. For `iceberg` and `life`, `side` is the resting
side (`1` bid, `-1` ask). For `sweep` and `order` it is the aggressor (`1` buyer, `-1` seller). Order IDs are
strings. Every estimated event carries `estimate: true`; exact ones omit the field.

### Capabilities

`GET /api/mbo/capabilities?symbol=NQ` → `{symbol, mode, tools}`; `GET /api/symbols?caps=1` adds the same `tools`
object to each row as `mbo`.

```jsonc
"tools": { "icebergs": {"mode":"exact","reason":"one plain line"}, "sweeps": {...}, "flow": {...}, "orders": {...} }
```

| Symbols | icebergs | sweeps | flow (pulling/stacking) | orders (joined fills) |
|---|---|---|---|---|
| CME NQ, GC | exact | exact | exact | exact |
| NSE futures and stocks | estimate | estimate | estimate | unavailable |
| Index, or engine switched off | unavailable | unavailable | unavailable | unavailable |

`mode` at the top level is the symbol as a whole. The other endpoints answer an unavailable symbol with status
200, `mode: "unavailable"`, a `reason` and empty lists.

### Events

`GET /api/mbo/events?symbol=&from=&to=&kinds=iceberg,sweep&minConf=&minSize=&limit=2000`
→ `{symbol, tick, mode, from, to, events, truncated}`

Default range is the current session. The newest `limit` events (max 20000) touching the range are returned,
oldest first. Default kinds are all except `life`. `minConf` applies to icebergs only.
**An event can arrive again with the same `id` and newer values: replace it, do not append it.**

| `k` | Fields besides `k, id, t, t2` |
|---|---|
| `iceberg` | `side, pt, status, refills, shown, size, hidden, conf, active, oid`. `status`: `confirmed` (one order ID traded more than it openly showed), `likely` (same-size orders replacing each other), `possible` (NSE estimate). `size` = traded, `shown` = largest displayed size, `hidden` = least size that was never shown, `conf` 0..1, `active: false` once a confirmed order has gone, `oid` is null unless confirmed |
| `sweep` | `side, pt, pt2, prices, size, fills, agg`. From `pt` to `pt2`; `prices` = different prices hit; `agg` null for estimates |
| `order` | `side, pt, pt2, vwapPt, size, fills, iceberg, ordinary, hidden, agg`. Fills of one aggressor joined; `iceberg + ordinary = size`; `hidden` = the part the book was not showing. Saved from `orderMinSize` up, or at any size when it hit an iceberg |
| `life` | `side, pt, size, what, oid, left, age`. `what`: `added`, `resized` (larger), `traded`, `pulled`. Orders of `lifeMinSize` or more only. `age` in ms, null when the order was there before we were |
| `reset` | `reason`: `start`, `gap`, `reconnect`, `snapshot` (a snapshot disagreed with our book), `crossed-snapshot`. Order ages and windows start again here |

### Pulling and stacking

- Now: `GET /api/mbo/flow?symbol=` → `{symbol, tick, mode, t, windows:[1000,5000,30000], b, a}`; rows are
  `[pt, added1, pulled1, added5, pulled5, added30, pulled30]`, best price first, within `flowTicks` of the touch.
- Past: `GET /api/mbo/flow/history?symbol=&from=&to=&res=10000&lo=&hi=` → `{..., res, cols:[{t, b:[[pt,added,pulled],...], a}]}`,
  at most the newest 2000 columns. `res` is a multiple of 10000 ms.

Traded size is removed first. A size drop waits `matchMs` (NSE: `estMatchMs`) for its trade, so pulled size is
reported, and time-stamped, that much late. Refills of a confirmed iceberg are not counted as added.

### Other endpoints

`GET /api/mbo/settings?symbol=` → the thresholds in use. `GET /api/mbo/status` → engine health: sequence gaps,
duplicates, resets, orders held, read lag, storage queue and memory.
All `/api/mbo/*` answers are `no-store`. 503 means the engine is starting, restarting or busy: retry.

### WebSocket channel `mbo`

`{"op":"subscribe","symbol":"NQ","channels":["trades","book","mbo"]}`. It is never part of the default channels.

- First: `{"ch":"mbo","symbol":"NQZ6","full":true,"mode":"exact","tools":{...},"ready":true,"lastReset":{"t":..,"reason":".."},"flow":{"t","windows","b","a"}}`.
  An unavailable symbol gets `mode` and `tools` only, and nothing after. It is sent again if the engine restarts:
  reload the visible range over HTTP then.
- Events: `{"ch":"mbo","symbol":"NQZ6","events":[...]}`, at most 10 frames per second.
- Flow: `{"ch":"mbo","symbol":"NQZ6","flow":{"t","windows","b","a"}}`, about once per second; each is a full replacement.

A slow client skips frames; missed events can be read over HTTP.

## v1.7 — Order-by-order tools (M4 to M7, M10, M11, server side of M13)

Additive to v1.6 and opt-in. Existing endpoints, frames and defaults are unchanged: the event kinds `large`,
`strong` and `stoprun` are listed and sent only when a client names them. Same conventions as v1.6. Limits below
are names in `server/src/mbo/settings.js`; all can be changed with `GC_MBO_SETTINGS`, globally or per root.

### Capabilities

`tools` has these further keys, each `{mode, reason}`. An index, or a server with the engine off, has all of them unavailable.

| Key | CME NQ, GC | NSE futures and stocks |
|---|---|---|
| `large` | exact | estimate (large levels) |
| `queue` | exact | unavailable |
| `strong` | exact | unavailable |
| `depth` (size filter) | exact | unavailable |
| `liquidity` | exact | estimate, without size filter |
| `alerts` (inputs) | exact | estimate |
| `stopruns` | unavailable while off (the default), estimate when `stopOn` is 1. Never exact | unavailable |

On the endpoints below `mode` and `reason` are those of the tool. An unavailable tool answers with status 200 and
`{symbol, tick, mode, reason}` only. Bad arguments give 400. `ready: false` means the book is not known right now.
"Exact" is about displayed size; hidden size is never included.

### Subscribing

```jsonc
{"op":"subscribe","symbol":"NQ","channels":["mbo"],"mbo":{
  "kinds": ["large","strong","stoprun"],          // further kinds in the usual `events` frames
  "queue": {"levels":10,"orders":50,"pt":null,"place":{"side":1,"pt":84000,"t":1767080000000}},
  "depth": {"min":10,"max":null,"ticks":40},
  "liquidity": {"min":0,"max":null},              // or true
  "alerts": true }}
```

Every part is optional, and a later subscribe for the symbol replaces it. Live views come as
`{"ch":"mbo","symbol","view":"queue","args":{...},"data":{...}}`, each a full replacement. `args` is what the server
made of the request, with limits applied. `data` is the body of the matching endpoint. `queue` and `depth` come at most every
`viewPushMs` (250 ms), `liquidity` and `alerts` once per second, and only when something other than `t` changed.
A request that is wrong, or that the symbol cannot do (`queue`, `depth` or a size filter on NSE), gets an `error` frame and the
subscription is **not** made, so read the capabilities first. The server holds at most 64 different views.

### Large orders (M10)

Event `large`: `{k, id, t, t2, side, pt, size, left, traded, pulled, state, active, from, moves, path, since, oid}`.
One event per order, sent again under the same `id` as it changes: replace it.

- `side` is the resting side. `size` = largest displayed size, `left` = displayed now, `traded` and `pulled` = totals since `t`
  (`traded` includes what an order traded before it was large).
- `state`: `resting`, `traded`, `pulled` (its last part was cancelled; see `traded` for the rest) or `unknown`
  (a gap, or out of sight). `active` is true only while resting. A refilled iceberg can go from `traded` back to `resting`.
- `from` = first price, `moves` = number of price changes, `path` = the last 20 places `[[t, pt], ...]`.
- `since` = when the order was first seen, null when it was there before we were. `t` = when it became large.
- An order counts from `largeMinSize` (50) displayed. Changes are gathered for `largeEmitMs` (250).
- **NSE**: `estimate: true`, `oid`, `path` and `since` null. A level counts when it is `estLargeTimes` (5) times the middle size of the
  levels shown on its side, and ends below half of that. It may be many orders. Traded or pulled is decided by the larger part.

`GET /api/mbo/large?symbol=` → `{..., t, ready, orders:[event]}`, those resting now.
After a server restart an old event can still say `active: true`. Trust it only if it is in this list.

### Queue (M5)

`GET /api/mbo/queue?symbol=&levels=10&orders=50&pt=&place=side,pt[,t]` →
`{..., t, ready, b:[level], a:[level], place}`; level = `{pt, size, orders, complete, rows:[[oid, size, age, seenFor], ...]}`.

- Rows are in feed order, front first, at most `orders` (200 at most); `size` and `orders` of the level cover all. `pt` selects one price.
- `age` in ms is null when the order was there before we were; `seenFor` is then the least it can be. `complete: false`: the
  feed listed only part of this queue.
- `place`: an order placed at the back of the queue at time `t` (server receive time; default and latest: now) →
  `{side, pt, t, ok, ahead, ordersAhead, aheadAtStart, traded, pulled, movedBack, waiting, tradedBehind, reached, complete}`.
  `aheadAtStart = ahead + traded + pulled + movedBack + waiting`. `movedBack`: orders made larger, which lose their place (an
  assumption about the exchange's rule). `waiting`: gone from the book, trade or cancel not yet decided (`matchMs`). `reached`: an order
  that joined after `t` has traded, so this one would have been reached. Its own size is not modelled.
- `{ok: false, reason}` when `t` is before the last reset or load of the book, or older than the last `queueLogMax` (50000) departures.

A live request with `place` and no `t` means "now" on every frame. Send `t` to follow one order.

### Size-filtered depth (M6)

`GET /api/mbo/depth?symbol=&min=&max=&ticks=40` → `{..., t, ready, b:[[pt, size, orders], ...], a}`, best first. An order counts when its
displayed size **now** is within `min..max`. `ticks` is counted from the best price of the whole book.

`GET /api/mbo/depth/history?symbol=&min=&max=&from=&to=&res=1000&lo=&hi=` →
`{..., from, to, res, min, max, recording, since, cols:[{t, b:[[pt, size], ...], a}]}`. `from` defaults to one hour before `to`.

- **Not recorded all day.** Recording starts with the first live view or history request for a filter, so the first answer is empty, and is
  dropped `depthKeepMs` (5 min) after the last use, or when the server restarts. `since` = start of the first column ever kept.
- One column per second with the book at its end; at most `depthHistoryCols` (3600) columns, `depthTicks` (100) each side.
  A wider `res` keeps the largest size per price. A missing column means the feed was silent: the previous one still holds.
  `{t, gap: true}` marks a break: draw nothing until the next column.
- At most `depthMaxFilters` (4) filters per symbol, shared by all clients; the one unused longest makes room. If all are being watched:
  `recording: false` with a `reason`. The same limits apply separately to liquidity.

### Liquidity (M7)

`GET /api/mbo/liquidity?symbol=&min=&max=` → `{..., t, ready, ticks, bid, ask, imb}`. Each level or order counts with weight
`1 - distance / ticks` from the mid price (`liqTicks` 20; NSE `estLiqTicks` 100). `imb = (bid - ask) / (bid + ask)`, -1 to 1. All null while
one side is empty. On NSE only the few levels shown count.

`GET /api/mbo/liquidity/history?symbol=&min=&max=&from=&to=` → `{..., recording, since, points:[[t, bid, ask, imb], ...]}`, one per second, at most
`liqPoints` (7200), kept like depth history. A point of nulls is a break.

### Strong levels (M11)

Event `strong`: `{k, id, t, t2, side, pt, size, left, orders, oldest, usual, active, end}`, sent when a mark is made and when it ends.
`GET /api/mbo/strong?symbol=` → `{..., t, ready, levels:[event]}`, the marks now.

A price is marked when, for `strongHoldMs` (30 s) without a break, it had at least `strongMinOrders` (20) orders, the oldest seen for at
least `strongMinAgeMs` (60 s), and at least `strongTimes` (3) times the usual size. Usual = middle size of the levels on that side within
`strongTicks` (40). Checked every second; at most `strongMarks` (3) a side. A mark keeps its place until it fails a test.

`t` = when all tests were first passed (the mark came `strongHoldMs` later), `size` = largest while followed, `left` = at `t2`, `oldest` in ms.
`end`: `weaker`, `gone` or `unknown` (a gap), null while active. The limits are starting values, not tuned.

### Alert inputs (M13)

There is no alert system on the server. Icebergs (M2) and sweeps (M3) are the v1.6 live events; large orders (M10) are the live kind
`large`. Alert once per `id` and state, because events are repeated with newer values.

For pulling and stacking (M8) and absorption (M9): `GET /api/mbo/alerts?symbol=` → `{..., t, ready, windows:[1000,5000,30000], since, range, b, a}`.
Rows are `[pt, resting, traded1, traded5, traded30, added1, pulled1, added5, pulled5, added30, pulled30]` within `flowTicks` of the touch, all from
one moment. `b` is trades that hit bids. `range` = lowest and highest price traded in 30 s. Trades are counted from `since`,
the first request, so a window is whole only once `t - since` is longer than it. Counting stops 5 min after the last use.

### Stop runs (M4): an unproven estimate, off by default

Event `stoprun`: `{k, id, t, t2, side, pt, pt2, size, orders, old, share, conf, estimate: true}`. `side` is the aggressor. `conf` never exceeds
0.5 and is a rough score, not a measured probability.

Rule: a burst of `stopMinOrders` (5) aggressors on one side, pauses up to `stopGapMs`, that were never seen resting and whose ID is lower than IDs
given to new orders `stopAgeMs` (5 s) earlier; they must be at least half of that side's aggressors in the burst. `stopCountUnseen: 1` also
accepts orders whose ID is not old; most market orders fit that, so it is weak evidence.

**What it cannot know.** The feed never says that an order was a stop. Limit orders repriced from outside the recorded book and other
order types that keep an old ID look the same. Stops that get a new ID when triggered are missed, as are stops
entered less than 5 s before. All of it rests on IDs rising with time: this is measured, and below `stopMinOrdered` (0.9) the tool says nothing.

Before setting `{"stopOn":1}`, run `node server/bench/mbo-stops.js recording.jsonl[.gz] --root NQ --tick 0.25`. It compares the runs found with
shuffled labels and with recent highs and lows, and `--known` checks IDs of stops you placed yourself.
