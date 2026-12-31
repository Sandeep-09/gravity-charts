# Gravity Chart indicators

Our own indicator library for Gravity Chart: plain ES modules, pure functions, no DOM, no dependencies.
They run in the browser and in Node.js 24+. The interface is the one in `CONTRACT.md` ("Indicator module interface").
The code is written independently using standard TA maths. The registry contains 62 library studies;
the chart host also exposes its existing built-in order-flow surfaces. Numerical or visual parity
with another app is established only by a matched-data comparison, not by the presence of an entry.

```js
import { INDICATORS, defaultInputs } from "./indicators/index.js";
const res = INDICATORS.rsi.compute({ bars, inputs: { period: 21 }, tick: 0.25, symbol: "NQZ6" });
```

`compute` merges the inputs you pass over the defaults, coerces types, clamps numbers to `min`/`max` and
replaces unknown `select` values with the default. You can pass a partial `inputs` object, or none.
`defaultInputs(id)` returns the full default set, for example to fill a settings form.

## Layout

| File | Contents |
|---|---|
| `index.js` | `INDICATORS` registry (62 entries), `resolveInputs`, `defaultInputs` |
| `lib/math.js` | `sma ema rma wma vwma stdev sum highest lowest highestBars lowestBars trueRange atr hullMa movingAverage shiftBack crossover crossunder source`. `movingAverage` throws on an unknown type |
| `lib/session.js` | CME session calendar (America/New_York, 18:00 ET roll, DST rule built in): `tradingDay periodId periodEnd nyOffset barInterval` |
| `lib/coverage.js` | Which sessions, weeks and months the loaded bars fully cover: `anchoredPeriods priorPeriods fillWindow sessionHistory` |
| `lib/color.js`, `lib/format.js`, `lib/common.js` | `alpha()` (rgba at N% opacity), number formatting, shared input/level/smoothing blocks |
| `moving-averages.js` | SMA, EMA, WMA, HMA, VWMA |
| `bands.js` | Bollinger Bands, Keltner Channels, Donchian Channels |
| `oscillators.js` | RSI, Stochastic RSI, Stochastic, Williams %R, CCI, MFI, Momentum, ROC, Awesome Oscillator, Aroon, MACD |
| `volume.js` | Volume, OBV, ADL, Chaikin Money Flow |
| `trend.js` | ATR, ADX, Parabolic SAR, Supertrend, Ichimoku Cloud |
| `structure.js` | Zig Zag, Pivot Points Standard |
| `orderflow.js` | Cumulative Volume Delta, Volume Delta, VWAP, Bar Statistics |
| `trades.js` | Big Trades (`mergeBigTrades`, the MotiveWave AggregateFilter rules), Volume Bubbles |
| `test/` | `node --test web/src/indicators/test/*.test.mjs` (142 tests) |

## Warm-up and NaN rules

- Window functions (SMA, WMA, stdev, highest, ...) are `NaN` until the window is full, and `NaN` whenever the window holds a `NaN`.
- EMA and RMA are seeded with the SMA of their first `p` valid values. Before that they are `NaN`.
- RSI, ATR, ADX and Keltner's ATR all use Wilder's RMA.
- The true range of bar 0 is `high - low`, as in TradingView's `ta.tr(true)`.
- Parabolic SAR and Supertrend reproduce the step order of TradingView's `ta.sar` and `ta.supertrend`.

## Result format: additions to the contract

The web renderer needs to know about these. All of them are optional fields, and a renderer that ignores them still draws something sensible.

