// The option indicators, for the catalogue: `...optionSuite` in indicators/index.js.
import activity from './options-activity.js';
import positions from './options-positions.js';
import volatility from './options-volatility.js';
export const optionSuite = [...positions, ...activity, ...volatility];
