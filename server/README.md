# Gravity Chart — server

**Production: 213-stock order flow and volume-profile rollout deployed 25 October 2026.**
Stock deep-book/heat connections are off; Nifty retains 200-depth. See the latest rollout section below.

Node 26 engine for the Gravity Chart. It reads the Rithmic MBO (L3) DataProbe recordings on `trading`, rebuilds
the order book, stores trades and a 1 s resting-liquidity heatmap in SQLite, and serves the API in
[`../CONTRACT.md`](../CONTRACT.md). The API, the WebSocket and the static web app share one port,
**127.0.0.1:8791** (localhost only).

## Run

```bash
npm ci --omit=dev               # only dependency: ws 8.22.0
node src/server.js              # GC_* environment variables override the defaults in src/config.js
npm test                        # node --test test/*.test.js
```

Settings (environment variable, then default):

| Variable | Default | Meaning |
|---|---|---|
| `GC_HOST` / `GC_PORT` | `127.0.0.1` / `8791` | bind address |
| `GC_WEB_DIR` | `../web` | static app served at `/` |
| `GC_DATA_DIR` | `server/data` | SQLite location |
| `GC_PROBE_DIR` | `/home/hermes/MotiveWave Extensions/logs/DataProbe` | probe root (read-only) |
| `GC_TRADES_DB` | `/home/hermes/orderflow/data/trades.db` | trade backfill source (read-only) |
| `GC_EXTRACTED_TRADES` | `/home/hermes/projects/bigtrades-tap/work/trades` | older trade history (read-only) |
| `GC_RETENTION_DAYS` | `14` | retention for trades, bars and heatmap |
| `GC_HEAT_BACKFILL_HOURS` | `6` | how far back to rebuild the heatmap from closed `.gz` segments |
| `GC_BACKFILL_CPU` | `0.35` | CPU budget for the backfill process, as a fraction of one core |
| `GC_BACKFILL=0` | on | turns the backfill off |
| `GC_HEAT_RANGE` | `400` | stored heatmap half-range around mid, in ticks |
| `GC_ARCHIVE_DIR` | `/home/hermes/probe-archive/events` | probe-zstd day packs, replayed for older heatmap history (read-only) |
| `GC_ZST_HEAT_DAYS` | `14` | how many UTC days of day packs to replay (also bounded by the retention) |
| `GC_ZSTD` | `/usr/bin/zstd` | zstd binary used to stream-decompress the day packs |
| `GC_HISTORY_MAX_AGE` | `300` | `max-age` (s) for closed history ranges |

## Deploy

```bash
server/deploy.sh          # rsync server/ (excludes data/ and node_modules/) and web/; npm ci when package-lock changed; restart
server/deploy.sh --web    # web/ only, no restart
```

The script copies to `trading:/home/hermes/projects/gravity-chart/{server,web}` and runs `chown -R hermes`. It also installs
`gravity-chart.service` into `/etc/systemd/system` (enabled) whenever that file changes.

The unit runs as `User=hermes` with `Nice=10` and `Restart=always`, plus `MemoryMax=2G` and `ProtectSystem=full`. The app binds
only to 127.0.0.1. The backfill child runs under `nice -n 19 ionice -c3` and also limits itself to its CPU budget.

Logs: `journalctl -u gravity-chart -f`. Tunnel from the Mac: `ssh -N -o ExitOnForwardFailure=yes -L 8791:127.0.0.1:8791 trading`.

## Architecture

### Nifty futures (Dhan, added 2026-10-23)

Enable with `GC_DHAN_ENABLED=1`. The production unit has a drop-in at
`/etc/systemd/system/gravity-chart.service.d/dhan.conf`. Credentials are read from
`/home/hermes/.config/dhan-mcp/credentials` (owner hermes, mode 0600), with keys
`DHAN_CLIENT_ID` and `DHAN_ACCESS_TOKEN`. `GC_DHAN_CREDENTIALS` can override that path.
Tokens and authenticated WebSocket URLs must never appear in logs or browser responses.
Credentials are re-read on reconnect and historical requests. Token renewal is managed
outside this chart; replacing the private credentials file allows reconnects to recover.

`src/dhan.js` runs in the existing ingest worker and shares its sole SQLite writer.
It consumes the full quote socket and the separate 200-level depth socket for NSE_FNO.
`src/dhan-protocol.js` validates stacked binary messages. Both sides must arrive before
a book becomes available. Disconnections clear book availability; stale depth is not
extended into fabricated heat history. It uses the official Dhan instrument directory
on startup and every 30 minutes, selecting the nearest unexpired NIFTY FUTIDX contract.
Resolved non-secret metadata is stored in `server/data/dhan-nifty.json`.

The initial contract is NIFTYV6 / Dhan 48704, expiring 2026-10-27: tick ₹0.10 and
lot size 65 units, from the actual master. Quantities in the chart, book, tape and heatmap
are **lots**, and `pointValue` is rupees per point per lot. Open interest is labelled in units.
The NSE session is 09:15–15:30 Asia/Kolkata; intraday minutes/hours and daily candles
are anchored at 09:15. The weekday clock does not include an NSE holiday calendar.
Live LTT packets were observed to encode IST wall time as epoch, 19,800 seconds ahead
of UTC; `timestampOffsetMs` corrects live packets only. REST candle timestamps are UTC.

This feed is aggregated **market by price**, not Rithmic MBO. Individual order queues
are unavailable. Quote-volume increments are converted to lots and allocated to the
last received price, with quote/tick-rule side classification. Thus footprints, price
profiles, delta, CVD and big-print bubbles are **estimates**, and feed updates can combine
several exchange fills. `oid` in a Dhan print is a qualified local event ID for client
de-duplication, never an exchange order ID. Connections/session changes establish a
fresh cumulative-volume baseline rather than inventing missing trades during gaps.

The last seven calendar days of completed one-minute broker candles seed `broker_min`;
recent candles are refreshed every five minutes. They contain OHLCV/OI only and never
generate trades or footprint rows. Read-side bar queries merge broker OHLCV with only
the recorded flow. `flowCoverage` is `unavailable`, `partial` or `estimated`. Historical
delta is shown as unavailable rather than a measured zero. Heatmap history starts with
live recording; it cannot be reconstructed from old OHLCV. NQ and GC retain the probe feed.

The UI migrates saved layouts once to add a Nifty workspace beside Nasdaq and Gold.
`/?symbol=NIFTY` selects it directly. Symbols, status, REST history and WebSockets use
the same API as NQ and GC. The Nifty legend displays the provider, depth, quantity unit
and estimated-flow label. No order-entry integration was added.

#### GoCharting reference comparison (2026-10-23)

The reference chart used five-minute bars, manual 25-tick (₹2.50) rows and a volume
divisor of 10. The browser now projects **Nifty only** from canonical lots to raw units / 10
at its data boundary, consistently for REST, inline prefetch, WebSockets, profile and book.
Database/API quantities stay in lots. A projection marker prevents double conversion.
The browser labels these as scaled quantities, never tradable lots. A one-time saved-layout
migration installs the five-minute fixed-row footprint and its statistics table. Later user
interval/row settings are preserved. `rowTicks=0` retains automatic grouping for other charts.

`GC_DHAN_CLASSIFICATION=tick` selects the tick rule for Nifty quote-volume increments;
`quote-tick` retains the previous quote-first method. The same price-direction rule is used
by `src/reclassify-dhan.js DATABASE` (preview), or with `--apply` **while the chart writer is stopped**.
Only Nifty contracts with `dhan:` sessions are eligible. Replaced estimates are retained in
`dhan_side_audit`; trade prices, quantities, event IDs and CME data are preserved. Derived
seconds/minutes/footprints are rebuilt transactionally; broker OHLCV and heat are untouched.

On 15 reference candles from 14:25 to 15:35 IST, replaying the recorded quote increments
with the tick rule reduced mean absolute delta disagreement from 1130.27 to 582.20 in the
reference's displayed units and improved direction agreement from 11/15 to 15/15. The
reference's abbreviated K values are rounded. Individual bars still differ substantially;
these results are a same-day replay comparison, not proof of exact GoCharting replication
or future-session accuracy. CVD is labelled **captured**: missing morning order flow is
not fabricated from OHLCV. The 200-level depth stream does not replace an execution tape.

```
main thread (src/server.js)   HTTP API, WebSocket hub, static files; no history SQL
  └─ history worker (src/history-worker.js) read-only SQLite queries and JSON encoding
  └─ worker thread (src/ingest-worker.js)   live ingest: follows probe folders, L3 book, trades, heat columns; sole SQLite writer
  └─ child process (src/backfill.js)        nice 19 / ionice idle / CPU budget: retention, trades.db, extracted trades, gz heatmap,
       └─ zstd -dc (src/zst-history.js)     day-pack replay for older heatmap history; its CPU counts against the same budget
```

### Ingest (`ingest-worker.js`, `processor.js`, `lines.js`, `segreader.js`)

- **Which folders it follows.** It follows every `events/<CONTRACT>-<inst>/` folder whose contract is active in
  `/etc/probe-contracts.json` and that is live. A folder counts as live when its status snapshot was written within 3 min,
  or when its newest `.jsonl` is still growing. It checks for new instance folders every 2 s. A folder that has been idle
  for 10 min is retired once a newer sibling exists.
