export const localGuides = {
  "sun": {
    "shows": "B momentum breakout · C cluster · 5m signals on 1m or 5m charts. Hover the dot for entry details.",
    "howToRead": "Inspect the five-minute breakout candle before reading the markers on the one-minute chart.",
    "dataNeeds": "Price candles, one-minute history.",
    "limits": "Missing minutes or partial sessions can leave the comparison incomplete.",
    "plainWords": [
      "SUN",
      "Trend"
    ]
  },
  "sunmain": {
    "shows": "Original cloud · R retest · RC reclaim · B breakout · 5m signals on 1m or 5m charts. Hover the dot for entry details.",
    "howToRead": "Read R as a retest, RC as a reclaim and B as a breakout relative to the cloud.",
    "dataNeeds": "Price candles, one-minute history.",
    "limits": "Missing minutes or partial sessions can leave the comparison incomplete.",
    "plainWords": [
      "SUN MAIN",
      "Trend"
    ]
  },
  "sunguide": {
    "shows": "5m and 15m EMA alignment · R retest · T trap · C cluster · 5m signals on 1m or 5m charts. Hover the dot for entry details.",
    "howToRead": "Compare five- and fifteen-minute EMA directions before reading the retest and trap labels.",
    "dataNeeds": "Price candles, one-minute history.",
    "limits": "Missing minutes or partial sessions can leave the comparison incomplete.",
    "plainWords": [
      "SUN GUIDE",
      "Trend"
    ]
  },
  "cloud1020": {
    "shows": "10,20 EMA overlay with smoothed 30/60 EMA directional cloud and session VWAP.",
    "howToRead": "Compare the fast 10/20 pair with the direction of the slower 30/60 cloud.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Cloud 10/20",
      "Moving Averages"
    ]
  },
  "cloudv1": {
    "shows": "All-in-one 10/20 Strategy indicator (no OI/VIX): 10/20 EMAs, 3x HTF Cloud, VWAP, Volatility Cluster, Trap, Pullback & Trend-Fade entry marks with hover reasoning.",
    "howToRead": "Check where price closed relative to the fast averages and the broader cloud.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "CLOUD V 1.0",
      "Moving Averages"
    ]
  },
  "cloudv2": {
    "shows": "Sandeep Cloud-Touch Retest + Orderflow & L3 Engine (2-year GC PF 1.52-1.55, P>0 100%): Stop-Order Entry (H+1t/L-1t), Tight Candle-Low SL, 1H HTF, CVD Absorption Div, FP 3:1 Stack, Initiative Delta, VP LVN/HVN, L3 Whale Guard & Swing-High TP1 + Trail.",
    "howToRead": "Compare a touch of the cloud with the available order-flow readings.",
    "dataNeeds": "Price candles, volume by price and trade side, order book snapshots, higher-timeframe candles.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "CLOUD V 2.0",
      "Moving Averages"
    ]
  },
  "cloudt5": {
    "shows": "Strict T5 + 1H HTF preset (Trap + Cluster + Strict 15m CVD + L3 Whale Guard + 20-EMA Trail).",
    "howToRead": "Read the strict preset in the context of the hourly trend and fifteen-minute delta.",
    "dataNeeds": "Price candles, volume by price and trade side, order book snapshots, higher-timeframe candles.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "CLOUD T5",
      "Moving Averages"
    ]
  },
  "mt_idc": {
    "shows": "Momentrade Initiative Drive Candle (A-Type contrarian pocket, B-Type rejection pocket, and Multi-PP dark green/red setups) with 1:1 SL-to-cost and single-timeframe trailing.",
    "howToRead": "Locate the aggressive drive candle, then inspect the footprint where its trade direction was opposed.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "MT - Initiative Drive (IDC)",
      "Order Flow"
    ]
  },
  "mt_kar": {
    "shows": "Momentrade Key Auction Reversal (V-Bottom & Inverted-V Top): exact price-level matching of Dark Green accumulation and Dark Red distribution with light exhaustion at the extreme.",
    "howToRead": "Check whether the auction at a V-shaped extreme reversed before the next close.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "MT - Key Auction Reversal (KAR)",
      "Order Flow"
    ]
  },
  "mt_ad_123": {
    "shows": "Momentrade Accumulation & Distribution (A&D) / 1-2-3 Range Breakout: overlapping consolidation + >=50% volume drop (absorption) + running Net Delta (CVD) directional breakout.",
    "howToRead": "Follow the numbered range points and compare the closing price with the boundary.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "MT - Range Breakout (A&D / 1-2-3)",
      "Order Flow"
    ]
  },
  "mt_unwind": {
    "shows": "Momentrade Delta Unwinding: detects when price retests an Initiative Drive (ID) HVN/Pocket and prints opposite dark delta at the HVN while breaking the pocket.",
    "howToRead": "Compare the delta on the retest with the delta recorded at the original level.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "MT - Delta Unwinding",
      "Order Flow"
    ]
  },
  "mt_fbo": {
    "shows": "Momentrade Failed Breakout Strategy: high-volume sweep of a 10-bar swing high/low with trapped dark delta in the wick that closes back inside the range.",
    "howToRead": "Look for the return inside the range after a high-volume sweep of the boundary.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "MT - Failed Breakout",
      "Order Flow"
    ]
  },
  "mt_imbalance": {
    "shows": "Momentrade Auction Imbalance Strategy: 3+ stacked diagonal footprint imbalances expanding with volume & delta, projecting a pullback entry zone.",
    "howToRead": "Inspect consecutive diagonal imbalances at nearby footprint prices.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "MT - Auction Imbalance",
      "Order Flow"
    ]
  },
  "mt_all": {
    "shows": "All 6 Momentrade Order Flow & Footprint strategies in one combined overlay with individual strategy toggles and live RR readout table.",
    "howToRead": "Use each marker name to identify the contributing setup before comparing overlapping markers.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "MT - All Setups (Combined)",
      "Order Flow"
    ]
  },
  "absorption": {
    "shows": "Candles where unusually one-sided trading did not move price: heavy selling that failed to push it down, or heavy buying that failed to lift it. \"Heavy\" is judged against earlier candles of this chart. It shows that the other side held in that candle, not who was there or that price will turn. Marks appear when the candle closes.",
    "howToRead": "Compare aggressive volume with the distance price actually traveled.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "Absorption",
      "Order Flow"
    ]
  },
  "cvddivergence": {
    "shows": "Marks a new price swing that cumulative delta did not follow: a higher high on less net buying, or a lower low on less net selling. A swing is only known a few candles later, so the mark sits on the candle that confirmed it and does not move. Swings are compared inside one session, and never across candles whose trades were not recorded.",
    "howToRead": "Compare consecutive price pivots with cumulative delta at those pivots.",
    "dataNeeds": "Price candles, buy and sell volume.",
    "limits": "Swing confirmation takes additional bars. The pivot time can precede its detection.",
    "plainWords": [
      "CVD Divergence",
      "Order Flow"
    ]
  },
  "deltabubbles": {
    "shows": "A bubble on each candle whose net buying or selling was unusually large for this chart. The area grows with delta relative to that candle's threshold, which comes from earlier candles only. The bubble of the open candle can still change.",
    "howToRead": "Compare bubble size against recent candles and use colour to identify the dominant side.",
    "dataNeeds": "Price candles, buy and sell volume.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Delta Bubbles",
      "Order Flow"
    ]
  },
  "maxdeltamomentum": {
    "shows": "How far buyers pushed the running delta above zero inside each candle, less how far sellers pushed it below, averaged over a few candles. Above zero, buyers made the bigger pushes. Strong colour means the value is large against earlier candles. It needs every trade of a candle, so candles the loaded tape does not fully cover are blank.",
    "howToRead": "Compare the intrabar extremes with closing delta to see how much pressure persisted.",
    "dataNeeds": "Price candles, individual trades.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Max Delta Momentum",
      "Order Flow"
    ]
  },
  "flowsignals": {
    "shows": "An arrow where several order-flow readings of one candle agree: large delta, stacked imbalances, absorption and a newly confirmed CVD divergence. Readings on the other side are subtracted. Hover an arrow to see which ones counted. It describes the flow of that closed candle; it has not been tested as a trading rule.",
    "howToRead": "Inspect the component readings on the marked bar rather than counting repeated arrows.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "Order Flow Signals",
      "Order Flow"
    ]
  },
  "flowvwap": {
    "shows": "Average price paid by aggressive buyers and average price received by aggressive sellers since the session opened, from recorded volume at each price. Candles without recorded prices are blank and add nothing, so after such a gap the lines describe the recorded trades only.",
    "howToRead": "Compare the two average execution prices and their distance from the latest trade.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "Flow VWAP",
      "Order Flow"
    ]
  },
  "profilelevelalerts": {
    "shows": "The previous session's point of control and 70% value area, from its recorded volume at each price, with a mark when a candle closes across one. Levels appear only when that whole session is loaded and every traded candle in it has recorded prices. Marks are on the chart only; they do not play a sound yet.",
    "howToRead": "Check where price crosses the previous value boundaries or the most active price.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "Profile Level Alerts",
      "Order Flow"
    ]
  },
  "footprintalerts": {
    "shows": "Marks closed candles whose footprint holds a stack of diagonal imbalances, by the same rule the footprint draws with, or one price row with unusually heavy volume against the heaviest rows of earlier candles. Marks are on the chart only; they do not play a sound yet.",
    "howToRead": "Read the number and direction of adjacent imbalances at the candle close.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "Footprint Alerts",
      "Order Flow"
    ]
  },
  "daytype": {
    "shows": "Names the day so far by how price has moved beyond its opening range (initial balance): normal, normal variation, trend, neutral or non-trend. Each label marks the first candle that closed with that type, so earlier labels stay as they were. It uses recorded prices only, not order flow. A narrow opening range is judged against earlier sessions on the chart.",
    "howToRead": "Compare excursions beyond both edges of the opening range as the session develops.",
    "dataNeeds": "Price candles, one-minute history.",
    "limits": "Missing minutes or partial sessions can leave the comparison incomplete.",
    "plainWords": [
      "Day Type",
      "Market Profile"
    ]
  },
  "slidingprofile": {
    "shows": "Point of control and value area of the last N candles, worked out again at every candle from recorded volume at each price. The lines keep the value each candle closed with. The profile drawn at the start of the window is the newest window only, so it moves on with each candle. A window that contains a candle without recorded trades is blank.",
    "howToRead": "Track where the busiest price moves when older candles leave the rolling window.",
    "dataNeeds": "Price candles, volume by price and trade side.",
    "limits": "Gaps in recorded trade data can hide activity at individual price levels.",
    "plainWords": [
      "Sliding Profile",
      "Volume Profile"
    ]
  },
  "liqsweeps": {
    "shows": "A candle that trades past an earlier swing high or low and closes back inside. The arrow is on the candle that did it, once it has closed; the line leads back to the swing.",
    "howToRead": "Check which prior swing was breached and whether the bar closed back inside it.",
    "dataNeeds": "Historical price candles.",
    "limits": "Swing confirmation takes additional bars. The pivot time can precede its detection.",
    "plainWords": [
      "Liquidity Sweeps",
      "Structure"
    ]
  },
  "sessionsweeps": {
    "shows": "The first time a candle trades past the prior day's, prior week's or overnight high or low and closes back inside. The arrow is on that candle, once closed. A level that price closes beyond is finished for that day or week.",
    "howToRead": "Identify the prior session extreme and inspect the first excursion beyond it.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Session Sweeps",
      "Structure"
    ]
  },
  "fvg": {
    "shows": "Three candles in a row where the first and third do not overlap. The zone starts at the third candle, once closed, and ends where price came back through it.",
    "howToRead": "Read the space between the first and third candles as a price interval.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Fair Value Gaps",
      "Structure"
    ]
  },
  "gapfill": {
    "shows": "The gap between one session's last price and the next one's open. The zone runs until price trades back to the earlier close, where the fill is marked.",
    "howToRead": "Measure the distance from today's open back to the preceding session close.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Gap Fill",
      "Structure"
    ]
  },
  "breakretest": {
    "shows": "An arrow where a candle closed beyond an earlier swing, and a Retest mark where price then came back to that level and closed on the breakout side. Both are on the candle that confirmed them.",
    "howToRead": "Follow the breakout close and the later test of the broken swing level.",
    "dataNeeds": "Historical price candles.",
    "limits": "Swing confirmation takes additional bars. The pivot time can precede its detection.",
    "plainWords": [
      "Breakout and Retest",
      "Structure"
    ]
  },
  "structureshift": {
    "shows": "A close beyond the latest swing. Break: in the same direction as the one before. Shift: against it, the first sign that direction changed. Marked on the candle that closed beyond the level.",
    "howToRead": "Compare the direction of the latest break with that of the preceding break.",
    "dataNeeds": "Historical price candles.",
    "limits": "Swing confirmation takes additional bars. The pivot time can precede its detection.",
    "plainWords": [
      "Structure Shift",
      "Structure"
    ]
  },
  "ranges": {
    "shows": "Stretches where price stayed in a narrow band. The box starts on the candle that completed the stretch, keeps its high and low, and ends at the first close outside.",
    "howToRead": "Compare closes with the upper and lower boundaries of each consolidation.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Ranges",
      "Structure"
    ]
  },
  "candlepatterns": {
    "shows": "Names common one, two and three-candle shapes on the candle that completed them, once it has closed. A shape describes the candles; it does not predict the next one.",
    "howToRead": "Inspect the relative bodies and wicks of the labelled candles.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Candle Patterns",
      "Structure"
    ]
  },
  "chartpatterns": {
    "shows": "Double tops and bottoms, head and shoulders, and triangles made of confirmed swings. A pattern is drawn only when a candle closes through its neckline or edge, and its name sits on that candle.",
    "howToRead": "Compare the marked swing points with the boundary of the named formation.",
    "dataNeeds": "Historical price candles.",
    "limits": "Swing confirmation takes additional bars. The pivot time can precede its detection.",
    "plainWords": [
      "Chart Patterns",
      "Structure"
    ]
  },
  "nakedlevels": {
    "shows": "Highs, lows and closes of earlier days or weeks that price has not traded at since. A level starts when its day or week is over and ends at the first candle to touch it.",
    "howToRead": "Check the originating day or week for each untouched price.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Naked Levels",
      "Structure"
    ]
  },
  "alligator": {
    "shows": "Three smoothed averages of the middle price, moved forward. Lines apart and in order show a trend; lines tangled together show none.",
    "howToRead": "Compare the order and spacing of the three lines. Their horizontal shifts matter.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Alligator",
      "Trend"
    ]
  },
  "gator": {
    "shows": "How far apart the Alligator lines are: jaw to teeth above zero, teeth to lips below. A bar takes the first colour when the gap grew and the second when it shrank.",
    "howToRead": "Wider bars mean the smoothed averages are moving further apart.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Gator Oscillator",
      "Trend"
    ]
  },
  "chandelier": {
    "shows": "A trailing stop hung a number of average ranges from the highest high, or the lowest low when short. An arrow marks the closed candle that turned it.",
    "howToRead": "Compare the trailing level with the recent extreme and the chosen range multiple.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Chandelier Exit",
      "Trend"
    ]
  },
  "macross": {
    "shows": "Two moving averages, with an arrow on each closed candle where the fast one crossed the slow one.",
    "howToRead": "Read the arrow direction as the fast average crossing the slower one.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "MA Cross",
      "Moving Averages"
    ]
  },
  "trendalignment": {
    "shows": "Whether price and four averages are stacked in order. 100: price above the first average, and each average above the next. -100: the reverse. Values between mean a partly ordered stack.",
    "howToRead": "More positive scores reflect a stronger upward ordering of price and averages.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Trend Alignment",
      "Trend"
    ]
  },
  "tfmatrix": {
    "shows": "One row per timeframe, built from the chart's own candles. Up: the last closed candle is above its slow average and the fast average is above the slow one. Down: the reverse. A row changes only when a candle of that timeframe closes.",
    "howToRead": "Compare each row with its own interval and check whether the longer bar has closed.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Timeframe Matrix",
      "Trend"
    ]
  },
  "vzo": {
    "shows": "The share of recent volume that came on rising closes, less the share on falling closes, from -100 to 100.",
    "howToRead": "Positive values indicate more volume on rising closes than on falling closes.",
    "dataNeeds": "Price candles, traded volume.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Volume Zone Oscillator",
      "Volume"
    ]
  },
  "sinewave": {
    "shows": "The phase of the strongest cycle in the last 6 to 50 candles, drawn as a sine, and the same sine 45 degrees ahead. The two cross near cycle turns; in a trend they run side by side.",
    "howToRead": "Compare the cycle line and its lead to locate changes in estimated phase.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Sinewave",
      "Momentum"
    ]
  },
  "correlation": {
    "shows": "How closely this symbol and a second one move together: 1 in step, 0 unrelated, -1 opposite. Closed candles only.",
    "howToRead": "Compare the sign and magnitude of the coefficient over matching time windows.",
    "dataNeeds": "Price candles, one-minute history, matching bars for the reference symbol.",
    "limits": "Missing minutes or partial sessions can leave the comparison incomplete.",
    "plainWords": [
      "Correlation",
      "Statistics"
    ]
  },
  "cointegration": {
    "shows": "The distance between this symbol and its fitted relation to a second one, in standard deviations. The note says whether the pair passes a cointegration test at 5% on the latest window; without that, the spread need not return to zero.",
    "howToRead": "Inspect deviations from the fitted relationship and how long they persist.",
    "dataNeeds": "Price candles, one-minute history, matching bars for the reference symbol.",
    "limits": "Missing minutes or partial sessions can leave the comparison incomplete.",
    "plainWords": [
      "Cointegration Spread",
      "Statistics"
    ]
  },
  "hurst": {
    "shows": "Above 0.5 moves have tended to continue, below 0.5 to reverse, near 0.5 neither. Rescaled-range method; it is noisy, so small differences from 0.5 mean little.",
    "howToRead": "Compare the estimate with 0.5 across several windows before interpreting persistence.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Hurst Exponent",
      "Statistics"
    ]
  },
  "autocorrelation": {
    "shows": "Whether a return tends to be followed by one in the same direction (above 0) or the opposite one (below 0). Inside the band it is no different from chance at 95%.",
    "howToRead": "A negative reading indicates more reversal at the chosen lag in this sample.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Autocorrelation",
      "Statistics"
    ]
  },
  "changepoint": {
    "shows": "Adds up unusual returns until they pass a limit, then marks a change in drift or in volatility. A mark comes some bars after the change began, and is never moved.",
    "howToRead": "Locate the bar where accumulated unexpected returns crossed the configured threshold.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Change Points",
      "Statistics"
    ]
  },
  "rsquared": {
    "shows": "How well a straight line fits recent closes: 1 is a perfect line, 0 is no trend. The colour shows which way the line slopes.",
    "howToRead": "Read high values as a closer linear fit. Check the slope separately for direction.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "R-Squared Fit",
      "Statistics"
    ]
  },
  "sharpe": {
    "shows": "Return above the specified benchmark rate for each unit of volatility, over a year. Uses the returns of the bars as if you were long throughout, or the trade record you enter. The note says which.",
    "howToRead": "Compare excess returns per unit of volatility using the same horizon.",
    "dataNeeds": "Historical price candles.",
    "limits": "The estimate depends on the chosen sample and assumptions. Future outcomes can differ materially.",
    "plainWords": [
      "Sharpe Ratio",
      "Statistics"
    ]
  },
  "kelly": {
    "shows": "The share of capital at risk per trade that would have grown fastest, if past results repeat exactly. Zero or less means no edge. Uses bar returns as if long, or the trade record you enter. The note says which.",
    "howToRead": "Check the return source and change the sample to see how sensitive the fraction is.",
    "dataNeeds": "Historical price candles.",
    "limits": "The estimate depends on the chosen sample and assumptions. Future outcomes can differ materially.",
    "plainWords": [
      "Kelly Fraction",
      "Statistics"
    ]
  },
  "riskofruin": {
    "shows": "The chance of ever losing the chosen share of starting capital when every trade risks the same amount and past results repeat. Uses bar returns as if long, or the trade record you enter. The note says which.",
    "howToRead": "Vary loss size and success probability to see how the model estimate changes.",
    "dataNeeds": "Historical price candles.",
    "limits": "The estimate depends on the chosen sample and assumptions. Future outcomes can differ materially.",
    "plainWords": [
      "Risk of Ruin",
      "Statistics"
    ]
  },
  "volumebyhour": {
    "shows": "Volume traded so far in the current hour, against the average for the same hour in earlier sessions. Hours count from the session's open. The table lists the busiest hours in exchange time.",
    "howToRead": "Compare the current hour against the same clock hour in earlier sessions.",
    "dataNeeds": "Price candles, traded volume.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Volume by Hour",
      "Statistics"
    ]
  },
  "vol_yangzhang": {
    "shows": "Volatility from open, high, low, close and the gap before each bar. Handles both trends and gaps.",
    "howToRead": "Compare this gap-aware estimate with a range-only measure over the same window.",
    "dataNeeds": "Historical price candles.",
    "limits": "This measures past price variation. It gives no direction for the next move.",
    "plainWords": [
      "Yang-Zhang Volatility",
      "Volatility"
    ]
  },
  "vol_garmanklass": {
    "shows": "Volatility from open, high, low and close inside each bar. Gaps between bars are not counted.",
    "howToRead": "Compare the contribution of the full range with the open-to-close move.",
    "dataNeeds": "Historical price candles.",
    "limits": "This measures past price variation. It gives no direction for the next move.",
    "plainWords": [
      "Garman-Klass Volatility",
      "Volatility"
    ]
  },
  "vol_parkinson": {
    "shows": "Volatility from the high-low range of each bar. Gaps between bars are not counted.",
    "howToRead": "Wider high-to-low ranges raise the estimate even when closing prices barely change.",
    "dataNeeds": "Historical price candles.",
    "limits": "This measures past price variation. It gives no direction for the next move.",
    "plainWords": [
      "Parkinson Volatility",
      "Volatility"
    ]
  },
  "vol_rogerssatchell": {
    "shows": "Volatility inside each bar that a steady trend does not inflate. Gaps between bars are not counted.",
    "howToRead": "Compare the intrabar estimate across trending and sideways windows.",
    "dataNeeds": "Historical price candles.",
    "limits": "This measures past price variation. It gives no direction for the next move.",
    "plainWords": [
      "Rogers-Satchell Volatility",
      "Volatility"
    ]
  },
  "vol_ewma": {
    "shows": "Volatility of closing returns in which recent bars weigh more. 0.94 is the RiskMetrics daily decay.",
    "howToRead": "Recent large closing returns have more influence than older ones.",
    "dataNeeds": "Historical price candles.",
    "limits": "This measures past price variation. It gives no direction for the next move.",
    "plainWords": [
      "EWMA Volatility",
      "Volatility"
    ]
  },
  "choppiness": {
    "shows": "Near 100 the market moves sideways, near 0 it moves in one direction. It says nothing about which direction.",
    "howToRead": "Higher readings indicate more back-and-forth movement within the observed range.",
    "dataNeeds": "Historical price candles.",
    "limits": "The reading depends on the chosen chart interval and may change before the bar closes.",
    "plainWords": [
      "Choppiness Index",
      "Volatility"
    ]
  },
  "adr": {
    "shows": "Where today's high and low would sit if the session travels its average range. The table shows how much of that range is used.",
    "howToRead": "Compare the current daily range with the average of completed sessions.",
    "dataNeeds": "Price candles, one-minute history.",
    "limits": "Missing minutes or partial sessions can leave the comparison incomplete.",
    "plainWords": [
      "Average Daily Range",
      "Volatility"
    ]
  }
};
