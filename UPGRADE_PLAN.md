# Upgrade plan

Integration branches: `feat/kira-upgrade` here, and `feat/kira-upgrade` in nse-quant-platform.
Status: todo / in progress / done / blocked. Nothing is pushed or deployed without the owner's confirmation.
The Stocks group alert services on Kira stay stopped.

| ID | Task | Status | Branch | Files | Approach |
|---|---|---|---|---|---|
| A1 | Save live-only Kira code in git | done | baseline/kira-live | web/, server/ | Snapshot, 3-way merge with main |
| A2 | Save NSE Quant engine in git | done | nse-quant feat/kira-upgrade | apps/web, packages | Snapshot |
| A3 | Nifty tabs and F&O list empty on Kira | partly done | up/fno-list | see N1 | Stock names are live. No Nifty data or stock prices: user decided 2026-12-30 not to connect Kira to HostBRR |
| A4 | Agents panel hangs | done (code) | up/agents-oi, merged | agent-proxy.js, agents.js, agent-connection.js | 4 s fast-fail and Retry. Cause: stale SSH session holding port 8874 on Kira (inferred from logs). Lasting server fix (sshd ClientAliveInterval) needs owner approval |
| A5 | Kronos unreachable | done (code) | up/kronos, merged | see N3 | Removed |
| A6 | 2027 NSE holidays | done (code) | up/holidays, merged | see N4 | Official NSE circulars |
| A7 | NSE Quant canvas font | done (code) | up/engine (nse-quant) | gravity-chart-engine.ts | Custom fix |
| A8 | NSE Quant engine gaps | done (code) | up/engine (nse-quant) | gravity-chart-engine.ts, candle-chart.tsx | Custom fix |
| A9 | MomenTrade test failures | done (code) | up/tests, merged | momentrade.js, registry tests | Standalone Delta Unwinding now finds setups |
| A10 | Open interest source | done (code) | up/agents-oi, merged | parity-ext.js, extdata/ | CFTC weekly Open_Interest_All, labelled weekly with as-of date. Browser check pending |
| A11 | Missing tests | done (code) | up/tests, merged | hub, heatmap, backfill, fastdepth, segreader | Fixed the bugs the tests found |
| A12 | Unreliable speed test | done | up/tests, merged | perf.test.mjs | Compares with a reference workload |
| A13 | Engine rebuilds all bars per redraw | done (code) | up/engine (nse-quant) | gravity-chart-engine.ts | Custom fix |
| N1 | Daily F&O stock list | done (live on Kira) | up/fno-list, merged | dhan-universe.js, registry.js, update-fno-universe.mjs, systemd timer | Existing adapter, public Dhan list. 224 stocks. Deploy: install timer, set GC_DHAN_UNIVERSE_FILE and GC_DHAN_CASH_ONLY=1. Optional: universeInfo in server.js status |
| N2 | Turn off HostBRR tunnel | done | Kira only | gravity-chart-tunnel.service | Stopped and disabled 2026-12-30 with user's okay; unit file kept. Both Mac tunnels stay on |
| N3 | Remove Kronos | done (code) | up/kronos, merged | server.js, chart.js, studies, docs | Deleted. Server leftovers, all inactive, need approval: gravity-kronos.service and /srv/gravity-kronos (HostBRR); kronos-forecast.service, /home/hermes/projects/kronos, /srv/gravity-kronos, /opt/kronos-plan (Kira) |
| N4 | Holidays list in app | done (code) | up/holidays, merged | holidays.js, nse-session.js, nse-hours.js, feed-status.js, main.js, panels.js | Panel in Panels menu. NSE official; CME secondary copies, 2027 provisional. F&O close dated: 15:40 from 2026-08-03, 15:45 from 2026-12-07 |
| N5 | Alerts with sound | done (code) | up/alerts, merged | data/alerts.js, ui/alerts.js, ui/sound.js, main.js | In browser only. Audible output and OS notifications not checked |

## Verification, 2026-12-30
- Gravity `npm test`: 858 of 858 pass. Browser smoke: 10 of 10. Holidays, open interest and Nifty hours checked in a browser with mock prices.
- NSE Quant: 66 of 66 tests, clean build, no type errors.
- Not checked: live data, audible sound, OS notifications.

## Known, not fixed
- Older builds fail to start if a layout was saved with the Alerts panel open (matters for rollback).
- Fixed 2026-12-31: damaged recordings marked finished, failed resyncs not retried, last CME bar dropped on load.