- **Tailing.** The live `.jsonl` is held open by its file descriptor. The compressor gzips a closed segment and then unlinks
  it, and the worker keeps reading the unlinked file to its end with no race. A segment ends at its `segment_end` line.
  If there is no `segment_end` but a newer segment exists and no data has arrived for 15 s, the worker also moves on. If the
  worker is behind and the next segment exists only as `.jsonl.gz`, it streams the gzip instead. It never opens
  `.gz.tmp` files: the compressor creates the `.gz` only after verifying it.
- **Parsing.** Lines are classified by sniffing bytes in the envelope. `received_at_ms` is read from every line without
  parsing it; it drives the 1 s clock. `depth_diff` and `checkpoint` lines go through `fastdepth.js`, a byte scanner that
  reads only key, price, size and order count per level. It keeps each order queue as offsets into one copy of the line,
  decoded only when `/api/book?orders=1` asks. Any unexpected shape falls back to `JSON.parse` (counted as
  `counts.slowPath`; 0 so far). Trades and the segment markers use `JSON.parse`. A malformed line is counted and skipped.
  On real 134 MB segments the scanner builds an identical book and heat columns to `JSON.parse`, checked at 30 (NQ) and
  75 (GC) points plus the final state. It does so in about half the CPU.
- **Book.** Each side is an index-keyed row array (`bid:N` is row N). An upsert replaces the whole level and its queue,
  `deleted` removes a key, and size-0 rows are placeholders. The price-keyed view walks the rows best-first, keeps the
  first row per price and drops rows that break price order. Those rows are stale after dropped callbacks, and the next
  checkpoint resyncs the book: every checkpoint replaces the whole book, and one is written at each segment start (every
  ~20 s for NQ).
- **Cross-check.** Every 5 s the worker reads the probe snapshot `<folder>.json` and compares its `bids`/`asks` top 20
  with our top 20, taken as of `last_depth_received_at_ms` from a ring of recent books. Results are in
  `/api/status → symbols[].crossCheck`. The probe reads `last_depth_received_at_ms` and its `bids`/`asks` at slightly
  different moments, so a snapshot sometimes shows the next or the previous book. A check that fails at the as-of time but
  matches our book within ±500 ms of it is counted as `snapshotRace`, not as a mismatch. `mismatch` counts only books that
  never match; it is logged at most once a minute. The snapshot's `event_recorder.dropped_callbacks` is reported as
  `probeDroppedCallbacks`.
- **Checkpoint self-check** (`/api/status → symbols[].checkpointCheck`). Before each checkpoint resyncs the book, our top
  50 levels per side are compared with it. The checkpoint is the recorder's own "last persisted observed SDK book", so
  equality proves we rebuild the recording exactly. At the 2026-10-22 RTH open this held for 109/109 checkpoints (NQ 88,
  GC 21). In the same period, the comparison with the probe's SDK snapshot showed about 10 % mismatches on NQ: the probe
  had dropped 610k callbacks under load (`probeDroppedCallbacks`), and those book changes never reach the recording.
  Those mismatches are recording losses that no reader of the recording can repair; a checkpoint mismatch would mean a
  bug on our side.
- **Resuming after a restart.** Progress is stored in `kv` (`follow:<folder>` = session, segment, offset), every 2 s and on
  shutdown. After a restart the worker re-reads the saved segment from byte 0 to rebuild the book. Trades are deduped on
  `(session, seq)`, and lines before the saved offset are not re-broadcast. If the saved segment is more than 3 segments
  behind, or has been archived, the worker starts at the newest segment and leaves the gap to the backfill.
- **Heat columns.** One column per second, taken from the book at the end of second `[t, t+1000)`: the state just before
  the first event of the next second. A column covers ±400 ticks around mid. Gaps of up to 30 s repeat the last state;
  longer gaps stay empty.

### Storage (`db.js`, SQLite via `node:sqlite`, WAL; `data/gravity.db`)

| Table | Key | Content |
|---|---|---|
| `trades` | `(session, seq)` | `sym, ts (source_at_ms), price, size, side ±1, agg, oid`; index `(sym, ts)` |
| `sec` | `(sym, t)` | 1 s OHLCV + `bv/sv/n` + footprint blob (Float64 `[pt, sellVol, buyVol]…`) |
| `min` | `(sym, t)` | the same per minute, built from `sec` |
| `heat` | `(sym, m)` | one blob per symbol-minute: raw deflate of an Int32 array, delta-coded against the previous column (≈4.4 KB/min for NQ) |
| `kv`, `files` | | ingest progress, and which backfill files are done |

- **Aggregates.** Every trade insert recomputes only the seconds and minutes that received new rows, in the same
  transaction. Late or out-of-order trades are therefore handled exactly.
- **Retention.** Backfill requests bounded deletions through the ingest writer for data older than `GC_RETENTION_DAYS` (default 14) every hour.
- **Expected size.** About 220 bytes per trade including the index (~100 MB per busy NQ day), plus about 6 MB of heatmap per symbol-day.

History requests have a bounded queue (16 waiting requests, one executing) and a 30 s execution timeout.
Queued requests are cancelled when clients disconnect. Worker failures return 503 and restart the reader.
Historical bars have an encoded cache capped at 16 entries / 32 MB; database commits invalidate it,
so late backfill corrections are visible. Live heat columns are merged in the reader and replayed after restart.
`/api/status` reports history readiness/queue depth and storage commit/error/max-duration counters.

### Backfill (`backfill.js`, in this order, repeated every 5 min)

Backfill opens the chart database read-only. It sends batches of at most 250 trades or 30 heat columns
through parent IPC to the ingest writer, which flushes pending live writes before each batch.
Progress and completed-file markers are acknowledged after preceding commits. Retention deletes
at most 250 rows per table per request. Background commit wall time is charged against
`GC_BACKFILL_CPU`, in addition to the child's parsing CPU throttle.

1. Retention cleanup (hourly).
2. `trades.db` (read-only), imported incrementally by `rowid`.
3. Trade files extracted by bigtrades-tap (`work/trades/*/…trades`), newest first. The last 2 days come first, so
   `prevClose` and the current session are complete soon. The rest of the retention window follows after the heatmap.
4. Heatmap and trades rebuilt from closed `.jsonl.gz` segments of the live contracts, newest first, for the last
   `GC_HEAT_BACKFILL_HOURS`. Each segment starts with a checkpoint, so each one is rebuilt on its own. Backfilled columns
   never overwrite live ones.
5. **Day packs** (`zst-history.js`). Heatmap and trades are replayed from the probe-zstd packs: the newest UTC day first,
   GC before NQ on a day because it is cheaper, back to `GC_ZST_HEAT_DAYS` and the retention window.
   - **Pack format.** At 06:30 IST, `archive-probe-events.py` writes `<UTC date>-<session>.jsonl.zst` (`zstd -15 --long=30`)
     and a `.manifest.json` into `/home/hermes/probe-archive/events/<SYM-inst>/`. It then deletes the original segments.
     The pack is the raw JSONL of the day's segments, concatenated in order. The manifest gives each segment's file name and
     byte length, so segment boundaries in the stream are exact.
   - **Reading.** Packs are only read. Each is streamed through `zstd -dcq --long=30 --memory=1100MB`, which needs about
     1 GB RSS for the 1 GB window; one runs at a time. A pack without a manifest (still packing) is skipped.
   - **Writes.** Heat is encoded into minute blobs in the budgeted backfill process and sent as one blob per minute
     (`heatBlob` op). The ingest writer inserts a blob as-is, or merges it keeping existing columns. Trade batches whose
     `(session, seq)` keys are all stored already are not sent. This keeps the work the replay induces in the live
     service small.
   - **What gets parsed.** Segments already covered by live ingest or the `.gz` backfill (`files` table) are decompressed but
     not parsed. Each replayed segment is marked done (`kind='zst'`), so a restart only re-decompresses up to where it stopped.
   - **Speed.** The heat-only book stores just the first 600 rows per side. Rows are one per tick from the touch, and
     ±400 ticks never needed more than row 399 on real data. Heat columns are identical to the full `JSON.parse` replay.
     Cost is about 1.3 s of CPU per GB of JSON, plus about 0.3 s for zstd. NQ packs are 0.55–1.04 TB of JSON per UTC day,
     so a heavy NQ day takes about 75 min at the 35 % budget; GC days take a few minutes.

## Endpoints

All responses are JSON, gzipped when the request sends `Accept-Encoding: gzip` and the body is over 1 KB. `symbol`
accepts a root (`NQ`, resolved to the active contract) or a contract (`NQZ6`). Times are epoch ms, and `to` is inclusive.

