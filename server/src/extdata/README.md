# External reference data

Small, read-only proxies used by the W3 parity indicators. Nothing here is market data from our
own feeds; each endpoint is cached on disk under `CONFIG.dataDir/ext/` so the chart never hammers a
public endpoint.

| Endpoint | Source | Cache | Used by |
|---|---|---|---|
| `GET /api/ext/volindex?symbol=NQ\|GC` | Cboe daily CSV (`VXN_History.csv`, `GVZ_History.csv`) | 6 h | Volatility Index |
| `GET /api/ext/cot?symbol=NQ\|GC` | CFTC public Socrata dataset `6dca-aqww`, legacy futures-only | 24 h | CFTC COT Net Position, Open Interest |
| `GET /api/ext/series?id=DGS10` | FRED public `fredgraph.csv` | 24 h | Economic Series |
| `GET /api/ext/openinterest?symbol=NQ\|GC` | no live source; points to `/api/ext/cot` | — | status only |

Every endpoint returns `{status: "ready" | "unavailable" | "unsupported", ...}` and never throws.
Responses contain no credentials or authenticated URLs. Disk files are written atomically and keep
the previous value when a refresh fails.

## Source observations and limits

- **COT market codes.** `209742` resolves to *NASDAQ MINI - CHICAGO MERCANTILE EXCHANGE* and
  `088691` to *GOLD - COMMODITY EXCHANGE INC.* in the legacy futures-only dataset. The study plots
  non-commercial net, commercial net and open interest; the x position is the report date, not the
  release time.
- **Cboe formats.** Live read-only checks during implementation returned VXN with header
  `DATE,OPEN,HIGH,LOW,CLOSE` and GVZ with `DATE,GVZ`. The parser handles both and follows HTTP redirects.
- **FRED availability.** The public CSV source timed out during the live check. Its parser and
  request selection are covered offline; a successful live FRED fetch is not claimed.
- **Open interest.** The feed has no live open interest. The Open Interest indicator plots the CFTC
  field `Open_Interest_All` (`open_interest_all`), the fourth value of each COT point: total futures
  open interest across all expiries, once a week. On 2026-12-21 it equalled reportable plus
  non-reportable longs for NQ (221,879 + 37,451 = 259,330) and GC (328,562 + 42,156 = 370,718).
  The status names the as-of date. Nothing is synthesized from volume or from the book.
- **Historical timing.** These series align by observation/report date, not publication time.
  Daily closes can be published after that day's intraday bars and macro history may be revised.
  They are contextual displays, not point-in-time backtesting inputs.

## Tests

`cd server && node --test test/extdata.test.js` — parsers, cache TTL, URL/market-code selection and
the unavailable paths, all with an injected `fetch`, so the suite is offline.