## Deployed to Kira, 2026-12-31 13:21 IST (cycle 2, commit 7d7c68d)
- Approved by the owner. One restart of `gravity-chart.service`. HostBRR and GitHub untouched; packages and unit files unchanged.
- Backup: `/home/hermes/backups/gravity-chart-20261231-predeploy` (`app.tgz`, unit files, and `gravity.db`, 6 GB, integrity checked).
- Checked live: NQ and GC candles, order book (no mismatches), Level 3 events and sweep, stacking, pulling and absorption alerts in a browser, no browser or service errors. Iceberg, large-order and strong-level alerts had no event to show in a quiet hour.
- Level 3 events now persist in the new `server/data/mbo.db`.
- Roll back: close the Alerts panel, restore `app.tgz`, restart. The databases can stay.
- 2026-12-31, later: page files only, no restart (commit 8e53450). Sweep labels no longer overlap; the order book marks window matches the app.
- 2027-01-01: one Indicators window with categories replaces the two old ones (built by Devin, reviewed and finished here). On Kira as page files only, no restart (commit c13fbac). Roll back: restore `gravity-chart-web-20270101.tgz`.
- The New York live check of 2026-12-31 was cut off before giving results; iceberg, large-order and strong-level alerts are still unseen live.

## Deployed to Kira, 2026-12-30 17:11 IST
- One restart of `gravity-chart.service`. HostBRR, the tunnel, SSH settings and Kronos leftovers untouched.
- Backup: `/home/hermes/backups/gravity-chart-20261230-predeploy` (code, small data files, unit files; not the 6 GB database, whose layout did not change).
- Added `40-fno-list.conf` drop-in and the enabled `gravity-fno-universe.timer`.
- Roll back: close the Alerts panel, restore `app.tgz`, remove `40-fno-list.conf`, daemon-reload, restart.

## Decision, 2026-12-30
- User: send nothing to HostBRR. No relay from Kira and no HostBRR deploy, so its 15:30-15:45 Nifty capture gap stays until they say otherwise.

---

# Cycle 2: gap list (audit of 2026-12-30)

Status: **approved by the owner on 2026-12-30**, all batches. X1 to X5 stay excluded. Nothing is pushed, deployed or restarted without a separate yes.

### Audit coverage
- Reference app: read end to end on 2026-12-30 in five passes: all 296 guide pages, chart, ladder, options, replay, layouts, editor, news, screener, markets and settings pages. Free plan only, so paid order-by-order marks and tape mode were read from the guide, not seen working. Findings are the P rows; raw notes stay outside Git.
- Order-by-order research: done, M rows. Indicator audit: done, I rows.
- Owner approved the list on 2026-12-30.

### Progress, 2026-12-31
All seven batches are built on `c2/takeover`, except the rows under "Not built". Helpers' work was ported by patch from the private snapshot repo; its branches are never merged here.
Checked: full `npm test` (2,089 pass), the browser smoke test, and recordings of 2026-12-30 (NQ 21.1 hours, GC 20.7 hours).
- 467,633 recorded trades: candles, volume, buy/sell split, footprint rows, profiles and cumulative delta equal an independent count on five intervals.
- Damaged, missing and restarted recordings: no trade lost or doubled after recovery (37,049 trades).
- Level 3 alerts reach the browser from the real server. Before 2026-12-31 the server refused the request, so none would have arrived.
- Volatility formulas equal an independent calculation; closed candles do not change afterwards.

- Theme audit, 2026-12-31: panels, area chart, drawing tags, options profile, Buy/Sell Ratio, Large Prints, Initial Balance, Previous Session and watchlist flags used fixed colours in some of the ten themes. All now follow the theme; a test refuses fixed colours in indicator files. Viewed in a browser: dark, pine-studio and warm-linen.

Not checked: a live session, sessions on other days, NSE thresholds, audible sound, OS notifications, frame times on a full day, tape and heatmap cells against the raw files.

Known and left: a 2-hour candle whose first hour was never recorded still counts as a full opening. Where two orders average to almost the same price, rounding decides whether they join (GC, about 9 of 1,269 large trades).