| Endpoint | Notes |
|---|---|
| `GET /api/symbols` | Field list as in the contract. `prevClose` = last trade before the current 18:00 ET open. `dayVolume` = volume since that open. |
| `GET /api/bars?symbol&tf&from&to&limit&fp` | `tf` must be in the contract's list (otherwise 400). Bars with `tf < 60` come from `sec`, the rest from `min`. `tf=86400` is anchored at 18:00 ET. Without `from`: the last `limit` bars (default 500, max 5000) ending at `to`. With `from`: bars from `from`, at most `limit`. `fp=1` adds `[[pt,sellVol,buyVol]]`. |
| `GET /api/trades?symbol&from&to&limit` | `[[ts,price,size,side,aggId,oid]]` ascending. Default `limit` 5000, max 100000. Without `from`: the last `limit` trades up to `to`. |
| `GET /api/bigtrades?symbol&from&to&min` | Port of the MotiveWave AggregateFilter (`bigtrades.py`); output matches it on the reference fixtures. `from` defaults to the session open; the scan is capped at 3 days. |
| `GET /api/profile?symbol&from&to&va` | Exact for any ms range: whole minutes, then whole seconds, then raw trades at the edges. `from` defaults to the session open; `va` defaults to 0.7. |
| `GET /api/heatmap?symbol&from&to&res&lo&hi` | `res` is rounded to whole seconds (≥1000). `from` defaults to `to − 300·res`, with at most 5000 columns. For `res > 1000`, each output level is the max in its window. Only non-zero levels are returned; bids descending, asks ascending. |
| `GET /api/init?symbol&tf&limit&to…` | One gzip response for a chart open: `symbols` + `bars` (fp=1) + session `profile` + session `bigtrades` (min 1) + a `heatmap` slice. Each nested object has the matching endpoint's body plus echo fields; exact shape and parameters are in `CONTRACT.md` → v1.2 additions. Computed in the history worker in one job. |
| `GET /api/book?symbol&depth&orders` | Live book from the ingest worker. `depth` defaults to 50 (max 5000). `orders=1` adds the queue `[[oid,qty]]`. Returns 503 until the first checkpoint. |
| `GET /api/status` | `{serverTime, uptimeS, sessionOpen, symbols:[{symbol, instance, session, folder, segment, lastEventAgeMs, tradesToday, bookLevels, bookKnown, probeDroppedCallbacks, probeSnapshotAgeMs, readBehindBytes, crossCheck, counts, followers, backfill, errors}], process:{cpuPct, rssMB, eventLoopP99Ms, backfillCpuPct,…}, ws, backfill}` |
| `GET /ws` | WebSocket, see below |
| `GET /*` | Static files from `GC_WEB_DIR`, with `Cache-Control: no-cache`, ETag and 304. If `index.html` is missing, `/` returns a 503 placeholder page. |

**History caching.** bars, trades, bigtrades, profile and heatmap responses carry a strong `ETag`: the sha1 of the body,
computed in the history worker. `If-None-Match` answers `304`.
- **Closed range** (explicit `to` older than 5 min): `Cache-Control: private, max-age=300`. The age is bounded, not
  `immutable`, because backfill can still fill old gaps.
- **Anything else:** `no-cache`.
- **`/api/init`:** always `no-cache` without an ETag, because it carries live fields.

### WebSocket `/ws`

Client to server: `{"op":"subscribe","symbol":"NQ","channels":["trades","book","heat"],"depth":100}`, `{"op":"unsubscribe","symbol":"NQ"}`
(no symbol = all), and `{"op":"ping"}`.

Server to client:

| Frame | Behaviour |
|---|---|
| `hello` | sent on connect |
| `subscribed`, `unsubscribed`, `error`, `pong` | acknowledgements |
| `trades` | flushed every 50 ms when not empty |
| `book` | top `depth` levels (max 1000), hard cap of 10 per second per symbol; a snapshot is sent right after subscribing |
| `heat` | one column per second |
| `status` | every 5 s; the same object as `/api/status` |
| `ping` | `{"ch":"ping","t"}` every 15 s, plus a protocol ping; a client with no pong for 45 s is dropped |

Slow clients:
- `book` frames are dropped while the socket buffer is over 1 MB. Every book frame is a full snapshot, so nothing is lost.
- `heat` frames are dropped while it is over 4 MB. The client can refill the gap from `/api/heatmap`.
- A client is terminated when its buffer is over 32 MB.

Ingest runs in its own thread, so a slow client never blocks it.

## Performance (measured on trading, 2026-10-22 ~08:00 IST, Globex evening)

- **Live service (main + ingest worker):** 6.2 % of one core averaged over 60 s (`pidstat`) while NQ wrote 4.6 MB/s of JSON
  and GC about 1.2 MB/s. The ingest worker thread is 4.2 % of that, the main thread 0.5 %. RSS is 168 MB with a 10 MB heap.
  Expect roughly double this at RTH volume (about 8 MB/s for NQ), still well under one core.
- **Backfill child:** held at its 35 % budget at nice 19 and ionice idle, RSS 174 MB. It rebuilds about 15 NQ/GC segments
  per minute, so the 6 h heatmap backfill takes about 40 min.
- **Latency:**
  - WS trade frames arrive p50 146 ms / p95 179 ms after the exchange `source_at_ms`. The probe itself adds about 55 ms of that.
  - Book frames come at about 10 Hz.
  - A heat column arrives about 1.0 s after its `t`: it is emitted at the end of its second.
- **API on the box:**

  | Request | Time |
  |---|---|
  | `heatmap` (300 × 1 s columns, 1.9 MB raw / 108 KB gz) | 30–45 ms |
  | `bars tf=60 limit=5000 fp=1` (3.2 MB) | 190 ms |
  | `bigtrades` for the session (1.4 MB) | 150 ms |
  | `profile` for the session | 8 ms |

- **Correctness checks:**
  - The book cross-check agreed with the probe snapshot's top 20 on 44 of 44 checks, with 0 mismatches.
  - Over a 3 h window, `trades`, `sec`, `min` and the orderflow `trades.db` agree exactly: 32,693 fills and 35,953 contracts.
  - Zero duplicates after 4 restarts.

### Round 2 (2026-10-22, 18:00–19:30 IST: US pre-market and the RTH open)

- **Live service:** 8.9 % of one core averaged over 1.2 h since start, including the pre-market, the RTH open and the
  day-pack replay. Over 5 min right after the 09:30 ET open (box load average 7.4) it was 13.5 %: the ingest worker 9.4 %,
  V8 GC 3.1 % and the main thread 1.0 %. RSS is about 260 MB.
- **Fast depth scanner:** halves the ingest parse cost against the earlier `JSON.parse` path on the same 134 MB NQ segment
  (370 ms vs 708 ms).
- **Day-pack replay:** about 1.3 s of CPU per GB of JSON plus about 0.3 s for zstd, held at the 35 % budget, with
  zstd at ≈1 GB RSS. Encoding heat minute blobs in the backfill process removed the induced writer load: during a GC pack
  the service had briefly reached 54 % before that change.
- **`/api/init` (NQ, tf=300, limit=500):** 1.2 MB gzipped in 0.6–0.7 s on the box. Through the SSH tunnel it takes
  1.3–1.7 s, against 3.4 s for the five separate requests.
- **Book cross-check:** see the `crossCheck` counters in `/api/status`. Snapshot races are counted separately from real
  mismatches (see Ingest).

## Contract deviations

- **Order ids** (`aggId`, `oid`) are JSON strings (`null` when missing) so that large ids stay exact. The contract does not
  give a type.
- **Big-trade price** is the float32 VWAP from the MotiveWave filter, rounded to 6 decimals (for example `29690.791016`).
- **`/api/status`** is an object with a `symbols` array; the contract only lists the per-symbol fields. It carries extra
  diagnostics (`crossCheck`, `followers`, `process`, …).
- **Heatmap columns** are snapshots of the book at the end of each second, not the maximum size during that second. Sizes
  are stored as whole contracts.
- **Heatmap history** comes from three sources: live ingest, closed `.gz` segments (`GC_HEAT_BACKFILL_HOURS`) and the
  probe-zstd day packs (older UTC days, within the retention window). Days whose recordings were already deleted before
  packing have no heatmap.
- **`/api/bars` with `from`** returns the first `limit` bars from `from`. The contract only defines the case without `from`.
- **Range defaults the contract leaves open:**
  - `bigtrades` and `profile` default to the current session open.
  - `heatmap` defaults to the last 300 columns.
  - `bigtrades` is capped at 3 days, and `heatmap` at 5000 output columns.
- **Extra WS frames:** `subscribed`, `unsubscribed`, `error` and `pong`.
- **Overlapping instances** are deduped only on `(session, seq)`. Trades are broadcast from the active folder only. If two
  MotiveWave instances of one contract ever record at the same time, `trades` stores both copies. That has not happened in
  the data so far.
- **Replays:** trades marked `replay: true` are skipped. None have been seen.

## Known gaps

- While MotiveWave or the watchdog restarts a chart, the recorder writes nothing, so there are no trades, book or heat for
  that gap. trades.db has the same gaps.
- **Trade coverage** (2026-10-22): NQZ6 and GCZ6 trades from Sun Oct 11 21:02 ET (the first recording) up to live. The only
  gap over 10 min outside the 17:00–18:00 ET break and the weekend is Wed Oct 14 10:29–12:21 ET (112 min, both symbols):
  a recording gap. The day-pack replay re-inserts any trades it finds (deduped).
- The first day-pack replay of the 14-day window takes many hours at the backfill budget, newest day first. Progress is
  in `/api/status → backfill.zst`.
- `/api/init` at the default `min=1` carries the whole session's big trades (≈68k groups for an NQ session, ≈780 KB of
  its ≈1.2 MB gz). `min=5` makes that part ≈42 KB gz.

## Tests

```bash
npm test
```

