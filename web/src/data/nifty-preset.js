export function applyNiftyComparisonPreset(state) {
  if (state.niftyComparisonVersion >= 2) return state;
  if (state.niftyComparisonVersion === 1) {
    for (const workspace of state.workspaces || []) for (const chart of workspace.charts || []) {
      if (chart.root === 'NIFTY' && chart.type === 'footprint' && chart.spacing === 90) chart.spacing = 180;
    }
    state.niftyComparisonVersion = 2;
    return state;
  }
  for (const workspace of state.workspaces || []) for (const chart of workspace.charts || []) {
    if (chart.root !== 'NIFTY') continue;
    Object.assign(chart, { tf: 300, type: 'footprint', spacing: 180, volume: true, svp: false, bubbles: false });
    chart.studyInputs = { ...chart.studyInputs, footprint: { ...chart.studyInputs?.footprint, rowTicks: 25, mode: 'Bid x Ask' } };
    chart.indicators = chart.indicators || [];
    if (!chart.indicators.some(i => i.id === 'barstats')) chart.indicators.push({ id: 'barstats', visible: true, inputs: {
      show_volume: true, show_delta: true, show_delta_pct: true, show_cvd: true, statsLabelSide: 'Right', statsGrading: 'Daily', statsTheme: 'Blue / Red',
    } });
  }
  state.niftyComparisonVersion = 2;
  return state;
}