| Rows | State |
|---|---|
| I1 to I13, I15 to I19 | built |
| M1 to M3, M5 to M13 | built. Level 3 alerts are off until switched on |
| M4 stop runs | built, still off. Full day of 2026-12-30: NQ 110 runs against 0.05 by chance, 66% start at a new five-minute extreme against 4% of all orders; GC 5 runs. Promising, but one day only. The owner decides when to switch it on |
| M11 strong levels | now 8 orders instead of 20, which marked nothing on NQ mornings and once on a full GC day. GC with 8: 268 marks in 20.7 hours |
| P1 to P28, P30, P31, P33, P35 to P42, P44 to P50 | built |
| P25 options | 31 indicators and the finder are built. They need a chain source: `GC_OPT_FETCH=1` turns on delayed CBOE data, off by default |
| P29 status bar | built without settlement close and back-adjust |

### Not built
- P29: settlement close and back-adjust. The feed has no settlement prices.
- P32, P43: calendar and earnings accept a local import only. No free live source was found.
- P34: no posting to chat apps, only share and copy.
- I14: not finished. Cloud V1, V2 and T5 start VWAP at the first loaded bar and use their own imbalance rule. Correcting that changes signals, so the owner decides. MomenTrade is not checked against recorded sessions.

"Reference app" is the charting site the owner asked us to match. Site notes stay outside Git. We rebuild behaviour with original code, names and artwork.

Reuse: **port** = an earlier unmerged build exists and needs moving to the current code. **new** = write it. **extend** = add to something already here.
Feed: **L3** = CME NQ/GC order-by-order. **L2** = NSE futures and stocks, sizes per price only. **any** = bars or trades.

## P: parity with the reference app