| File | Covers |
|---|---|
| `test/book.test.js` | index-keyed diffs, best-price shifts, deletes, stale or duplicate rows, checkpoint resync, heat column, the line processor (sniffing, malformed lines, 1 s columns) |
| `test/zst-history.test.js` | day-pack replay: manifest segment boundaries, skipping covered segments, a crash tail without a final newline, done marks, heat and trades |
| `test/server-integration.test.js` | the real server: backfill relayed through the ingest writer, ETag/304, closed-range max-age, and the `/api/init` shape |
| `test/analytics.test.js` | 18:00 ET session anchor across DST, bar alignment and footprint, dedupe and late trades, exact profile edges, value area (tie goes below), big trades against `bigtrades.py` (3 cases of 400 random fills in `test/fixtures`), heat codec and max downsampling |

## Storage upgrade validation (2026-10-22)

All 27 tests pass, including real server → backfill → ingest → SQLite integration, query parity,
large-ID preservation, cancellation/backpressure, live heat merging and late-commit cache invalidation.

An isolated 1.4 GB snapshot on trading was served by the previous server and this version. Twelve
5000-bar footprint queries (six distinct, six repeated) returned identical SHA-256 hashes between versions.
WebSocket protocol pings ran every 10 ms during the requests:

| Metric | Previous | Updated |
|---|---:|---:|
| WS ping p95 | 15.76 ms | 2.58 ms |
| WS ping maximum | 274.95 ms | 4.87 ms |
| Distinct history HTTP median | 267.05 ms | 280.20 ms |
| Repeated history HTTP median | 67.24 ms | 54.83 ms |

This demonstrates improved delivery responsiveness, not faster exchange capture. The isolated servers
had live ingestion/backfill disabled. It is a short warm-cache experiment, not a peak-session capacity test.
Run `node bench/history-load.js http://127.0.0.1:PORT FIXED_TO_MS` against an isolated server to repeat it.

An offline 250,000-row NQ trade sample was also compared using SQLite and Parquet + DuckDB 1.5.4,
with one DuckDB thread and eight warm reads per query. Both returned identical results:

| Query | SQLite | Parquet + DuckDB |
|---|---:|---:|
| Recent 60 s (348 rows) | 0.331 ms | 2.395 ms |
| Whole sample volume by price | 98.102 ms | 5.898 ms |

The indexed SQLite sample occupied 44.25 MB; compressed Parquet occupied 2.63 MB. These store the
same trade values, but Parquet does not include SQLite's indexes or transactional/deduplication service.
Keep SQLite for recent exact lookups; consider Parquet + DuckDB for broad historical research.
DuckDB is installed only in the isolated benchmark venv, not in the chart service. No production data
was converted or removed. This sample does not test full MBO depth replay.

Run `python bench/parquet-sample.py SNAPSHOT_DB NEW_OUTPUT_DIR` with `duckdb==1.5.4` in a separate venv.
Raw benchmark JSON is saved in `bench/results-20261022/`.

## Handoff completion follow-up (2026-10-22)

The initial `depth_checkpoint` event is now recognized alongside periodic `checkpoint` events, so a fresh
recording initializes its book immediately. Archive segment completion markers now wait until the segment's
last heat second has been committed; they cannot skip a still-buffered minute after an interrupted replay.
Regression tests cover both paths (31 backend tests total).

`server/scripts/import-audit.py` is a read-only completion observer. Its systemd timer writes
`/var/lib/gravity-chart-audit/status.json` every two minutes. It reports `complete` only after the configured
archive pass reaches idle with all archives done, no import error and no pending background write, followed
by SQLite `quick_check` and recorded trade/heat coverage counts. Until then it reports progress or the error.
It sends no Telegram messages and does not restart any service. The timer runs at nice 19, idle I/O and a
15% single-core CPU ceiling. Completion of the configured retention window does not certify that the original
feed was complete or restore updates that Probe never recorded.

The deployment requeues the interrupted archive's `zst` segment markers (preserving trades, heat and all
archives), so any buffered columns from the earlier importer are replayed safely. All other finished archive
markers remain intact. Existing heat columns retain precedence during replay.

## F&O watchlist Phase A — isolated development, 25 October 2026

Work in progress in a separate `gravity-fno-validation-20261025T101315Z` checkout copied
from production. The original Mac checkout predates the deployed Nifty changes and was
preserved. No release has been deployed. Public universe parsing and the metadata registry
support exact `EQ:` / `FUT:` symbols, shares/lots, nearest unexpired futures, daily 08:45 IST
refresh, 30-minute retries and atomic non-secret fallback metadata. Missing or ambiguous
cash matches are skipped; expired cached futures are dropped.

The initial master parse, before the subsequently approved test exclusion, resolved **231 underlyings / 462 instruments**, with no
unmatched cash lines. It includes 18 additional FUTSTK rows expiring in 2036; the specified
unexpired-FUTSTK rule includes these rather than guessing which exchange rows to discard.
The isolated `/api/symbols` returned 462 stock records including `EQ:M&M` with correct
punctuation and metadata. This is directory/API verification, not live feed verification.
Parser/registry tests cover punctuation, rollover, expired fallback, invalid metadata and
unchanged NQZ6/GCZ6 lookup. Existing Nifty classifier/reclassification tests pass unchanged.

Official Dhan documentation rechecked: Full subscribe 21/unsubscribe 22; depth subscribe
23/unsubscribe 24; Full batches <=100; quote connection <=5000 instruments; 20-depth <=50;
200-depth one instrument; five account sockets total. Data REST limit is 5/s and 100,000/day;
planned history queue 3/s. Sources: https://dhanhq.co/docs/v2/#rate-limit,
https://dhanhq.co/docs/v2/annexure/, https://dhanhq.co/docs/v2/full-market-depth/.

Read-only account profile check returned HTTP 401, DH-901 Invalid_Authentication.
No credential values were exposed or changed and no renewal was attempted. Live account,
stock depth entitlement and market-session performance remain unverified. Socket tests
remain disabled pending the required account-sharing check. Sunday is outside the requested
live NSE validation window. Production continues on 8791 without a restart.

### Phase B offline verification

The development adapter now has per-instrument trackers/books, a segment+security-ID
quote map, 5-level Full depth, fixed 20-row depth parsing, a 50-symbol recency allocator,
focused-200 debounce and subscription batching. REST history uses a deduplicated priority
queue with request spacing. Nifty goes first; cash history uses EQUITY/NSE_EQ and stock
futures use FUTSTK/NSE_FNO. All inserts still use the ingest worker and its existing shared
200 ms transaction batch, preserving the CME flush interval; commit timing is reported.

52 backend tests pass locally, including the unchanged Nifty and reclassification tests.
This early test pass used synthetic documented packets; a captured stock fixture was added later. Stock depth
entitlement, reconnect behavior against Dhan, the 10-symbol live recording run and the full
market-hour performance gates have **not** been verified. Phase B is not accepted for release.

The user identified the LTP Sheets app on `ssh option` as a possible socket consumer.
Read-only inspection found `nifty-dashboard.service` at `/root/nifty-ltp-dashboard`, with
REST quote/option-chain calls and no WebSocket constructors or Dhan socket endpoints across
11 feed/server/engine source files. No changes were made to it. It does not consume a Dhan
WebSocket slot based on its deployed source. The initial failed profile authentication check on
`trading` blocked live validation until the supplied token update below; automatic token renewal remains out of scope.

### Phase C offline verification

53 backend tests pass locally. A real isolated server test exercises URL-encoded `M&M`,
all stock history endpoints, missing-book 503, broker-vs-recorded flow separation and the
symbol-free watch subscription. `/api/watchlist` uses worker-maintained day totals;
WS watch diffs are bounded to once/second. Focus is the latest active client and open
charts are unioned. Pins are persisted through the ingest writer. CONTRACT v1.3 documents
the development interface; no production acceptance is implied.

The user supplied a replacement token for this build. It was installed atomically in the
existing private file, preserving owner/mode. A read-only profile check then returned HTTP
200, active data plan through 13 November, token validity 26 October 2026 15:57 IST. No
automatic renewal or propagation to other hosts was added. Live market tests remain pending.

### Phase D offline verification

The watchlist dock supports virtual rows, symbol/name search, sortable columns, pins,
mover/activity filters and Cash/Fut selection. Normal clicks replace the active chart;
Shift-click opens/reuses a workspace. The chart legend has a Cash/Fut switch. Stock first
opens use 5-minute Bid x Ask footprints, price-based row ticks, captured stats, CVD, session
profile and bubbles. Per-symbol chart settings restore when switching back. Metadata drives
NSE session/coverage/stats handling; the Nifty comparison preset and /10 projection remain
specific to Nifty. A versioned migration adds only the watchlist panel; SW cache is v5.

171 frontend/data checks pass locally and on the isolated server, including migration
idempotence, stock sorting/filtering, raw stock quantities, M&M URL encoding, row ticks and
preserved Nifty projection. Browser checks on a separate local origin verified M&M search,
active-chart loading, stock labels, Cash/Fut switching and stock deep links without page
errors. Captured offline screenshot is in Documents/Codex/2026-10-25/gravity-fno-watchlist/outputs.
These checks do not certify live footprints, CVD or heat under NSE market load.

Read-only RELIANCE entitlement probes, one additional socket at a time, returned one Full
quote packet and two 200-depth packets (maximum 85 nonzero levels observed). The 20-depth
socket opened but produced no packets in the 7-second Sunday window. No 805/806/auth
rejection occurred. 20-depth delivery remains unverified. Production retained both open
Nifty sockets, tick classification and 200-depth configuration without a restart.

