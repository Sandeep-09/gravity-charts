// Display taxonomy only. The registry group still determines slot usage.
export const categories = {
  'Order Flow': {
    'Footprint and trades': 'footprint bubbles bigtrades volumebubbles barstats largeprints bsratio imbalancecount',
    'Delta and CVD': 'cvd delta dprof deltapercent sessiondelta cvdsize cvddominance cvddivergence deltabubbles maxdeltamomentum',
    'Depth and liquidity': 'heatmap obprof orderbookdepth orderbookpressure absorption',
    'Signals and levels': 'flowsignals flowvwap profilelevelalerts footprintalerts',
  },
  'Volume and Profile': {
    Volume: 'volume obv adl cmf mfi volratio vzo vwap openinterest',
    'Volume profile': 'svp lvn vvp dsp footprintpoc slidingprofile',
    'Market profile': 'tpo sessiontpo initialbalance previoussession marketprofile daytype',
  },
  Trend: {
    'Trend tools': 'psar supertrend ichimoku aroon adx alligator gator chandelier trendalignment tfmatrix',
    'Moving averages': 'sma ema wma hma vwma maribbon macross',
  },
  Momentum: { '': 'rsi stochrsi stoch williamsr cci momentum roc ao macd sessionreturns sinewave' },
  Volatility: {
    Volatility: 'atr volindex vol_yangzhang vol_garmanklass vol_parkinson vol_rogerssatchell vol_ewma choppiness adr',
    'Bands and channels': 'bb keltner donchian',
  },
  'Price Structure': {
    'Swings and levels': 'zigzag pivots sdZones keylevels breakretest structureshift ranges nakedlevels',
    'Gaps and sweeps': 'liqsweeps sessionsweeps fvg gapfill',
    Patterns: 'candlepatterns chartpatterns',
  },
  Options: {
    'Gamma and exposure': 'gex absgex dex gexProfile optionsHeatmap gexCurve greekExposure spotExposures exposureHistory',
    Positioning: 'optionsoi strikeLanes dealerPositioning strikeBreakdown strikeMatrix optionStance optionsDashboard',
    Flow: 'flowByStrike netFlow optionsVolume flowTape flowPulse flowByExpiry premiumTide flowMarks',
    'Implied volatility': 'expectedMove oddsCloud ivTermStructure riskReversal ivSmile volatilitySurface volatilityContext ivRank varianceRiskPremium volatilityRegime skewHistory',
  },
  'Statistics and Macro': {
    Statistics: 'correlation cointegration hurst autocorrelation changepoint rsquared sharpe kelly riskofruin volumebyhour',
    'Macro and positioning': 'economic cot',
  },
  Strategies: {
    Sun: 'sun sunmain sunguide',
    Cloud: 'cloud1020 cloudv1 cloudv2 cloudt5',
    MomenTrade: 'mt_idc mt_kar mt_ad_123 mt_unwind mt_fbo mt_imbalance mt_all',
  },
};

const placements = new Map();
export function registerCategory(id, category, subheading = '') {
  placements.set(id, { category, subheading });
}

for (const [category, sections] of Object.entries(categories)) {
  for (const [heading, ids] of Object.entries(sections)) {
    for (const id of ids.split(' ')) registerCategory(id, category, heading);
  }
}

const aliases = {
  Structure: 'Price Structure', 'Moving Averages': 'Trend', 'Bands & Channels': 'Volatility',
  'Options / GEX': 'Options', Statistics: 'Statistics and Macro', Macro: 'Statistics and Macro',
  Institutional: 'Statistics and Macro', Volume: 'Volume and Profile',
  'Volume Profile': 'Volume and Profile', 'Market Profile': 'Volume and Profile',
};

export function categoryFor({ id, group }) {
  if (placements.has(id)) return placements.get(id);
  // Indicators and scripts the user made sit beside the strategies, under their own headings.
  if (group === 'My indicators' || group === 'My scripts') return { category: 'Strategies', subheading: group };
  const category = Object.hasOwn(categories, group) ? group
    : Object.hasOwn(aliases, group) ? aliases[group] : 'Other';
  return { category, subheading: '' };
}
