# Gravity Charts

One chart application that works with any market data API. **Rithmic** (CME NQ and GC, order by order) and **Dhan** (Nifty index, Nifty futures and the NSE F&O cash stocks) are built in. Any other API connects through a small adapter that writes the documented event format: see [connect another API](docs/DATA-SOURCES.md).

What you see depends on what the source sends. Trades alone give candles, footprints and delta; depth adds the order book and heatmap; order IDs add the Level 3 tools. Missing data is shown as unavailable, never invented.

Plain ES modules and Canvas 2D in the browser; Node.js 24+ on the server. The chart, market-data ingestion, and optional CLI agent worker remain separate processes.

The NSE installation runs on **HostBRR** (`ssh traderpro`), loopback port **8791**, from `/srv/gravity-charts`. Its recorder history is in `/var/lib/gravity-charts/data`. NQ/GC remain on Kira. The Mac's persistent chart tunnel keeps the existing `http://localhost:8791` origin, preserving browser settings, drawings and installed extensions.

Set `GC_MARKET_SCOPE=nse` to archive unsupported CME workspaces in browser state and use NIFTY futures/index defaults. Set `GC_DHAN_CASH_ONLY=1` to exclude individual stock futures from both the public directory and broker subscriptions. The original mixed-market defaults remain available for Kira.

## Develop and verify

```sh
npm ci --prefix server
npm test
node scripts/browser-smoke.mjs
```

The browser checks require Chromium (`CHROME_BIN` overrides its path). They run a local fixture market and injected agent responses, exercise real mouse/keyboard interactions, and never call a paid model. Unit tests cover server ingestion/history, indicator calculations/data availability, drawing geometry/interactions, and agent job persistence/publication checks.

For a UI preview against an existing market tunnel on `127.0.0.1:8791`, run `npm run preview` and open `http://127.0.0.1:8799`. The preview only forwards market reads and the existing WebSocket. Agent mutations go to the separate loopback worker through the authenticated same-origin proxy.

## Markets and watchlist

The main app origin combines the independent Probe and Dhan recorders. Set `GC_DHAN_UPSTREAM=http://127.0.0.1:8793` on the Probe chart server; it proxies market reads and live subscriptions over loopback without opening another broker connection. NQ/GC always stay on Probe. A Dhan outage leaves CME charts available and marks the NSE provider as reconnecting.

**Nifty Index** (`NIFTY_SPOT`) and **Nifty Futures** (`NIFTY`) are separate chart symbols. The F&O watchlist lists cash equities only, including company names, share volumes, search, filters and pins. Saved stock-futures chart roots and pins migrate to the matching cash symbol; existing Nifty futures layouts retain their contract identity and settings.

The Nifty index provides price-only OHLC. Volume, footprints, depth, OI and trade-side flow are unavailable rather than fabricated. It uses the documented Dhan IDX_I ticker on the existing quote socket, with captured seconds and broker minute history. `GC_DHAN_SPOT_ENABLED=0` disables the added index instrument if necessary.

Chart legends have transparent backgrounds and click-through space. The indicator library uses local, original illustrative previews; the footer Agents icon is from Lucide with its license retained in [asset attribution](web/assets/THIRD_PARTY.md).

## Drawing tools

The left toolbar groups lines, pitchforks, shapes, Fibonacci/Gann tools, patterns, arrows, text/notes, projection/measurement tools, volume tools, and brushes. The corner arrow or right click opens a group. A group remembers the last selected tool.

Rectangles support four corner and four midpoint resize handles, whole-object movement, horizontal extension, style settings, locking, visibility, templates, and undo/redo. Drawings belong to a chart slot and symbol. Existing symbol-wide drawings are imported when a slot is first opened; the original legacy storage remains intact. Use Panels → Objects to manage drawings and calculated indicators. Enter completes variable-point drawings; Escape cancels creation or editing.

Bar Pattern uses a recorded OHLC snapshot from the selected range. Ghost Feed is a labeled manual projection, not predicted market data. Regression uses recorded bar closes. These tools do not create synthetic market observations.

## Indicators

The library has 154 indicators alongside the chart's 10 built-in order-flow studies, sorted into nine categories in one Indicators window (Cmd/Ctrl+I). They include MA Ribbon, cumulative session returns, key levels, CVD by trade size, CVD flow dominance, volume ratio, depth/pressure studies, and external economic/positioning series. Existing session/visible volume profiles remain the authoritative built-in implementations.

Missing history, uncaptured order flow, stale books, and unavailable external data are shown explicitly. The Dhan classification remains estimated. Daily macro observations are dated by observation date, not publication timestamp; they must not be treated as release-time historical signals. See [indicator details](web/src/indicators/README.md) and [external sources](server/src/extdata/README.md).

## Build with an agent

Open **Agents** in the footer. Describe the feature, choose an installed CLI and optional model, and follow the queued/building/checking/ready states. Jobs persist independently of the chart tab; completed jobs produce an in-app notification and an optional browser notification. Closing the browser does not cancel a job.

- **Drawing or indicator:** the worker produces a validated declarative package. Rectangle-based custom tools appear in **My tools**; calculated studies appear in **My indicators**. Indicator expressions support OHLCV/delta fields, numeric inputs, arithmetic, and bounded rolling functions. Generated JavaScript is never executed. Installation can be automatic or preview-only; retained versions can be restored.
- **App change:** the configured source worker uses an isolated Git worktree and a reviewed GitHub pull request workflow. This mode supports Codex initially. It never edits the live deployment or automatically merges/deploys generated source changes. The UI reports provider/configuration availability rather than claiming an unauthenticated CLI is ready.

The extension interface intentionally has a finite set of operations. Requests for capabilities beyond it belong to an app-change pull request. Schema validation confirms the package can load; it does not establish that a trading idea is correct or that its output is reference-equivalent.

See [worker configuration and API](agent/README.md) and [deployment](docs/DEPLOYMENT.md). Keep credentials, market databases, worker state, transcripts, and private reference-app research out of Git.

## Verification boundaries

Reference UI observations were used to specify behavior; Gravity implementations and branding are original. Different feeds, delayed data, session settings, and price-row sizes can produce different values. Whole-application parity is not claimed. Compare calculations on matched timestamps and recorded inputs, and validate drawing interactions in the browser.