### Storage and performance gates (Phase E; pending market-session measurements)

Stock retention has its own `GC_RETENTION_DAYS_DHAN_STOCKS` (default 14), including broker-only
symbols. Deletions use the existing bounded single-writer requests. Captured day totals reload
from minute aggregates on restart; gaps are saved in kv and reported in Dhan diagnostics.
`storage.ingestCpuPct` and live trade batch/commit durations supplement existing process metrics.

Run on the box against the isolated service during an actual non-holiday NSE session:

```bash
GC_BENCH_SECONDS=600 node bench/fno-capacity.js http://127.0.0.1:8792
node bench/fno-storage.js ISOLATED_OR_SNAPSHOT_DB YYYY-MM-DD
```

The capacity script refuses off-session acceptance. `--offline` permits smoke measurements
but always reports `accepted:false`. It measures WS ping, watchlist/init latency, RSS,
ingest CPU and CME trade latency. CME p95 comparison uses the README's 179 ms reference
(+10% = 196.9 ms); measure both CME streams during an overlapping active session or replay
before acceptance. The storage script counts actual per-symbol prints; broker candles never
count as executions. The 220 bytes/print and 0.7 GB/day figures remain planning assumptions,
not measurements. Full-universe NSE CPU/RSS/latency, WAL behavior and 14-day growth have not
been accepted. Do not deploy this development build until those gates and 20-depth delivery
pass. Deployment must preserve dhan.conf and set only the approved GC_DHAN_* options there.

## F&O pre-deployment validation history — 25 October 2026

**Historical pre-deployment record:** candidate source lived at
`/Users/sandeep/Projects/trading-dashboards/gravity-fno-validation-20261025T101315Z`
and `/home/hermes/projects/gravity-fno-validation-20261025T101315Z` on trading. The original
Mac checkout remains untouched. Production source and service were not restarted or replaced.
The user approved excluding 18 directory test instruments (`011NSETEST` through `181NSETEST`).
The current full directory resolves **213 stocks / 426 EQ+FUT instruments**, no unmatched cash
lines; excluded test underlyings are reported separately. This supersedes the initial Phase A
231-stock count above. Limited runs prioritize RELIANCE, HDFCBANK and SBIN for measurement.

`DhanConnectionManager` owns all Dhan sockets and history scheduling inside the ingest worker.
Each `DhanInstrumentState` owns its quote baseline, tick classifier, captured totals, gaps and
separate 5/20/200 MBP books. The shared Full socket continuously captures cash and near-month
stock futures regardless of chart subscriptions. Nifty retains tick classification, actual lot
quantities, seven-day history and its existing browser comparison preset. Quotes and depth
are keyed by exchange segment plus security id. Live and background inserts remain in the
sole ingest writer; history worker connections are read-only. No trading functions were added.

| Socket | Contents |
|---|---|
| quote | Nifty + every resolved EQ and FUT, Full batches <=100 |
| nifty200 | Nifty 200-depth |
| depth20 | at most 50 pinned/open ids, most recently viewed retained |
| focus200 | focused stock, 3-second debounce / minimum 10-second swap interval |

A four-socket cap leaves one account slot free. The identified LTP Sheets service on `option`
is REST-only based on its deployed source. Isolated runs were capped at **two sockets**, with
two production sockets still open. Thus pinned/focus stock depth is intentionally disabled
in those server runs. The separate RELIANCE probes used one extra socket at a time, never
concurrently with the validation server. A live combined four-socket validation cannot simply
be started beside production's two sockets: coordinate an isolated depth-only probe or an
approved validation window/account before that check; never evict production to fit it.

| Setting | Default |
|---|---|
| GC_DHAN_STOCKS | 1 |
| GC_DHAN_UNIVERSE_LIMIT | 0 (all) |
| GC_DHAN_MAX_SOCKETS | 4 |
| GC_DHAN_DEPTH20_MAX | 50 |
| GC_DHAN_HISTORY_RPS | 3 |
| GC_DHAN_STOCK_HISTORY_DAYS | 7 |
| GC_RETENTION_DAYS_DHAN_STOCKS | 14 |

The manually maintained `server/data/nse-holidays.json` comes from NSE's 2026 calendar.
`deploy.sh` copies this source metadata explicitly while continuing to exclude the database.
Maintain the next year's calendar and special sessions separately. All Dhan symbols use NSE
regular hours; cash pre-open does not establish a flow baseline. Reconnects/gaps baseline
rather than allocating unseen volume. Heat requires fresh observed 20/200 books. Change %
prefers Dhan's previous-close packet; `≈` identifies fallback to the latest available
prior-session broker candle (`chgReference: broker_previous_session_close`). This fallback
is not an assertion of the official exchange closing price. Broker history gaps stay gaps.

### Completed validation

- 10-stock run: 31,340 broker rows for 21 instruments, empty history queue, two open sockets.
- 50-stock run: 150,513 broker rows for 101 instruments, empty queue, saved HDFCBANK pin,
  database quick_check ok, ~12.1 MiB SQLite file. Zero stock prints and zero stock heat rows
  were recorded from Sunday snapshots. These are not per-symbol-day storage measurements.
- Backend and frontend tests passed locally and on the isolated source. A captured RELIANCE
  Full binary fixture supplements synthetic packet tests. Nifty classifier/reclassification
  tests were run unchanged. Final test totals are recorded with the release artifacts.
- On-box, 15-second **off-session** smoke benchmark at 50 stocks: WS ping p95 0.96 ms;
  watchlist p95 6.25 ms; stock init (300 seconds / limit 500) p95 23.47 ms; max sampled
  ingest CPU 0.35% of one core; max RSS 188 MiB. accepted=false: no live stock or CME prints.
- Separate browser session checked search, active-chart selection for RELIANCE/HDFCBANK/SBIN,
  M&M encoding, Cash/Fut switching, broker-only coverage labels and pins with no page errors.
  Numeric live stock footprints, DOM/heat delivery and full-session CVD remain unverified.
- All isolated feed servers were stopped. Production retains open Nifty quote/depth sockets,
  tick classification and the same uptime. No deployment or production restart occurred.

### Required before deployment

During a non-holiday NSE session (next regular session: Monday 26 October, 09:15–15:30 IST),
verify 10 then 50 live stock flow, actual 20-depth delivery and focused-200 swaps. Run the full
213-stock quote universe with an account-wide safe socket allocation. Record the Phase E
CPU/RSS/WS/init/watchlist/storage/WAL gates and unchanged NQ/GC p95 latency. A Sunday seed or
synthetic test cannot satisfy these gates. Do not describe this candidate as production-ready.

After those pass, use server/deploy.sh once, preserving dhan.conf and the database. Complete
its 10-minute WS check and browser screenshots against production, then update this section,
CONTRACT.md and the Obsidian memory with actual acceptance measurements. The online production
backup is `/home/hermes/chart-clean-backups/fno-watchlist-before-20261025T101315Z/`; source,
README and changed-file manifest accompany `gravity.db` (quick_check ok). No automatic token
renewal or other-host synchronization was installed.

### Final candidate checks

**60 backend tests and 171 frontend/data checks pass locally and on trading.** All production
Nifty classifier/reclassification tests remain unchanged. Dynamic subscription tests verify
unsubscribe-before-subscribe on the same socket for focus changes and futures rollover;
no extra connection is opened for a swap. The cached candidate directory is re-resolved
every 30 minutes for stock rollover without another full master download. Saved pins are
loaded before the initial history queue is prioritised. A credential-file mtime regression
test verifies release of the auth retry delay without renewal. The browser auth banner was
checked using injected UI state and restored afterwards; this is not a live token-expiry test.

Final screenshots include `watchlist-213-candidate.png` (all 213 directory stocks, actual
broker candles from the isolated seed; live capture unavailable) and limited-run screenshots.
The original production code, database and existing 8791 tunnel are preserved. Candidate
archives/manifests and test logs are under Documents/Codex/2026-10-25/gravity-fno-watchlist/outputs.


## Production rollout authorization — 25 October 2026

The user explicitly authorized deployment now, deferring market-session validation, and
narrowed the required stock features to continuous order flow and volume profiles. This
supersedes the earlier pre-deployment market-hours gate in this document. Stock deep-book
and heatmap connections are disabled for this rollout: GC_DHAN_MAX_SOCKETS=2 and
GC_DHAN_DEPTH20_MAX=0. Nifty retains its dedicated 200-depth connection. Full quotes cover
all 213 stock cash lines and nearest futures continuously; canonical shares/lots and the
existing Nifty comparison preset/classifier are retained. The user supplied a valid token;
renewal remains manual. Off-session rollout results will be recorded below after verification.

A final opening-minute regression check confirmed that only the first captured auction
volume increment can use the open price; subsequent prints in that minute retain their
received prices. This avoids collapsing an entire opening minute's volume profile at the
open. Nifty classification is unchanged. 60 backend and 171 frontend tests pass locally.


## Deployed: 213-stock order flow and volume profiles — 25 October 2026

Deployed via server/deploy.sh with one production restart at 17:19:25 IST, on the user's
explicit approval to deploy before the Monday market-session checks. Current scope is
continuous stock order flow plus volume profiles. The old deployment gate above is
superseded by that approval. Stock deep depth/heat is disabled rather than part of this
release's acceptance criteria; those connections can be considered separately later.

