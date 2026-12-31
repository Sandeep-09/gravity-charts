// Chart grids: 1 to 16 charts in up to 4 rows and 4 columns. The four original names stay in use for the grids
// they always meant, so an older build still opens a layout saved here. Every other grid is "g<rows>x<columns>".
export const GRID_MAX = 4;
const NAMES = { l1: [1, 1], l2: [1, 2], l2v: [2, 1], l4: [2, 2] };

export function parseLayout(id) {
  let dims = Object.hasOwn(NAMES, id) ? NAMES[id] : null;
  const m = !dims && /^g(\d)x(\d)$/.exec(id || '');
  if (m && +m[1] >= 1 && +m[2] >= 1 && +m[1] <= GRID_MAX && +m[2] <= GRID_MAX) dims = [+m[1], +m[2]];
  const [rows, cols] = dims || [1, 1]; // a name this build does not know opens as a single chart
  return { rows, cols, n: rows * cols };
}
export function layoutId(rows, cols) {
  for (const [id, [r, c]] of Object.entries(NAMES)) if (r === rows && c === cols) return id;
  return `g${rows}x${cols}`;
}
export function layoutLabel(id) {
  const { rows, cols, n } = parseLayout(id);
  return n === 1 ? 'Single chart' : `${n} charts, ${rows} × ${cols}`;
}
export function gridTemplate(id) {
  const { rows, cols } = parseLayout(id);
  return `repeat(${rows}, minmax(0, 1fr)) / repeat(${cols}, minmax(0, 1fr))`;
}
export function layoutIcon(id) {
  const { rows, cols } = parseLayout(id);
  let d = '';
  for (let c = 1; c < cols; c++) d += `M${+(1 + 18 * c / cols).toFixed(2)} 1v12`;
  for (let r = 1; r < rows; r++) d += `M1 ${+(1 + 12 * r / rows).toFixed(2)}h18`;
  return `<svg width="20" height="14" viewBox="0 0 20 14" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x=".65" y=".65" width="18.7" height="12.7" rx="1"/>${d ? `<path d="${d}"/>` : ''}</svg>`;
}

// Paint a grid: drag or hover over the cells, or use the arrow keys, then click or press Enter.
export function mountGridPicker(host, { value, onPick }) {
  const now = parseLayout(value);
  let at = [now.rows, now.cols], down = false;
  const box = document.createElement('div'); box.className = 'grid-pick';
  box.innerHTML = `<div class="grid-cells" tabindex="0" role="application" aria-label="Chart grid. Use the arrow keys, then Enter.">${Array.from({ length: GRID_MAX * GRID_MAX }, (_, i) => `<i data-r="${Math.floor(i / GRID_MAX) + 1}" data-c="${i % GRID_MAX + 1}"></i>`).join('')}</div><div class="grid-label" aria-live="polite"></div>`;
  const cells = box.querySelector('.grid-cells'), label = box.querySelector('.grid-label');
  const paint = () => {
    for (const c of cells.children) c.classList.toggle('on', +c.dataset.r <= at[0] && +c.dataset.c <= at[1]);
    label.textContent = layoutLabel(layoutId(...at));
  };
  const cellAt = e => document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.grid-cells i');
  const move = e => { const c = cellAt(e); if (c) { at = [+c.dataset.r, +c.dataset.c]; paint(); } };
  cells.addEventListener('pointerdown', e => { down = true; move(e); });
  cells.addEventListener('pointermove', move);
  cells.addEventListener('pointerup', e => { if (down && cellAt(e)) onPick(layoutId(...at)); down = false; });
  cells.addEventListener('pointerleave', () => { if (!down) { at = [now.rows, now.cols]; paint(); } });
  cells.addEventListener('keydown', e => {
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (step) { at = at.map((v, i) => Math.max(1, Math.min(GRID_MAX, v + step[i]))); paint(); }
    else if (e.key === 'Enter' || e.key === ' ') onPick(layoutId(...at));
    else return;
    e.preventDefault(); e.stopPropagation();
  });
  paint(); host.append(box);
  return box;
}
