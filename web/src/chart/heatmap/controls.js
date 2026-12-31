import { T } from '../theme.js';
import { histogram, limits } from './scale.js';

// Spread into the study's inputs so the shared dialog saves these in layouts and templates.
export const heatInputs = [
  ...[['threshold', 'Threshold'], ['ceiling', 'Ceiling']].map(([name, label]) =>
    ({ name, label: label + ' (−1 auto)', type: 'number', default: -1, min: -1, step: 1 })),
  { name: 'palette', label: 'Colour scale', type: 'select', default: 'Classic', options: ['Classic', 'One tone', 'Two tone'], tab: 'style' },
  { name: 'style', label: 'Cells', type: 'select', default: 'Blocks', options: ['Blocks', 'Beads'] },
  ...[['values', 'Cell values when they fit'], ['magnifier', 'Hover magnifier'], ['profile', 'Latest book'], ['section', 'Cross-section on hover']]
    .map(([name, label]) => ({ name, label, type: 'boolean', default: false })),
];

export function mountHeatScale(form, layer) {
  const field = name => form.querySelector('[data-n="' + name + '"]');
  const low = field('threshold'), high = field('ceiling'), sensitivity = field('sensitivity');
  const box = document.createElement('div');
  box.style.gridColumn = '1 / -1';
  low.parentElement.prepend(box);
  const sample = layer.img?.sample || [];
  const reason = layer.unavailable();
  if (reason) {
    box.textContent = reason;
    for (const el of form.querySelectorAll('[data-n], [data-run=add], [data-run=apply]')) el.disabled = true;
    return;
  }
  const summary = document.createElement('div');
  const plot = document.createElement('canvas');
  plot.width = 600; plot.height = 120;
  plot.style.cssText = 'display:block;width:100%;height:60px;touch-action:none;cursor:ew-resize';
  plot.setAttribute('aria-label', 'Resting size distribution. Edit threshold and ceiling below.');
  const ctx = plot.getContext('2d');
  box.append(summary, plot);
  let max, floor, top, bins;
  function paint(rescale = true) {
    ({ floor, top } = limits(sample, { sensitivity: sensitivity.value, threshold: low.value, ceiling: high.value }));
    if (rescale) {
      max = Math.ceil(Math.max(sample.at(-1) || 0, top) * 1.1);
      bins = histogram(sample, max);
    }
    const peak = Math.log1p(Math.max(1, ...bins));
    const x = size => 10 + 580 * size / max;
    ctx.clearRect(0, 0, 600, 120);
    ctx.fillStyle = T.timeHover; ctx.fillRect(10, 10, 580, 100);
    ctx.fillStyle = T.text2;
    bins.forEach((n, i) => ctx.fillRect(10 + i * 580 / bins.length, 110, 10, -95 * Math.log1p(n) / peak));
    ctx.fillStyle = T.upVol; ctx.fillRect(x(floor), 10, x(top) - x(floor), 100);
    for (const [v, y, color] of [[floor, 110, T.line1], [top, 10, T.line2]]) {
      ctx.fillStyle = color;
      ctx.fillRect(x(v) - 2, 10, 4, 100);
      ctx.beginPath(); ctx.arc(x(v), y, 10, 0, 2 * Math.PI); ctx.fill();
    }
    summary.textContent = (sample.length ? 'Size' : 'No sample · size') + '  ' + Number(floor.toFixed(2)) + ' – ' + Number(top.toFixed(2));
  }
  let drag;
  function move(e) {
    const rect = plot.getBoundingClientRect();
    const size = Math.max(0, Math.min(max, ((e.clientX - rect.left) / rect.width * 600 - 10) * max / 580));
    if (!drag) {
      const nearBoth = Math.max(Math.abs(size - floor), Math.abs(size - top)) < max * 0.03;
      const lower = nearBoth ? e.clientY > rect.top + rect.height / 2 : Math.abs(size - floor) < Math.abs(size - top);
      drag = lower ? low : high;
    }
    const value = Math.round(size * 100) / 100;
    if (drag === low) low.value = Math.min(value, Math.max(0, top - 0.01));
    else high.value = Math.max(value, floor + 0.01);
    paint(false);
  }
  plot.onpointerdown = e => {
    plot.setPointerCapture(e.pointerId);
    low.value = floor; high.value = top;
    move(e);
  };
  plot.onpointermove = e => { if (drag) move(e); };
  plot.onlostpointercapture = () => { drag = null; paint(); };
  low.onchange = high.onchange = e => {
    if (low.value.trim() === '' || +low.value < 0) low.value = -1;
    if (high.value.trim() === '' || +high.value <= 0) high.value = -1;
    if (+high.value > 0 && +low.value >= +high.value) {
      if (e.target === low) high.value = +low.value + 1;
      else low.value = Math.max(0, +high.value - 1);
    }
    paint();
  };
  sensitivity.onchange = () => {
    sensitivity.value = Math.min(4, Math.max(0.25, +sensitivity.value || 1));
    paint();
  };
  box.append('Sensitivity ');
  for (const [name, value] of [['Low', 0.5], ['Medium', 1], ['High', 2]]) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'btn'; button.textContent = name;
    button.onclick = () => { sensitivity.value = value; low.value = high.value = -1; paint(); };
    box.append(button);
  }
  paint();
}