Production settings in the preserved dhan.conf: GC_DHAN_STOCKS=1,
GC_DHAN_UNIVERSE_LIMIT=0, GC_DHAN_MAX_SOCKETS=2, GC_DHAN_DEPTH20_MAX=0,
GC_DHAN_HISTORY_RPS=3, GC_DHAN_STOCK_HISTORY_DAYS=7,
GC_RETENTION_DAYS_DHAN_STOCKS=14, GC_DHAN_CLASSIFICATION=tick.
The Full quote socket subscribes to 427 instruments (213 cash + 213 futures + Nifty).
Nifty's 200-depth socket is the second and only other Dhan socket. Both are open; auth is
valid, unmatched list is empty, and the 18 approved NSETEST names are excluded.

/api/symbols returns 429 records including NQ, GC and Nifty. /api/watchlist has 426 rows,
with the browser showing 213 per Cash/Fut selection. The full history seed finished with
634,642 stock broker candles across all 426 stock instruments and an empty queue. No stock
executions or profiles were fabricated from Sunday snapshots or broker candles. The service
is configured to capture all symbols during NSE regular hours, whether or not a chart is open.
Stock footprints and volume profiles begin building from captured quote increments at the
next regular session, Monday 26 October 09:15 IST, provided the Dhan token remains valid.

60 backend tests and 171 frontend/data checks passed locally and on trading immediately
before deployment. The final stock opening-minute regression preserves received prices
for later trades after the first auction increment; the Nifty classifier is unchanged.
A ten-minute production WS check completed with zero disconnects and zero error frames:
601 watch frames, 120 status frames, 182 book frames and 599 pong responses. Local-box WS
ping p95 was 0.84 ms. No live execution/heat checks were claimed for the closed Sunday market.
Sampled off-session production RSS was approximately 230–293 MiB, not a live-load certification.

Browser checks against production confirmed the 213-stock dock, RELIANCE/HDFCBANK/SBIN
selection, footprint defaults and enabled volume profiles, with no page errors. Nifty
remains 5-minute Bid x Ask, 25 ticks and qty /10. Saved user layouts/drawings are preserved
by the versioned migration; existing users should reload once (Cmd-Shift-R) to load the
new service-worker cache. The Mac's localhost tunnel was restored and left running at
http://127.0.0.1:8791/; no public exposure was added.

Existing trade counts match the fresh pre-deployment backup: NQZ6 6,031,007; GCZ6 1,197,052;
NIFTYV6 3,149. Forty latest records per symbol also match their backup hashes. The existing
database was preserved; only real broker-history rows and normal state were added.
Fresh source/README/unit/drop-in and online SQLite backup (quick_check ok):
/home/hermes/chart-clean-backups/fno-deploy-before-20261025T114614Z

Live stock flow/profile behavior, true per-day storage/WAL growth and peak-session CPU/RSS/
latency remain to be measured during NSE hours. No automatic token renewal was installed.
The two-feature rollout is live now; those deferred checks are not represented as passed.
Screenshots, logs and production-status.json are in the local release outputs directory.

## 25 October 2026 — TPO, market profile and options studies

The Indicators dialog now includes **Market Profile**, **Volume Profile** and
**Options / GEX** groups. Twelve new library entries bring the library to 48:
TPO (daily market profile), Session TPO, Initial Balance, Previous Session OHLC, Delta /
Captured Volume %, Session Buy / Sell Volume, Footprint POC, Footprint Imbalance
Count, GEX (OI Proxy), Absolute Gamma Exposure, Options Open Interest by Strike
and Delta Exposure (OI Proxy). Existing session/visible/developing volume
profiles, LVN zones, delta profile, VWAP, footprints and CVD remain available.
These studies are optional; saved workspaces, drawings and the approved Nifty
25-tick /10 preset are preserved.

TPO uses independent 1-minute session OHLC history rather than chart candles.
A price row counts once per observed time bracket (30 minutes by default).
The selected visible sessions load on demand, capped at ten, and follow pan /
zoom independently of the display timeframe. Missing minutes are not filled;
1-minute high/low ranges are a time-at-price approximation, not execution
volume. NSE anchors at 09:15 IST; CME uses its exchange session or RTH. The
profile offers letters, blocks, split letters, stable/manual tick rows,
POC, value area, initial balance, single prints and optional poor high/low
annotations. Developing first-hour lines use only bars observed so far.