| Where | Field | Meaning |
|---|---|---|
| plot | `smooth` | draw as a spline (the reference's "Smooth" input) |
| plot | `priceLabel: false` | no last-value tag on the price axis |
| plot | `visible: false` | an anchor series for a fill. Do not stroke it and leave it out of the legend (Supertrend `trend`/`body`). |
| plot | `breaks: [i...]` | a new segment starts at bar `i`; do not join `i-1` to `i` (VWAP and CVD session resets) |
| plot | `widths: Float64Array` | dot size per bar (PSAR: the first dot of a new trend is bigger) |
| plot | `type: "candles"` + `open/high/low/close` | CVD candles. `values` is the close. |
| plot | `ext`, `extColors` | values for the bars after the last bar, one bar interval apart (Ichimoku projected cloud, 25 bars) |
| fill | `from`/`to` as a **number** | a constant level, used for the overbought/oversold zone |
| fill | `colors`, `extColors` | fill colour per bar (ADX DI cloud, Supertrend, Ichimoku cloud) |
| level | `style: "dotted"` | the middle line of oscillators. Other levels are dashed. |
| shape | `t` | the event time. `i` is always set; Big Trades also sets `atTime` when "Position = Trade time". |
| shape | `kind: "line"` + `i2`, `t2`, `price2`, `width`, `dash`, `extend` | segments (Zig Zag legs, pivot levels; `t2` can lie beyond the last bar) |
| shape | `kind: "label"` + `position` (`above`/`below`/`left`/`right`/`center`), `background` | text marks |
| shape | `kind: "circle"`/`"square"` + `size` (**diameter in CSS px**), `stroke`, `strokeWidth`, `text`, `textColor`, `textSize`, `tooltip`, `glow` | bubbles |
| shape | `kind: "triangle-up"`/`"triangle-down"` | Ichimoku cloud breakouts (off by default) |
| result | `rows`, `display` (definition has `display: "table"`) | Bar Statistics per-bar table rows |
| result | `table: {position, rows}` | Volume Bubbles readout for the last bar |
| select input | `optionLabels: {value: text}` | text to show for an option whose stored value must stay unchanged |
| definition | `titleInputs` | input names to show in the legend title, e.g. `RSI (14, close)` |

## Colours, reasons and alert conditions

- **Colours.** Every default is a theme role (`line1`, `up`, ... in the tables below; see `../chart/INDICATOR-UI.md`). `tone.js` has `colorList([role, label], ...)` for a named `colors` input and `fade(color, pct)`, which works on a role as well as on a real colour.
- **No volume.** `availability.js` answers with a `reason` when the loaded candles have no volume, or no trade sides, at all.
- **Alert conditions.** A definition may have `alerts: [{ id, label, when(result, bars, i) }]` (Keltner and Donchian do). `when` says whether the condition became true on candle `i`. Ask about closed candles only. Nothing evaluates them yet.

## Deviations from the reference

- **Calculation timeframe.** Standard price, trend, momentum and volume studies can group chart bars into 1m, 5m, 15m, 30m or 1h intervals. Use a multiple of the chart interval. Closed values are held until the next higher candle closes. Turning off Wait for timeframe close also displays the developing value on the latest bar.
- **`source`** offers `hl2`, `hlc3` and `ohlc4` in addition to the reference's close/open/high/low.
- **CME units.** Our data is CME, so volumes are contract counts. The reference's USD/Coin `currency`/`units` inputs are dropped from Volume and Bar Statistics. The absolute thresholds in Volume Bubbles are in 1K-contract steps; see Volume Bubbles below for the automatic default.
- **Sessions.** Every "day" anchor uses the CME trading day: 18:00 ET to 17:00 ET, named by its closing date. This applies to the Pivot Points daily periods, the CVD reset in Bar Statistics (default `Session`; the reference's `UTC day` is kept as an option) and VWAP distance. Weeks start at Sunday 18:00 ET.
- **Pivot Points** can use the loaded chart bars or recorded daily candles. Daily history supplies prior-period OHLC and the current period open even when the intraday chart starts mid-session. Periods outside the captured history have no ladder.
- **Zig Zag pivots** need to be strictly beyond the `depth/2` bars to their left and at least equal to the bars to their right. Label decimals come from the symbol's tick, not from the price magnitude.
- **Big Trades** merge fills with the MotiveWave AggregateFilter rules from the contract. Two additional settings group consecutive same-side, same-price fills within 1 ms or 1000 ms of the first fill, independently of order ID. Rule 1: same non-zero aggressor id. Rule 2: same side and price within `iceberg_ms` (default 100) of the group's first member. Rule 3: `min_size`. Sizes and prices use float32, as MotiveWave does. The default `combine` value is stored as "One order + icebergs" and shown as "One order + same-price fills" (`optionLabels`); it means the full MotiveWave rules. Same-price fills are not proof of an iceberg. A trade's time, side and id come from its last fill, and the trade is assigned to the bar that contains that time. Bubble diameter, the per-candle cap, the labels and the looks follow the reference. The reference only seeds 2 hours of tape; here the history is limited only by whatever `ctx.trades` holds.
- **Volume Bubbles** build each bar's buckets from `ctx.trades`. A bar the tape does not cover, or covers only in part, uses `bar.fp` if it is present. In absolute mode a floor of -1 (the default) is automatic: the larger of a quantile (90/97/99%) and a multiple (1.5/2.5/4) of the median volume of up to 200 earlier bars. It needs 20 earlier bars. New bars never change a closed bar's floors; loading older history can change the first 200 bars. Any other value, including one saved earlier, is used as entered. A bucket's price is the midpoint of its first and last tick.
- **Footprint Imbalance Count** uses the rule in `../chart/footprint-imbalance.js`, the same function the footprint draws with: volume >= the minimum and >= ratio x the diagonal opposing volume, where a missing or empty opposing row counts as 1. `rowTicks` 0 means the chart's fixed footprint row size when the host passes `footprintRowTicks`, then the symbol default (25 for NIFTY), then 1 tick.
- **Bar Statistics** has no liquidation, open interest, funding or order-book rows, because these feeds do not exist for CME. The reference gates them off on CME too. It adds a **Trades** row (`n`, off by default). The POC row reads `bar.fp`, so it is `NaN` unless bars were loaded with `fp=1` and have recorded flow. Heat grading and themes are passed through as `display` hints for the renderer.
- **Smoothing on RSI/Stochastic/CCI/MFI** is the reference's MA block, including "SMA + Bollinger Bands". It is not offered on Stochastic RSI or Williams %R, matching the reference.
- **Added indicators:**
  - `cvd`: per-bar delta `bv - sv`, accumulated and reset per Session/Week/Month or Continuous. Drawn as candles (`open` = the previous close, `high`/`low` = the max/min of open and close, since bars carry no intrabar CVD path) or as a line.
  - `delta`: a histogram of `bv - sv`.
  - `vwap`: anchored to Session/Week/Month/Quarter/Year, the week to date or custom hours, source hlc3. Optional ±1/2/3 bands of the volume-weighted standard deviation.

## Tests

`node --test web/src/indicators/test/*.test.mjs`

- `helpers.test.mjs`: hand-checked values for the maths helpers, colours, formatting, the session calendar (including DST edges), input resolution and the Big Trades merge rules.
- `known-answers.test.mjs`: 320 bars checked against `fixtures/known-answers.json`.
  - SMA, EMA, RSI, MACD, Bollinger Bands, Stochastic, CCI, OBV, ADX and Ichimoku are checked against the `technicalindicators` npm package.
  - ATR is checked against that package's Wilder WEMA, with bar 0's true range included.
  - PSAR, Supertrend and MFI are checked against transcriptions of TradingView's Pine reference code. The package's own versions of these three use other conventions (PSAR clamps before its reversal test, MFI skips bar 0).
  - To regenerate the fixture, install the package in a scratch folder and run `TI_DIR=<that folder> node test/fixtures/make-known-answers.mjs`. It is not a project dependency.
- `registry.test.mjs`: every entry is well formed and runs on 2,000 synthetic bars without throwing. Every plot, colour and row array has length `bars.length`. Shapes have valid indices. Empty bars and extreme inputs do not throw.
- `behaviour.test.mjs`: hand-built scenarios for CVD session reset, Volume Delta, VWAP and its bands, Big Trades, Volume Bubbles, Bar Statistics, Zig Zag, Pivot Points and the RSI zone and smoothing.
- `perf.test.mjs`: all 36 indicators on 5,000 bars plus a 40,000-print tape in under 200 ms after warm-up. The measured time is about 70 ms warm and 140–390 ms cold, where cold includes JIT.

## Indicators

### Zig Zag — `zigzag`
Structure · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Color | color[] | line1 |  |
| `deviation` | Price Deviation for Reversals (%) | number | 5 | min 0.00001, max 100, step 0.01 |
| `depth` | Pivot Legs | number | 10 | min 2, step 1 |
| `width` | Line Width | number | 1 | min 1, max 10, step 1 |
| `projectPivots` | Calculate Projected Pivots | boolean | true |  |
| `showPrice` | Display Reversal Price | boolean | true |  |
| `showVolume` | Display Cumulative Volume | boolean | true |  |
| `showChange` | Display Reversal Price Change | boolean | true |  |
| `changeMode` | Price Change As | select | Absolute | Absolute / Percent |

Outputs: `shapes`: `line` legs (newest projected leg dashed) and `label` pivots (price, change, leg volume).

### Pivot Points Standard — `pivots`
Structure · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Color | color[] | line2, down, up |  |
| `pivotType` | Type | select | Traditional | Traditional / Fibonacci / Woodie / Classic / DeMark / Camarilla |
| `pivotTimeframe` | Pivots Timeframe | select | Auto | Auto / Daily / Weekly / Monthly / Quarterly / Yearly |
| `pivotsBack` | Number of Pivots Back | number | 15 | min 1, max 40, step 1 |
| `showLabels` | Show Labels | boolean | true |  |
| `showPrices` | Show Prices | boolean | true |  |
| `labelsPosition` | Labels Position | select | Left | Left / Right |
| `width` | Line Width | number | 1 | min 1, max 10, step 1 |
| `showP` | P | boolean | true |  |
| `showTier1` | R1 / S1 | boolean | true |  |
| `showTier2` | R2 / S2 | boolean | true |  |
| `showTier3` | R3 / S3 | boolean | true |  |
| `showTier4` | R4 / S4 | boolean | true |  |
| `showTier5` | R5 / S5 | boolean | true |  |

Outputs: `shapes`: one `line` per level per period (`t`→`t2` = period start→end) plus `label`s.

### Parabolic SAR — `psar`
Trend · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | up, down |  |
| `width` | Width | number | 2 | min 1, max 10, step 1 |
| `start` | Start | number | 0.02 | min 0.001, step 0.001 |
| `increment` | Increment | number | 0.02 | min 0.001, step 0.001 |
| `maxValue` | Max Increment | number | 0.2 | min 0.01, step 0.01 |

Outputs: `psar` (dots).

### Supertrend — `supertrend`
Trend · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | up, down |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `atrPeriod` | ATR Period | number | 10 | min 1, step 1 |
| `factor` | Factor | number | 3 | min 0.01, step 0.01 |
| `fillOpacity` | Trend Fill Opacity | number | 10 | min 0, max 100, step 1 |

Outputs: `up` (line), `down` (line), `trend` (line), `body` (line); fills.

### Ichimoku Cloud — `ichimoku`
Trend · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1, line2, up, down, line4 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `conversionPeriod` | Conversion Period | number | 9 | min 1, step 1 |
| `basePeriod` | Base Period | number | 26 | min 1, step 1 |
| `laggingSpanPeriod` | Lagging Span Period | number | 52 | min 1, step 1 |
| `displacement` | Displacement | number | 26 | min 1, step 1 |
| `cloudOpacity` | Cloud Opacity | number | 16 | min 0, max 100, step 1 |
| `projectCloud` | Projected Cloud | boolean | true |  |
| `showCrosses` | TK Crosses | boolean | true |  |
| `showBreakouts` | Cloud Breakouts | boolean | false |  |

Outputs: `tenkan` (line), `kijun` (line), `spanA` (line), `spanB` (line), `chikou` (line); fills, shapes.

### SMA — `sma`
Moving Averages · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Color | color[] | line2 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `period` | Period | number | 9 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |

Outputs: `sma` (line).

### EMA — `ema`
Moving Averages · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Color | color[] | line1 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `period` | Period | number | 9 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |

Outputs: `ema` (line).

### WMA — `wma`
Moving Averages · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Color | color[] | line5 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `period` | Period | number | 9 | min 1, step 1 |
| `offset` | Offset | number | 0 | min 0, max 500, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |

Outputs: `wma` (line).

### HMA — `hma`
Moving Averages · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Color | color[] | line4 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `period` | Period | number | 9 | min 2, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |

Outputs: `hma` (line).

### VWMA — `vwma`
Moving Averages · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Color | color[] | line3 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `period` | Period | number | 20 | min 1, step 1 |
| `offset` | Offset | number | 0 | min 0, max 500, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |

Outputs: `vwma` (line).

### Bollinger Bands — `bb`
Bands & Channels · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1, line2, line1 |  |
| `width` | Line Width | number | 1 | min 1, max 10, step 1 |
| `period` | Period | number | 20 | min 1, step 1 |
| `stdDev` | Standard Deviation | number | 2 | min 0, step 0.1 |
| `smooth` | Smooth | boolean | false |  |
| `bandOpacity` | Band Opacity | number | 6 | min 0, max 100, step 1 |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |

Outputs: `upper` (line), `basis` (line), `lower` (line); fills.

### Keltner Channels — `keltner`
Bands & Channels · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1, line2, line1 |  |
| `period` | Period | number | 20 | min 1, step 1 |
| `multiplier` | Multiplier | number | 2 | step 0.1 |
| `useEma` | Exponential Basis | boolean | true |  |
| `bandStyle` | Band Style | select | Average True Range | Average True Range / True Range / Range |
| `atrPeriod` | ATR Period | number | 10 | min 1, step 1 |
| `width` | Line Width | number | 1 | min 1, max 10, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `bandOpacity` | Band Opacity | number | 6 | min 0, max 100, step 1 |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |

Outputs: `upper` (line), `basis` (line), `lower` (line); fills.

### Donchian Channels — `donchian`
Bands & Channels · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1, line2, line1 |  |
| `period` | Period | number | 20 | min 1, step 1 |
| `offset` | Offset | number | 0 | min 0, max 500, step 1 |
| `width` | Line Width | number | 1 | min 1, max 10, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `bandOpacity` | Band Opacity | number | 6 | min 0, max 100, step 1 |

Outputs: `upper` (line), `basis` (line), `lower` (line); fills.

### RSI — `rsi`
Momentum · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line4, line2, up, down |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `period` | Period | number | 14 | min 1, step 1 |
| `smooth` | Smooth | boolean | true |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |
| `overbought` | Overbought | number | 70 |  |
| `oversold` | Oversold | number | 30 |  |
| `showZone` | Zone | boolean | true |  |
| `colorExtremes` | Color Extremes | boolean | true |  |
| `smoothingType` | Smoothing | select | None | None / SMA / SMA + Bollinger Bands / EMA / RMA / WMA / VWMA |
| `smoothingLength` | Smoothing Length | number | 14 | min 1, step 1 |
| `bbStdDev` | BB StdDev | number | 2 | min 0, step 0.1 |
| `showDivergence` | Show divergences | boolean | false |  |
| `divergenceSide` | Candles on each side of a turn | number | 5 | min 1, max 50, step 1 |
| `divergenceGap` | Most candles between turns | number | 60 | min 2, max 500, step 1 |

Outputs: `rsi` (line); fills, levels. With divergences on: `bullDivergence` and `bearDivergence` (dashed lines) and a triangle on the candle that confirmed each one. Regular divergences only, between neighbouring turns.

### Stochastic RSI — `stochrsi`
Momentum · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1, line2, up, down |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `kSmoothing` | K | number | 3 | min 1, step 1 |
| `dSmoothing` | D | number | 3 | min 1, step 1 |
| `rsiLength` | RSI Length | number | 14 | min 1, step 1 |
| `stochLength` | Stochastic Length | number | 14 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |
| `overbought` | Overbought | number | 80 |  |
| `oversold` | Oversold | number | 20 |  |
| `showZone` | Zone | boolean | true |  |
| `colorExtremes` | Color Extremes | boolean | true |  |

Outputs: `k` (line), `d` (line); fills, levels.

### Stochastic Oscillator — `stoch`
Momentum · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1, line2, up, down, line4 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `kPeriod` | K Period | number | 14 | min 1, step 1 |
| `kSmoothing` | K Smoothing | number | 1 | min 1, step 1 |
| `dPeriod` | D Period | number | 3 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |
| `overbought` | Overbought | number | 80 |  |
| `oversold` | Oversold | number | 20 |  |
| `showZone` | Zone | boolean | true |  |
| `colorExtremes` | Color Extremes | boolean | true |  |
| `smoothingType` | Smoothing | select | None | None / SMA / SMA + Bollinger Bands / EMA / RMA / WMA / VWMA |
| `smoothingLength` | Smoothing Length | number | 14 | min 1, step 1 |
| `bbStdDev` | BB StdDev | number | 2 | min 0, step 0.1 |

Outputs: `k` (line), `d` (line); fills, levels.

### Williams %R — `williamsr`
Momentum · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line4, up, down |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `length` | Length | number | 14 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |
| `overbought` | Overbought | number | -20 |  |
| `oversold` | Oversold | number | -80 |  |
| `showZone` | Zone | boolean | true |  |
| `colorExtremes` | Color Extremes | boolean | true |  |

Outputs: `wr` (line); fills, levels.

### CCI — `cci`
Momentum · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1, line2, up, down |  |
| `lineWidth` | Line Width | number | 1 | min 1, max 10, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `period` | Period | number | 20 | min 1, step 1 |
| `constant` | Constant | number | 0.015 | min 0.0001, step 0.001 |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |
| `overbought` | Overbought | number | 100 |  |
| `oversold` | Oversold | number | -100 |  |
| `showZone` | Zone | boolean | true |  |
| `colorExtremes` | Color Extremes | boolean | true |  |
| `smoothingType` | Smoothing | select | None | None / SMA / SMA + Bollinger Bands / EMA / RMA / WMA / VWMA |
| `smoothingLength` | Smoothing Length | number | 14 | min 1, step 1 |
| `bbStdDev` | BB StdDev | number | 2 | min 0, step 0.1 |

Outputs: `cci` (line); fills, levels.

### Momentum — `momentum`
Momentum · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `length` | Length | number | 10 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |

Outputs: `mom` (line).

### Rate of Change — `roc`
Momentum · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `length` | Length | number | 9 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |

Outputs: `roc` (line); levels.

### Awesome Oscillator — `ao`
Momentum · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | up, down |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `fastLength` | Fast Length | number | 5 | min 1, step 1 |
| `slowLength` | Slow Length | number | 34 | min 1, step 1 |

Outputs: `ao` (histogram).

### MACD — `macd`
Momentum · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | up, down, line1, line2 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `fastPeriod` | Fast Period | number | 12 | min 1, step 1 |
| `slowPeriod` | Slow Period | number | 26 | min 1, step 1 |
| `signalPeriod` | Signal Period | number | 9 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |

Outputs: `histogram` (histogram), `macd` (line), `signal` (line).

### Aroon — `aroon`
Trend · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | up, down |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `length` | Length | number | 14 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |

Outputs: `up` (line), `down` (line).

### ADX — `adx`
Trend · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line2, up, down |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `period` | Period | number | 14 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `threshold` | Trend Threshold | number | 25 |  |
| `showCloud` | DI Cloud | boolean | true |  |

Outputs: `adx` (line), `plusDi` (line), `minusDi` (line); fills, levels.

### ATR — `atr`
Volatility · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Color | color[] | line2 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `period` | Period | number | 14 | min 1, step 1 |
| `smoothing` | Smoothing | select | RMA | RMA / SMA / EMA / WMA |
| `smooth` | Smooth | boolean | false |  |

Outputs: `atr` (line).

### Volume — `volume`
Volume · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `colors` | Colors | color[] | up, down, line2 |  |
| `showMa` | Show MA | boolean | true |  |
| `maLength` | MA Length | number | 20 | min 1, step 1 |
| `colorByPrevClose` | Color by previous close | boolean | false |  |
| `highlightSpikes` | Highlight Spikes | boolean | true |  |

Outputs: `volume` (histogram), `ma` (line).

### OBV — `obv`
Volume · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1 |  |
| `smooth` | Smooth | boolean | false |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |

Outputs: `obv` (line).

### ADL — `adl`
Volume · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `smooth` | Smooth | boolean | false |  |

Outputs: `adl` (line).

### Chaikin Money Flow — `cmf`
Volume · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1 |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `length` | Length | number | 20 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |

Outputs: `cmf` (line); levels.

### MFI — `mfi`
Volume · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line4, line2, up, down |  |
| `width` | Line Width | number | 1 | min 1, max 10, step 1 |
| `period` | Period | number | 14 | min 1, step 1 |
| `smooth` | Smooth | boolean | false |  |
| `source` | Source | source | close | close / open / high / low / hl2 / hlc3 / ohlc4 |
| `overbought` | Overbought | number | 80 |  |
| `oversold` | Oversold | number | 20 |  |
| `showZone` | Zone | boolean | true |  |
| `colorExtremes` | Color Extremes | boolean | true |  |
| `smoothingType` | Smoothing | select | None | None / SMA / SMA + Bollinger Bands / EMA / RMA / WMA / VWMA |
| `smoothingLength` | Smoothing Length | number | 14 | min 1, step 1 |
| `bbStdDev` | BB StdDev | number | 2 | min 0, step 0.1 |

Outputs: `mfi` (line); fills, levels.

### Cumulative Volume Delta — `cvd`
Order Flow · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | up, down, line1 |  |
| `anchor` | Reset | select | Session | Session / Week / Month / Continuous |
| `style` | Style | select | Candles | Candles / Line |
| `width` | Width | number | 1 | min 1, max 10, step 1 |

Outputs: `cvd` (candles); levels.

### Volume Delta — `delta`
Order Flow · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | up, down |  |
| `width` | Width | number | 1 | min 1, max 10, step 1 |

Outputs: `delta` (histogram); levels.

### VWAP — `vwap`
Order Flow · overlay · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `colors` | Colors | color[] | line1, line3, line2, line6, line8 |  |
| `anchor` | Anchor | select | Session | Session / Week / Month / Quarter / Year / Week to date / Custom hours |
| `source` | Source | source | hlc3 | close / open / high / low / hl2 / hlc3 / ohlc4 |
| `width` | Width | number | 1 | min 1, max 10, step 1 |
| `showPrevious` | Previous period's closing VWAP | boolean | false |  |
| `startHour`, `startMinute` | Start (exchange time) | number | 9, 30 | Custom hours only |
| `endHour`, `endMinute` | End (exchange time) | number | 16, 0 | Custom hours only; an end at or before the start runs past midnight |
| `band1` | Band 1 | boolean | true |  |
| `mult1` | Band 1 Multiplier | number | 1 | min 0, step 0.1 |
| `band2` | Band 2 | boolean | false |  |
| `mult2` | Band 2 Multiplier | number | 2 | min 0, step 0.1 |
| `band3` | Band 3 | boolean | false |  |
| `mult3` | Band 3 Multiplier | number | 3 | min 0, step 0.1 |
| `bandOpacity` | Band Opacity | number | 6 | min 0, max 100, step 1 |

Outputs: `vwap` (line), `upper1` (line), `lower1` (line), `previous` (line, when on); fills.

Week to date is the Week anchor without the earlier weeks. Custom hours use New York time for CME and India time for NSE. The start must fall on the edge of a candle; a candle that runs over the end is left out.

### Bar Statistics — `barstats`
Order Flow · pane · needs bars

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `show_volume` | Volume | boolean | true |  |
| `show_delta` | Delta | boolean | true |  |
| `show_delta_pct` | Delta % | boolean | true |  |
| `show_cvd` | CVD | boolean | true |  |
| `show_buy` | Buy Volume | boolean | false |  |
| `show_sell` | Sell Volume | boolean | false |  |
| `show_buy_pct` | Buy % | boolean | false |  |
| `show_trades` | Trades | boolean | false |  |
| `show_vol_chg` | Volume change % | boolean | false |  |
| `show_rvol` | Relative Volume | boolean | false |  |
| `show_range` | Range % | boolean | false |  |
| `show_vwap_dist` | VWAP distance % | boolean | false |  |
| `show_poc` | POC price | boolean | false |  |
| `cvd_anchor` | CVD anchor | select | Session | Session / UTC day / Continuous |
| `rvol_len` | Relative Volume lookback | number | 20 | min 2, max 200, step 1 |
| `vol_color` | Volume | color | up |  |
| `statsGrading` | Grade heat against | select | Rolling | Rolling / Daily / Weekly / Visible range / Whole chart |
| `statsLabelSide` | Labels side | select | Left | Left / Right |
| `statsTheme` | Theme | select | Candle colors | Candle colors / Teal / Rose / Viridis / Inferno / Blue / Red / Monochrome |

Outputs: `rows` (one per enabled statistic, `values` per bar, `format`, `polarity`, `priority`) and `display` hints.

### Big Trades — `bigtrades`
Order Flow · overlay · needs bars + trades

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `min_size` | Min size | number | 10 | min 1, max 1000000000, step 1 |
| `combine` | Combine fills | select | One order + icebergs (shown as One order + same-price fills) | Off / One order / One order + icebergs / Same price · 1 ms / Same price · 1000 ms |
| `iceberg_ms` | Same-price fills window (ms) | number | 100 | min 0, max 5000, step 10 |
| `max_per_bar` | Biggest per candle | number | 5 | min 1, max 200, step 1 |
| `look` | Look | select | Bubble | Bubble / Soft dot / Ring / Square |
| `bubble_size` | Bubble size | number | 5 | min 1, max 10, step 1 |
| `opacity` | Opacity | number | 30 | min 10, max 80, step 1 |
| `show_size` | Show size | select | Big bubbles | Off / Big bubbles / All |
| `buy_color` | Buy | color | up |  |
| `sell_color` | Sell | color | down |  |
| `position` | Position | select | Candle center | Candle center / Trade time |

Outputs: `shapes`: `circle` (or `square`) per kept trade, `size` = diameter px, `stroke`, `text`, `tooltip`.

### Volume Bubbles — `volumebubbles`
Order Flow · overlay · needs bars + trades

| Input | Label | Type | Default | Range / options |
|---|---|---|---|---|
| `use_absolute` | Use Absolute thresholds (off = Z-Score) | boolean | false |  |
| `lookback` | Lookback (bars) | number | 50 | min 5, max 500, step 5 |
| `z1` | Tier 1 (Low) | number | 2 | min 0, max 6, step 0.1 |
| `z2` | Tier 2 (Mid) | number | 3 | min 0, max 6, step 0.1 |
| `z3` | Tier 3 (High) | number | 4 | min 0, max 6, step 0.1 |
| `a1` | Candle Tier 1 floor (1K contracts, -1 = auto) | number | -1 | min -1, max 100000, step 0.1 |
| `a2` | Candle Tier 2 floor (1K contracts, -1 = auto) | number | -1 | min -1, max 100000, step 0.1 |
| `a3` | Candle Tier 3 floor (1K contracts, -1 = auto) | number | -1 | min -1, max 100000, step 0.1 |
| `bucket_share` | Min Bucket Share of POC | number | 0.6 | min 0, max 1, step 0.05 |
| `min_bucket` | Min Bubble Value (1K contracts, 0 = off) | number | 0 | min 0, max 100000, step 0.5 |
| `max_pills` | Max Bubbles per Candle | number | 2 | min 1, max 20, step 1 |
| `ticks_per_bar` | Ticks Per Bucket | number | 5 | min 1, max 100, step 1 |
| `style` | Bubble Style | select | circle | pill / circle |
| `fill_op` | Fill Opacity | number | 0.55 | min 0, max 1, step 0.05 |
| `font_size` | Base Font Size | number | 11 | min 1, max 30, step 1 |
| `tier_scale` | Tier Size Multiplier | number | 1.6 | min 1, max 3, step 0.1 |
| `use_glow` | Neon Glow (circle) | boolean | false |  |
| `flat_colors` | Flat Buy/Sell Colors (one per side, ignore tiers) | boolean | false |  |
| `show_table` | Show Stats Table | boolean | true |  |
| `buy1` | Buy  Tier 1 (Low) | color | up/55 |  |
| `buy2` | Buy  Tier 2 (Mid) | color | up/78 |  |
| `buy3` | Buy  Tier 3 (High) | color | up |  |
| `sell1` | Sell Tier 1 (Low) | color | down/55 |  |
| `sell2` | Sell Tier 2 (Mid) | color | down/78 |  |
| `sell3` | Sell Tier 3 (High) | color | down |  |

Outputs: `shapes`: `circle` (or pill `label`) per selected bucket of a flagged bar; `table` readout for the last bar.


## Additional studies and source coverage

The additional library entries are MA Ribbon, Cumulative Returns by Session, Key Levels, CVD by
Size, CVD Flow Dominance, Volume Ratio, Order Book Depth, Order Book Pressure, Volatility Index,
CFTC COT Net Position, Open Interest, and Economic Series. Existing chart-owned Session/Visible
Range/Developing/Delta/Book profiles remain authoritative; duplicate implementations are not
registered under new names.

CVD by Size uses captured classified tape, with gaps before the first matching print. It cannot
reconstruct missing tape from candles. Session-anchored values (VWAP, CVD and other
running totals, Cloud 10/20 VWAP, Key Levels, Initial Balance, Previous Session, Pivots from chart bars, session returns) are exact or absent: a
period counts only when its opening is loaded, and `status` says what is missing. Key Levels and
Initial Balance read 1-minute history when a bar does not line up with the opening window; Key
Levels and Previous Session read hourly history when the chart does not reach the prior period. An
absent opening minute cannot establish the regular opening price. CVD by Size also needs the trade tape
to hold everything its opening bars recorded. CLOUD V 1.0, V 2.0 and T5 still measure VWAP from the
first loaded bar: their filters read a missing VWAP as "no filter", so blanking it would add signals. Order-book studies use
existing book/heat channels, invalidate live books on disconnect or stale receipt, and keep
historical unavailable bars empty. Heatmap history aggregates per-price maxima within each
returned interval; it is not an exact reconstruction of every historical live book snapshot.

External source details and availability limits are documented in
`server/src/extdata/README.md`. Observation-date macro series are not point-in-time backtest data.

## Agent-created indicator packages

`extensions.js` exports `validateIndicatorExtension(manifest)` and `indicatorDefinition(manifest)`.
The validator throws a descriptive error on invalid input and returns a detached normalized JSON
object otherwise. The definition uses the standard chart interface and the `My indicators` group.
Packages contain data and expressions; they cannot contain executable JavaScript, network calls,
or DOM access.

```json
{
  "schemaVersion": 1,
  "id": "my_average",
  "name": "My average",
  "kind": "indicator",
  "position": "overlay",
  "inputs": [{"name": "length", "label": "Length", "type": "number", "default": 20, "min": 1, "max": 500}],
  "plots": [{
    "id": "average", "title": "Average", "type": "line", "color": "#d97757",
    "expression": {"op": "sma", "source": {"op": "field", "name": "close"}, "period": {"op": "input", "name": "length"}}
  }]
}
```

Supported expressions are `field` (open/high/low/close/volume/delta), `constant`, `input`, unary
`abs`, rolling `sma/ema/rsi/sum/highest/lowest`, and binary `add/sub/mul/div/min/max` with `left`
and `right` expressions. A rolling period is an integer, an input expression, or a constant
expression. Division by zero and unavailable fields produce gaps, not zeros. Inputs respect their
bounds. Work is bounded by 8 plots, 16 inputs, 256 expression nodes, depth 16, periods up to 10,000,
and 50,000 bars per computation. The package format can be extended in later schema versions;
requests outside it should fail clearly rather than installing arbitrary code.