### Already matched
99 drawing tools (the reference guide's list compared by name, one for one; behaviour not compared); candle, hollow, Heikin Ashi, bar, line, area, footprint and heatmap charts; TPO; session, visible-range and delta profiles; watchlist, order book with DOM ladder, tape, objects, alerts with sound; light and dark themes. Matching counts do not prove identical behaviour.

### Gaps
| ID | Gap | Feed | Reuse | Main files |
|---|---|---|---|---|
| P1 | Chart types: volume candles, columns, high-low, line with markers, step line, HLC area, baseline, hide bars; TPO as a chart type | any | new | chart.js, main.js |
| P2 | Intervals: 15 s and other second steps, 45 m, 90 m, 6/8/12 h, 3 D, week, month and longer, custom | any | extend | util.js, queries.js |
| P3 | Range bars and tick bars (1/10/100/1000 and custom), tape mode | any with trades | new | new server module, hub.js |
| P4 | Non-time charts: line break, Kagi, point and figure | any | new | new chart modules |
| P5 | Layouts up to 16 charts, painted grid picker, sync for symbol, interval and time (crosshair sync exists) | any | extend | main.js |
| P6 | Layout manager: open tabs, search, duplicate, pin, favourites, export and import. Also saved chart templates | any | extend | main.js, new ui module |
| P7 | Command search (Cmd+K): symbols, indicators, tools, settings, layouts; editable shortcuts | any | new | new ui module |
| P8 | Panels menu with pin to top bar, side-by-side and resizable panels | any | extend | panels.js |
| P9 | Bar replay: pick a start bar, jump to a date, first available, position slider, step back and forward, play, speed, data resolution, exit. Practice buy and sell with a separate replay balance. In sync with book, tape and indicators | any; book replay L3 | port | w4 replay.js, hub.js |
| P10 | Footprint panel for the selected bar | any with trades | port | w4 footprint-panel.js |
| P11 | Stats panel: market (trades per second, depth and flow gauges), 24 h buy and sell volume in 30-minute steps, 24 h near-price depth in 30-minute steps | any | port | w4 stats.js, market-stats.js |
| P12 | Events panel and chart marks: economic releases, expiries, auctions | any | port | w4 events.js |
| P13 | News panel with topics and optional chart marks | any | port | w4 news.js |
| P14 | Journal: notes made on charts, by day, week and month | any | port | w4 journal.js |
| P15 | Screener for the symbols we carry (F&O stocks, futures): popular, gainers, losers, search, filters, column sets, change over 1 week, 1 month, 3 months, expiry; list, small-chart and tile views | any | port | w4 scanner.js |
| P16 | Script editor for custom indicators, run in a sandbox: file list, templates, console, search, settings. Also a line-by-line speed report and warnings for code that runs but computes wrongly | any | port | w4 editor.js |
| P17 | Market sessions strip and pop-up: New York, London, Tokyo, CME, with open or closed state and countdown | any | port | w4 sessions.js |
| P18 | DOM ladder: chosen and ordered columns, presets, per-row or cumulative delta, recent trades, session volume with POC and value area, grouping, density, scroll lock. Also paired or split buys and sells, reload marks, big-lot highlight, traded-imbalance and big-volume marks, single prints at session extremes, full-session outline, re-anchor the profile from now, fading recent trades, heat themes with sensitivity, colours for every element | L2, L3 | extend | panels.js to new dom module |
| P19 | Tape: size floor, group by time, big-print emphasis, millisecond clock. Also several symbols in one tape and optional sounds | any | extend | panels.js |
| P20 | Heatmap: threshold and ceiling handles, Low/Med/High, one-tone and two-tone themes, bead style, values, magnifier, latest-book profile and cross-section, size histogram behind the handles, typed limits, saved templates | L2, L3 | extend | heatmap.js, studies.js |
| P21 | Footprint: column mode with presets, cluster and ladder modes, second metric, big trades only, stacked and naked imbalances, unfinished auctions, stats rows, hover inspector, candle position. Also diagonal or same-price imbalance rule, ratio, minimum volume, skip empty prices, cell filters (highlight or show only), highest and lowest row boxes, naked levels with a limit and price-scale tags, stepped shading, colour scale by bar, session or screen, a hold-key zoom lens, and a cluster search that marks cells matching set rules | any with trades | extend | orderflow.js, studies.js |
| P22 | TPO: week and month profiles, joined sessions, custom sessions, trading-hour presets, tails, prior-session levels, volume profile beside it. Also fitted or fixed row size, value area by letters or volume, developing POC and value area, peaks and valleys, initial balance length and extension levels, opening and closing range, one-time framing, range extension, day type and open type labels, statistics box, naked levels with a limit, merge, split and expand by right-click. Compare with what Gravity already draws first | any | extend | market-profile.js |
| P23 | Watchlist: several lists, sections, flags, notes, column picker with drag order and resizing, sort, filter, grouping (section, asset type, venue, market type, sector), summary row, quick-access bar, symbol details on click, import and export | any | extend | watchlist.js |
| P24 | Alerts: indicator and drawing alerts, expiry, webhook, history, plain-words entry, suggested levels, percent move over a number of bars, alert line hidden or shown. Also a choice of sounds with volume, pause, search, bulk delete, a check on touch or on bar close, and a separate sound for paper fills | any | extend | alerts.js |
| P25 | Options suite plus 31 indicators. Chain: calls, puts or both, expiry strip, expected move. Strategy finder by expected price move. Levels: volume, open interest and gamma grid by strike and expiry. Volatility: at-the-money, 25-delta skew, IV rank, smile, term curve. Flow: net premium, top contracts, unusual, sweeps, latest prints. NQ and GC use delayed index and ETF chains as stand-ins, and must say so. GEX sign by estimated dealer flow or by open interest, always labelled, with the fallback share shown. Heatmap of exposure by strike over time, exposure curve at other prices, named strongest strikes, flow by strike and by expiry, surface table, volatility table, expected move. Dealer flow needs option trades with a buy or sell side; without them only the open-interest method is offered | delayed options | port | gravity-options branch |
| P26 | Paper trading: ticket with market, limit, stop limit, stop market, take limit, take market and scale orders; quick sizes, stop and target, reduce only, time in force, buy at bid, sell at ask; chart orders, positions, history, portfolio. Safety settings: ask before sending, largest order, daily agent limit, slippage cap. Size from risk and stop distance, optional quick-trade bar on the chart, chart picture and note kept with each trade. No live orders. Set fees, slippage and starting balance; show win rate, profit factor and drawdown; only one tab may place orders | any | port | w5 paper branch |
| P27 | Indicator browser: preview, favourites, new and popular tabs, plain-words search, templates | any | extend | main.js, new ui module |
| P28 | Eight or more colour themes, custom and saved themes, per-chart colours | any | extend | theme.js, app.css |
| P29 | Status bar: date ranges, go to date, settlement or last-trade close, back-adjust, ETH/RTH, undo and redo buttons, latency | any | extend | main.js |
| P30 | Context menu: grid modes, copy price, alert here, add to watchlist, remove tools with counts | any | extend | main.js |
| P31 | Drawings: sync scope (chart, layout, all layouts), weak and strong magnet, quick style bar, order in front or behind, copy between charts, stay in drawing mode, tool search by name. Existing behaviour to be compared first. Also hold and draw a stroke to get a clean line or box, Shift for 45 degrees and squares, named drawing sets, folders, reverse a position tool, stats in ticks | any | extend | drawings/ |
| P32 | Calendar and world pages: economy, earnings, dividends, IPOs, country data | external | new | needs a free data source |
| P33 | Market heatmap (tiles) for F&O stocks: grouped by sector or not, sized by a chosen measure, coloured by change over 1 day, 1 week, 1 month or year to date | L2 quotes | new | new ui module |
| P35 | Strategy tester: a script places simulated orders on past bars, with starting equity, sizing, commission and slippage; trade marks, results and strategy alerts | any | new | with P16 |
| P36 | Order book delta tab: size added or removed per price over a chosen time, with history for one price | L2, L3 | new | dom module, server |
| P37 | Compare symbols on one chart, percent scale | any | new | chart.js |
| P38 | Symbol page: key statistics, sessions, contract details for the symbols we carry | any | new | new ui module |
| P39 | Chart settings in tabs: appearance, scales and spacing, trading hours, on screen, trading, indicators; search and reset. Also price scale as percent or indexed to 100, inverted, on the left, price zoom tied to time, and a light mode for slow computers | any | extend | main.js |
| P40 | List of orders placed by agents, inside limits or confirmed by the owner. Paper only | any | new | with P26 |
| P41 | Market overview page: most active, gainers and losers, futures by sector, for the symbols we carry | L2 quotes | new | with P15, P33 |
| P42 | Objects panel: symbols, feeds with their age, indicators and drawings in one list, with search and show or hide | any | extend | new ui module |
| P43 | Earnings panel: week strip, list or month view, this chart or all, actual result, typical move | external | new | with P32; needs a free data source |
| P44 | Formula charts typed in the symbol search: ratio, spread, sum or product of two or more symbols | any | new | hub.js, queries.js |
| P45 | Time-axis menu: session break lines, extended-hours shading, coloured session bands, event marks; hide weekends; keep the time range when the interval changes; 12-hour clock; "closed, reopens in" note by the last candle | any | new | chart.js, main.js |
| P46 | Any indicator on a higher timeframe than the chart, drawn without repainting closed bars | any | new | chart/indicators.js, main.js |
| P47 | Indicator handling: merge or move panes by dragging, copy indicators to other charts, draw profiles behind candles, a status on the legend row that says why nothing shows, a short how-to-use guide for each. Also show one indicator alone in a grid cell | any | extend | legend.js, main.js |
| P48 | Contract name and next roll date beside a continuous future; clean look for several charts; read-only link to a layout; screenshot options | any | extend | main.js |
| P49 | Order flow scanner for the watchlist, updated about every second: 5-minute delta, slope of cumulative delta, stacked imbalances, big prints, volume against the same time yesterday, pace; sort and filter | any with trades | new | with P15; server |
| P50 | Price-axis labels and lines, each off, label, line or both: last price, previous close, high and low, bid and ask, bar countdown (countdown exists) | any | extend | chart.js, main.js |
| P34 | Chat-app posts of charts and alerts | external | new | separate service; overlaps the live alert bots |

### Not possible or not advised (please confirm)
| ID | Item | Why |
|---|---|---|
| X1 | Crypto: liquidations, funding, dominance, exchange-by-exchange books, memecoins, wallets | No crypto feed |
| X2 | Prediction markets, US stock and ETF pages, screeners, comparisons and fundamentals, insider and congress feeds | No feed; paid or licensed data |
| X3 | Live broker orders from the chart | Real-money risk; paper trading only |
| X4 | Accounts, plans, referrals, community chat, live streams, mobile and desktop apps, voice control | Product features for a public service, not a private chart |
| X5 | NSE stock data on Kira | Owner's earlier decision: no HostBRR link |

## M: order-by-order (MBO) tools

Checked on Kira's own recordings, read only. Every trade carries both the resting order ID and the aggressor order ID (NQ 1,258 of 1,258; GC 1,986 of 1,986). That makes icebergs and sweeps measurable. In that sample, one resting order traded more than it ever showed 5 times on NQ in 12 minutes and 41 times on GC in 27 minutes. Small sample; thresholds need tuning on full sessions.

| ID | Tool | Rule | L3 (NQ, GC) | L2 (NSE) |
|---|---|---|---|---|
| M1 | Event engine: one server module feeding all rows below, saving compact events so history survives a restart | Order life by ID: added, resized, traded, pulled | yes | off |
| M2 | Iceberg tracker. Each mark shows refills, shown size, estimated hidden size and a confidence from 0 to 1, with a minimum-confidence setting (start at 0.7). On the chart: off, line, line with count, or dots; optional badge on the price axis | Same resting order trades more than it displayed. "Confirmed" by ID; "likely" for quick refills at one price | confirmed and likely | "possible reload" only, labelled estimate |
| M3 | Sweep detector | One aggressor ID fills across several prices within a short window | exact | estimate from bursts |
| M4 | Stop-run tracker | Bursts of aggressors whose IDs are older than the current flow, or were never in the book | estimate, labelled; must pass validation or stay off | off |
| M5 | Queue view. Also order blocks per price: one block per resting order, coloured by size or age, with a cap on blocks shown | Orders in line at each price, sizes and age; volume ahead for a paper order. Cancels ahead are read from IDs | yes | order count off |
| M6 | Size-filtered depth and heatmap | Count only orders between a minimum and maximum size | yes | off |
| M7 | Liquidity tracker | Bid and ask depth weighted by distance from price, with imbalance line | yes, with size filter | yes, without size filter |
| M8 | Pulling and stacking | Size added or cancelled per price over 1, 5 or 30 s, with trades removed first | exact | estimate from size changes |
| M9 | Absorption zones | Heavy one-sided volume, little price movement, resting size holds or refills | yes | trades and size only |
| M10 | Large-order tracker | Large orders appearing, moving or being pulled | yes | large levels only |
| M11 | Strong levels. Starting values: 8 orders (was 20), oldest at least 60 s, held 30 s, three times the usual size, three marks a side | Many orders resting for a long time at one price, marked on DOM and axis | yes | off |
| M12 | Big trades by true order | Join fills by aggressor ID; split iceberg fills from ordinary ones | yes | unchanged |
| M13 | Alerts on M2, M3, M8, M9, M10 | Uses the current alert and sound system | yes | where the row is on |

Fallback rule: a symbol without the data shows the control disabled with a one-line reason. An index (price only) shows every M row disabled. Estimates always say "estimate".

Limits: past MBO events exist only where raw recordings remain. A probe gap or reconnect clears order ages. Exact queue position for real orders needs broker order IDs, which Gravity does not have.

Sources: ATAS MBO indicators <https://help.atas.net/en/support/solutions/articles/72000660331-mbo-indicators-icebergs-stops-sweeps>; Bookmap stops and icebergs <https://bookmap.com/knowledgebase/docs/Addons-Stops-And-Icebergs-On-Chart-Indicator>, sub-chart <https://bookmap.com/knowledgebase/docs/Addons-SIT>, liquidity tracker <https://bookmap.com/knowledgebase/docs/Addons-LT-Pro>; Quantower DOM Surface <https://help.quantower.com/quantower/analytics-panels/dom-surface>, Power Trades <https://help.quantower.com/quantower/analytics-panels/chart/power-trades>; Sierra Chart pulling and stacking <https://www.sierrachart.com/SupportBoard.php?ThreadID=50013>; CME MBO <https://www.cmegroup.com/education/market-by-order-mbo.html>. No vendor publishes its exact detection rule, so ours are our own.

## I: existing indicators

All 76 registered indicators were run on synthetic bars: no crash on empty, single-bar or no-flow data, and none repaints closed bars (Ichimoku's lagging line moves by design). Options and external-data indicators returned no output without their feeds, so their maths was not exercised.

### Bugs
| ID | Bug | Evidence |
|---|---|---|
| I1 | MA Ribbon set to HMA draws an SMA | HMA 50 and SMA 50 both read 27879.49; true HMA is 27897.99. `movingAverage()` has no HMA case |
| I2 | Key Levels lose the regular open on 1 h bars, and the open and initial balance on 2 h bars; 1 h initial balance also differs from 5 m | Same data, four timeframes. It only accepts a bar starting exactly at the open |
| I3 | VWAP, Key Levels and Previous Session are wrong, without warning, when loaded history starts mid-session | VWAP 27996.59 instead of 28012.56; previous high 28004.50 instead of 28044.25. Pivots on "Chart bars" share the method |
| I4 | Imbalance Count and the footprint use different rules | A price with no opposing trades counts as an imbalance on the footprint but not in the indicator |
| I5 | Initial Balance is blank on 2 h bars and wrong on 1 h | Same cause as I2. Compute from 1-minute bars |
| I6 | Big Trades calls any same-price fills within 100 ms "icebergs" | Rename; use order IDs through M12 |
| I7 | Volume Bubbles absolute thresholds start at 5,000 contracts a bar, too high for NQ and GC intraday | Scale per symbol |

### Refinements
| ID | Work |
|---|---|
| I8 | Theme: indicators hold 58 fixed colours and almost never read the theme. Move defaults to theme colours; SMA and EMA default to plain "red". Saved custom colours stay untouched |
| I9 | 20 indicators have no colour setting (TPO, profiles, options, delta %, session delta, MomenTrade and others) |
| I10 | One settings layout for all: Inputs, Style, Visibility, with reset, save as default and templates |
| I11 | Same look for legends, panes, tables, labels, tooltips and empty or disabled states |
| I12 | Missing basics: VWAP by quarter, year, week-to-date and custom hours; previous VWAP; RSI divergence; Donchian and Keltner alerts |
| I13 | Speed: Cloud V1 takes 107 ms and Cloud T5 70 ms on 6,000 bars. Recalculate only the newest bar |
| I14 | Options indicators and MomenTrade: check maths against recorded chains and sessions |

### New indicators, any feed
| ID | Group |
|---|---|
| I15 | Volatility: Yang-Zhang, Garman-Klass, Parkinson, Rogers-Satchell, EWMA, choppiness, average daily range |
| I16 | Trend and momentum: Alligator, Gator, chandelier exit, MA cross, trend alignment, timeframe matrix, volume zone oscillator, sinewave, higher-timeframe stochastic |
| I17 | Structure: liquidity sweeps, session sweeps, fair value gaps, gap fill, breakout and retest, structure shift, ranges, candle and chart patterns, floor pivots, naked levels |
| I18 | Order flow: absorption, CVD divergence, delta bubbles, max-delta momentum, liquidity imbalance, order flow signals, flow VWAP, profile-level and footprint alerts, day type, sliding profile |
| I19 | Statistics: correlation, cointegration spread, Hurst, autocorrelation, change-point, R-squared fit, Sharpe, Kelly, risk of ruin, volume by hour |

## Proposed order
Check before building anything that sends chart data to an outside AI model: the reference guide says CME's licence forbids that for CME data. Not verified with CME.

Each batch: separate worktrees, one owner per shared core file (`chart.js`, `main.js`, `panels.js`, `chart/indicators.js`, `server.js`, `index.html`, `app.css`), `npm test` and a browser check, then a short status report.

| Batch | Contents | Why here |
|---|---|---|
| 1 | I1 to I7, I8 to I11 | Wrong numbers first; settles the look before anything new is built |
| 2 | M1, M2, M3, M8, M12, P18 | Your feed's real advantage |
| 3 | M4 to M7, M9 to M11, M13, P19, P20, P21, P36 | Rest of the order flow tools |
| 4 | P1, P2, P3, P5 to P8, P27 to P31, P37, P39, P42, P44 to P48, P50 | Chart types, intervals, layouts, search |
| 5 | P9 to P17, P22 to P24, P26, P35, P40, P49 | Panels and paper trading, mostly ports |
| 6 | P25, I12 to I19, P4 | Options suite and new indicators |
| 7 | P32 to P34, P38, P41, P43 | Needs outside data or a separate service |

`gravity-chart-engine.ts` belongs to NSE Quant and is not part of this cycle.

## Not covered by this audit
- Paid parts of the reference app (its order-by-order marks, tape mode, larger limits) are locked on the owner's free plan. Every locked order-by-order setting was viewed and its guide text read, but the marks were never seen running. Seeing them needs a paid plan, which only the owner can buy.
- All 296 guide pages were fetched. The chart, order flow, options, drawing, heatmap, order book, paper trading, watchlist and layout pages were read through. A few passages were withheld by the browser tool, and some help pages were read without their opening lines on the later pass. Account, billing, phone-app and crypto-only pages were only checked by their opening section.
- The live-stream form refuses CME symbols, so its setup form was read from the guide. Live streams are in the suggested exclusions.
- Its indicators were listed from the catalogue, not added one by one, because adding them would change the owner's saved chart.
- Custom Sun and Cloud indicators and MomenTrade were tested for crashes and repainting; their logic was not reviewed line by line.
- Drawing tools were compared by name, not by behaviour. No visual check of each indicator in a browser yet.