`GET /api/options?symbol=EQ%3ASBIN` supplies a bounded nearest-expiry Dhan
option-chain snapshot. Futures resolve their cash underlying; Nifty's index id
is read from the live public master. No remembered ids, new feed sockets,
orders, SQLite writes or option-universe background seed are used. Only open
options studies request this data. REST expiry/chain calls share a serial
queue with 3.2-second spacing, four queued requests maximum, and a 60-second
snapshot cache. Credentials are reread server-side; errors and responses never
contain credentials, authenticated URLs or raw transport errors. Dhan's
[option-chain documentation](https://dhanhq.co/docs/v2/option-chain/) specifies
one request per three seconds and supplies gamma, delta and OI.

GEX is explicitly an **OI proxy**, using gamma × OI × spot² × 1% (calls positive,
puts negative); DEX uses delta × OI × spot. OI is assumed to represent underlying
quantity and is not multiplied by lot size again. The OI-unit assumption is
visible in the study description/readout and has not been independently
certified with Dhan. Absolute gamma sums unsigned leg exposures. Call/put
walls use maximum leg OI; max pain minimizes total intrinsic payout over the
returned expiry's strikes. Missing Greeks remain missing and partial snapshots
are labelled. These are current snapshots, not historical exposures. Dealer
positioning, dealer-flow calibration, gamma-flip curves, multi-expiry aggregation
and futures-basis adjustment are not supplied. NQ/GC report unsupported for
these Dhan-only options studies. The fetched-at timestamp is not an exchange
quote timestamp; closed-market chains may be stale.

Reference inspection used REA on the already-running OpenMarket 0.1.7 NQ page
via loopback CDP 9222. Captured module settings support TPO/session controls,
initial balance and options-exposure families. Gravity's implementations and
renderers are original; no reference source, assets, login material or remote
backend feed was added to this repository. Backend parity is not claimed.
Private evidence and verification screenshots are on the Mac under
`Documents/Codex/2026-10-25/gravity-market-profile/outputs/`.

Validation: 65 backend and 221 frontend tests pass locally and on the isolated VPS
copy; profile known answers, time/session boundaries, missing data, OI/GEX
arithmetic, rate spacing/deduplication, credential/error sanitation and source
transport have dedicated tests. All 48 indicators over 5,000 bars measured
about 43 ms warm locally (existing 200 ms gate). Browser checks used production
history through a read-only proxy without an ingest worker or additional Dhan
feed sockets. Actual Dhan chains returned SBIN 77 strikes and Nifty 261 strikes.
Live-session behavior, exchange quote freshness, dealer positions and numerical
parity with the reference were not verified on this Sunday release.
Service-worker cache moves to `v6.2-tpo-reference`, retaining localStorage.

Production verification: deployed 25 October 2026, service restart at 19:10:12
IST (PID 1672272). Auth valid, 213 underlyings, 427 Full quote subscriptions plus
Nifty 200-depth, budget 2/2. The maintained Dhan drop-in and database were not
changed. Production `/api/options` returned 77 SBIN strikes and 261 Nifty
strikes, with CME explicitly unsupported. Production browser verified stock
Session TPO, GEX, Nifty TPO and GC ETH TPO without page errors; Nifty retained
5m / Bid × Ask / 25 ticks / qty ÷10 and NQ/GC retained their chart defaults.
65 backend and 221 frontend tests pass on both machines. Fresh source backup:
`/home/hermes/chart-clean-backups/tpo-before-20261025T131822Z/`. No database
migration was needed. Live NSE performance/capture validation remains deferred
as documented for the Sunday stock rollout. Reload once (Cmd-Shift-R) to obtain
the new optional studies; saved layouts and drawings are retained.


## 25 October 2026 — TPO reference correction

The first release was rejected by the user for both layout and numerical
mismatches. The settings-only inspection was insufficient. A subsequent
read-only CDP inspection obtained the actual loaded NQ TPO rows and renderer
analysis, and the shipped order-flow engine was inspected through the retained
REA source capture. No reference application settings were changed.

Corrections: both TPO entries now show separate daily exchange-session profiles
instead of silently combining all visible sessions. The default row grid is
30 ticks, including early saved inputs with rowTicks=0. Value area uses two-row
expansion, with ties favoring the upper pair; the one-row method remains an
explicit option. TPO initial balance uses the first hour's quantized row
centres, matching the reference TPO metric. The standalone Initial Balance
indicator continues to use actual OHLC high/low values.

The renderer draws individual filled letter cells across 95% of each session's
time span, with a white POC row, VA boundary lines, a vertical initial-balance
marker and unambiguous letter ids beyond 52. Its default profile-only surface
hides underlying candles/footprints and main flow overlays, preserving their
settings and keeping pane indicators available. The Show underlying chart /
flow overlays input restores combined rendering. Removing or hiding TPO
restores those existing overlays. New or early saved visible TPO studies fit
recent sessions once; custom subsequent pan/zoom is preserved. Hidden studies
do not move the viewport. Profile-only autoscale follows the latest visible
profile, so older extreme ranges do not flatten the current day's letters.

A same-contract, same-session comparison for NQZ6 on 23 October uses Gravity's
1,379 recorded minute ranges on the 7.5-point grid. Every one of the reference's
514 letter placements across 47 rows matches. POC 29152.50, VAH 29212.50,
VAL 29077.50, TPO IB high 29160.00 and low 29085.00 match its loaded renderer.
The prior one-row code produced VAL 29085.00. The UI's UTC display was not the
cause: runtime confirms both implementations use the same 18:00 New York /
17:00 Chicago CME session anchor. Matching adjacent loaded sessions also gave
POC/VAH/VAL 29887.50/29992.50/29812.50 and 29505.00/29985.00/29310.00.
This validates those observed NQ sessions, not every market, optional setting,
live update or reference backend mode. NSE history still uses observed Dhan
minute ranges and is not represented as exchange-level execution TPO.

Ten focused regression checks cover the numerical and visual failure modes;
all 231 frontend tests pass locally and on VPS. Browser checks confirm filled
cells, labels, source coverage, overlay restoration, preserved settings and
resize-caption alignment without page errors. The fix deploys through
`server/deploy.sh --web`, without restarting ingestion or changing credentials,
the database, the Dhan socket budget or the Nifty footprint preset. Cache:
`gravity-shell-v6.2-tpo-reference`. Hard reload once with Cmd-Shift-R.

## 25 October 2026 — Chart autosave and Nifty Market Profile

Chart settings now belong to each chart slot. Selecting another scrip retains
its timeframe, chart type, footprint mode/rows, studies, indicator inputs and
bubble settings; returning to a previously viewed scrip no longer restores a
stale symbol-specific preset. Newly created workspaces still start independently.
Nested defaults and saved chart state are cloned so one workspace cannot mutate
another. A one-time `chartSettingsVersion=1` migration preserves the current
chart/workspace/drawing state and removes obsolete per-symbol preset caches.

Layout saves remain local to the browser. Changes debounce for 300 ms and flush
on page hide or when the tab becomes hidden. Zoom/reset also schedule a save;
storage failures are reported instead of being silently swallowed. Active-chart
symbol changes update the URL, including encoded M&M ids. Reload keeps the saved
active chart/workspace when its symbol already matches that URL, including
multiple workspaces on the same symbol. Old indicator timers and requests close
when a chart changes symbol.

Bubble minimum/scale settings are chart-owned. Mounted charts on the same
symbol share the lowest required fetch minimum, then filter independently for
rendering, active-chart panels and alerts. Existing legacy symbol minima migrate
into existing charts only; new workspaces use fresh defaults. Nifty historical
minimum requests now inverse-project displayed `/10` quantities to canonical
lots, matching live filtering without changing API/storage quantities, the
Nifty divisor or its classifier.

**Indicators → Market Profile → Nifty Market Profile** adds the MP format from
`https://gocharting.com/terminal/chart/K6wQy1lIG`, with Gravity copper/grey/white
colours. It is separate from the existing CME TPO studies and does not change
the approved Nifty footprint preset. The recovered configuration uses ₹0.10 ×
50 = ₹5 price rows, independent 15-minute time periods, two-period/30-minute
raw-price initial balance, 70% value area, 75% profile width, opening/closing
markers and the reference's upper-closed bins, POC tie search and one-neighbor
VA expansion. It includes only actually supplied 15:30 closing broker snapshots;
normal NSE clocks and live-trade capture still end at 15:30. Candles and candle
volume bars are hidden by default for this optional surface. Session volume
profile uses captured estimated quote flow only, never OHLCV-distributed volume.

The public read-only reference supplied configuration and OHLCV but did not
populate its live MP/footprint plot; the signed-in diagnostic tab was blank too.
The delivered calculator was inspected privately, then implemented independently.
No reference source or assets were copied into Gravity. On identical reference
OHLC inputs for 23 October, regression fixtures reproduce 85 rows, 382 time-price
opportunities, POC 22530, VAH 22625 and VAL 22470. The own-Dhan fixture has different
high/low ranges in 10 of 26 periods and gives POC 22515 with the same VA boundaries.
The API's merged broker/recorded price history can have additional differences;
staged current history gave 386 opportunities with POC 22515 and the same VA.
These feed differences remain visible; numerical parity with a populated live
GoCharting plot is not claimed. Session VP is partial/absent wherever captured
flow is partial/absent.

Validation includes real browser scrip-switch/immediate-flush/reload tests,
duplicate-symbol workspace isolation, two mounted panes with minima 20/100
sharing fetch minimum 20, renderer filtering and disposal of prior indicator
sources. Backend, frontend and unchanged NQ reference TPO tests pass locally
and on VPS before web-only deployment. Proof and source notes are under
`Documents/Codex/2026-10-25/gravity-chart-settings-mp/outputs/` on the Mac.
Cache version: `gravity-shell-v6.3-chart-settings-nifty-mp`; hard reload once.
The deployed data service, socket budget, database and credentials are unchanged.


## 27 October 2026 — Light theme and full-block footprints (web-only)

Select **Settings (top-right gear) → Light theme / Dark theme**. The global
appearance is saved in the existing browser layout state; switching redraws
mounted chart canvases, legends and open panels immediately. Initial page load
reads the saved theme before painting. Chart, axes, grid, crosshair, controls,
watchlist, book canvas, dialogs and table labels have light tokens. Explicit
indicator and drawing colors remain user choices. The existing dark appearance
and outward Bid × Ask profile remain selectable defaults for existing layouts.

Select **Volume Footprint settings → Footprint style → Full blocks → Apply**
(or Indicators → Order Flow → Volume Footprint). The setting belongs to that
chart slot, using `studyInputs.footprint.style`; Profile restores the previous
outward histogram. Both themes support both styles. Bid (sell quantity) remains
left, Ask (buy quantity) right, with the original diagonal imbalance rules.
Every populated full-block price row has the same width at the current bar
spacing, alongside a narrow candle. No volume-width histogram or horizontal
CSS gradient is used for this style.

Full-block intensity is `abs(buy - sell) / max(abs(row buy - row sell))` over
**all grouped recorded rows in that bar**, interpolated between discrete solid
color stops. Positive is green, negative pink/red. Balanced and zero rows are
unfilled but retain their recorded figures; missing/unavailable flow stays a
normal OHLC candle, with no invented footprint. The strongest row can reach
deep green/red. The live forming bar can change intensity as its data changes;
unchanged fixed-group rows do not recolor merely because the viewport changes.
Automatic row grouping remains zoom-dependent by design; manual rows stay fixed.

Reference evidence: the authenticated GoCharting screenshot supplied for
27 October at approximately 11:42 IST, converted from embedded ICC to sRGB.
Measured swatches include white #ffffff, grid #f1f1f2, imbalance #0000ff,
candle teal #119d7d/red #e93c32, pale green #d6f2d5 and deep green #004d00.
The full stop curve, typography and contrast adjustments are original and
approximate; exact palette equivalence, reference normalization and numerical
GoCharting parity are **not** claimed. Deep blocks use light text for legibility.
No vendor code, branding or assets are included.

Validation: 302 frontend chart/data/indicator tests pass, including renderer
geometry, quantity order, bar-local color invariance, physical-pixel row edges,
empty/unavailable flow, and appearance persistence. Headless Chrome checked
light/dark × Profile/Full blocks, near/far/vertical zoom, pan, autoscale, compact
Always footprint vs Auto candles, split panes, resize/DPR 2, actual settings
controls and reload. Nifty, SBIN EQ/FUT, NQ and GC were rendered using production
API history through a loopback proxy; this is UI validation, not an exchange
feed audit or certification of live quantity accuracy. No console exceptions
were observed in the successful browser runs. Existing user customizations,
Nifty 5m/25-tick/qty÷10 and the Auto entry 72px+10px/exit 60px or 8px thresholds
are preserved. No data/feeds/classification/session/API changes are included.

Evidence, source backup, changed-file hashes, test/browser logs and rollback
script: `/root/gravity-light-task-20261027/`. Screenshots:
`before.png`, `screens/light-reference-scale.png`, `screens/light-normal.png`,
`light-close.png`, `light-far-auto.png`, `light-far-compact.png`, `light-profile.png`,
`dark-full-blocks.png`, `light-split-resize-dpr2.png`, and symbol/panel views in
`screens/`. Production verification is recorded in `result.md` and
`screens-production/`. Service-worker cache: `gravity-shell-v6.6-light-full-blocks`.
Web files are installed with hash guards and atomic file replacements; the
backend service is not restarted. Reload once to obtain the updated shell.
Rollback is hash-guarded to avoid overwriting later concurrent changes.

## 27 October 2026 — Reference color correction (supersedes initial color curve)

The first light/full-block release used a guessed per-bar maximum-delta curve,
opaque multi-stop colors and fill-dependent white text. That was visibly wrong.
The statistics renderer also ignored its saved theme/grading inputs and always
painted copper/gray. This correction uses the published chart's actual settings
and the independently inspected public renderer, without vendor code/assets in
Gravity. Evidence is `/root/gravity-light-task-20261027/correction/`.

For **Full blocks / Bid × Ask**, positive intensity is
`abs(buy-sell) / abs(maxSell-minBuy)` and negative intensity is
`abs(buy-sell) / abs(maxBuy-minSell)`, over all grouped rows in that candle.
The observed calculator's zero-sentinel running minima use stable price order;
zero denominators resolve to zero. RGB and alpha interpolate separately from
white at alpha 0.1 to green `(5,179,0,1)` / red `(244,0,25,1)`. The reference
allows extrapolation before CSS channel/alpha clipping; therefore very strong
rows can still saturate, but every bar is no longer forced to a darkest row.
Light text stays black, with existing diagonal imbalances in blue. Balanced
and empty rows remain unfilled; unavailable flow remains OHLC candles. Grouping,
quantity order, price/time anchors and adaptive Auto/Always behavior are unchanged.

Dark uses the same intensity driver/opacity with a dark starting color and
a capped dark endpoint (instead of light-mode extrapolation) for legible text,
saturated theme endpoints and fixed light/blue text. This avoids muddy maroon
and arbitrary luminance-based text swaps. No populated GoCharting dark reference
was available, so dark is an intentional theme adaptation, not claimed parity.

Bar Statistics now honors **Theme** and **Grade heat against**. **Reference**
(and the existing Nifty preset's **Blue / Red**) uses Volume white→blue
`(28,47,253)`, positive signed rows white→green `(23,163,18)`, and negative
signed rows white→red `(248,5,29)`. Magnitudes grade min..max; signed quantities
grade each side against zero. CVD remains captured data, not fabricated full-
session volume. Dark has corresponding theme tokens. Other palette selections
and explicit volume-color overrides are honored. Table text contrasts with its
cell fill. **Visible range** reproduces the reference table's grading scope;
Daily/Weekly/Whole chart include loaded off-screen bars and Rolling is causal.
Saved scope/palette settings are retained, so a saved Daily scope can produce
lighter Volume cells than the reference's Visible range. Select Indicators →
Bar Statistics settings → Theme: Reference, Grade heat against: Visible range
to reproduce that table presentation. No localStorage/workspace migration occurs.

Reference inspection: public `/api/chart?key=D31--rnfm` appearance and current
public renderer, read-only. Independent execution of its calculator and d3
interpolator exactly matched 19 non-balanced footprint rows and 13 statistics
cells for complete identical inputs. Numerical fixtures contain generated test
values only, not vendor code. The supplied comparison has embedded Display P3;
all measurements convert to sRGB. Twelve screenshot rows improve mean absolute
RGB-channel error from 40.5 to 1.22 using visible rounded inputs. Full raw rows,
hidden levels, insertion order and unrounded quantities from the authenticated
screenshot are unavailable; this residual is not claimed as exact pixel parity.
Different Gravity/reference quantities (e.g. 676×683 versus 683×507) remain data
differences and were not changed to force visual equality.

310 frontend tests pass, including the transfer progression, renderer quantity
order/geometry, empty/unavailable flow, color/alpha stability, palette overrides,
grading scopes and persistence. Successful Chrome runs cover light/dark,
Profile/Full blocks, normal/close/far and vertical zoom, pan/autoscale, split
panes, resizing/DPR 2, Nifty/SBIN EQ+FUT/NQ/GC, panels, real settings controls and
reload. Evidence includes identical-input side-by-side images, actual app
screenshots, pixel measurements, logs, source hashes, backup and guarded rollback.
Service-worker cache is `gravity-shell-v6.7-reference-colors`; reload/hard refresh
once to load it. This is a targeted web-only correction with no backend restart,
DB/feed/session/classification/socket/credential changes.

## 27 October 2026 — Selectable previous color preset

**Settings (top-right gear) → Colors · all charts → GoCharting colors / Previous
colors**. GoCharting colors remains the default/current corrected rendering.
Light/Dark is an independent choice in the same menu. The app-wide preference
is `gravity.state.colorPreset` (`gocharting` or `previous`); existing states
without that field keep the corrected colors. It persists through reload and
workspace switches and applies immediately to all mounted charts.

Scope: Full blocks footprint fills/text (including compact Always footprint)
and Bar Statistics. Profile footprint colors stay unchanged. Switching presets
does not change chart style, theme, symbol, quantities, zoom/pan, grouping,
layout, drawings, indicators or saved study inputs. Previous restores the
original per-bar maximum absolute delta, opaque seven-stop green/pink/red
fills and original luminance-dependent text rules in both themes. Its table
restores visible-maximum copper/gray shading and original text, including
explicit volume-color overrides. Original table shading takes precedence over
the newer statistic palette/grading while Previous is selected; those saved
choices are retained and return when GoCharting colors is selected. The menu
explains this scope. Neither preset overwrites the other's color data.

The actual first-release source was recovered from
`/root/gravity-light-task-20261027/correction/backup/web/src/chart/`.
SHA-256 checks of theme.js, footprint-blocks.js, orderflow.js and indicators.js
match both the original deployment manifest and the correction baseline.
`previous-colors.js` retains the original stop values, interpolation, rounding,
text and table formulas; it does not reconstruct the old appearance from a
screenshot. The corrected GoCharting transfer functions remain intact.

Validation: 315 frontend tests pass. An additional independent harness compared
52 complete canvas command sequences against the verified first release and
the fresh corrected baseline: both themes, Profile/Full blocks, compact/full,
DPR 1/1.25/2 and statistics including explicit custom colors. Previous matches
the first release and GoCharting matches the corrected baseline. Chrome checks
cover both presets × both themes × both styles, menu selection, table rendering,
reload, workspace switches, zoom/Auto/Always behavior, split panes and resizing.
Successful app runs have no console exceptions. Screenshots and measured parity,
source provenance, test/browser logs, backup, changed-file hashes and guarded
rollback are under `/root/gravity-light-task-20261027/palette-option/`.

Web-only deployment; no backend restart, DB/feed/socket/credential or other
service changes. Service-worker cache: `gravity-shell-v6.8-color-presets`.
Reload once (hard refresh if necessary) to see the Colors setting. The task's
`result.md` records final production and notification verification.

## Order-by-order engine (`src/mbo/`)

Formats are in `CONTRACT.md` v1.6. Thresholds are named in `src/mbo/settings.js`.

| Variable | Default | Meaning |
|---|---|---|
| `GC_MBO` | on | `0` switches the engine off |
| `GC_MBO_RETENTION_DAYS` | `7` | age limit of `data/mbo.db`; there is also a limit of 1,000,000 events per symbol |
| `GC_MBO_HEAP_MB` | `384` | heap limit of the engine thread; above it the thread is stopped and restarted |
| `GC_MBO_SETTINGS` | none | JSON overrides, global or per root: `{"sweepMinPrices":4,"GC":{"sweepMinPrices":3}}` |

- **Isolation.** `hub.js` starts a worker thread that opens the recordings on its own file handles. The ingest worker
  is not involved. NSE trades and books are copied from the main thread, at most 5000 unread copies. A crash restarts
  the thread with a growing delay. On Linux the thread runs at a lower priority (not yet checked on a server).
- **Continuity.** Line numbers (`seq`) must rise by one within a session. Lower or equal numbers are ignored. A missing
  number, 15 s of silence, an unreadable line or a new session clears the book, ages and windows and saves a `reset`;
  the next snapshot restores the book. NQ gets a snapshot about every 20 s. One that repeats our book exactly proves
  nothing was lost, so ages carry on; one that differs clears them. If a recorder skips numbers all the time, the
  number check switches itself off (`seqGapsIgnored` in `/api/mbo/status`).
- **Icebergs.** Confirmed: an ID traded more than its first size plus every open increase, judged 250 ms later so that a
  late increase can explain it. Confidence starts at 0.70, +0.15 when the refill was seen resting, +0.05 per further
  refill (up to 3), -0.10 when the order's start was not seen, -0.15 while the recorder reports dropped updates.
- **Restart.** The segment in progress is read again from its start. Events have stable ids, and the record with the
  larger size wins, so nothing is doubled.
- **NSE books** come from the same frames the charts get: always for Nifty futures, for a stock only while its chart is
  open. Stock bursts are recorded all day; stock pulling/stacking and reloads only while open.
- **Cost.** `node --expose-gc bench/mbo-cost.js [recording.jsonl]`. The figures so far are from a synthetic book on a busy
  Mac: 19 µs per price-keyed line (the live path: 11 µs) and 1.5 ms per 313 KB index-keyed line (live: 0.7 ms).
  At the order limit (100,000 per symbol) one symbol's state measured 37 MB.
- **Tools (v1.7).** `large.js`, `queue.js`, `strong.js`, `depth.js`, `alerts.js` and `stops.js`; formats in `CONTRACT.md` v1.7. Views are
  computed only while asked for. Large orders and strong levels add rows to `data/mbo.db` within its existing limits; `largeOn`
  and `strongOn` set to 0 switch them off. Stop runs are off (`stopOn`) until checked with `bench/mbo-stops.js`.
- **Cost of the tools.** `node --expose-gc bench/mbo-tools.js`, synthetic book of 3000 levels and 10,000 orders on a busy Mac, best of five:
  engine alone 8.5 µs per line, with the defaults 9.0, with stop runs 9.5, with eight filters and alert inputs as well 10.5.
  One answer costs about 0.4 to 0.9 ms (queue), 0.6 to 1.5 ms (alerts) and under 0.2 ms (depth, liquidity). Memory per symbol: about 2 MB for the
  departures ring, and at most 5.6 MB per recorded depth filter (four at most, 23 MB), outside the thread's heap limit.
- **Not yet checked against real recordings:** thresholds, sequence numbering, how often queues are only partly listed,
  and the event volume per day.
