// Options panel and indicators on a made-up chain. ?ids=gexProfile,gexCurve chooses indicators; ?symbol=NQ|FLOW|BARE|OFF.
import { applyTheme, font, T } from '../src/chart/theme.js';
import { resolveInputColors } from '../src/chart/theme-roles.js';
import { optionSuite } from '../src/indicators/options-suite.js';
import { optionInputs } from '../src/ui/options/client.js';
import { drawBoard } from '../src/ui/options/draw.js';
import { OptionsPanel } from '../src/ui/options/panel.js';
import { initTooltips } from '../src/ui/popover.js';

const q = new URLSearchParams(location.search), symbol = q.get('symbol') || 'NQ';
applyTheme(q.get('theme') === 'light' ? 'light' : 'dark'); initTooltips();
const panel = new OptionsPanel({ app: { tz: 'UTC', togglePanel() {} } }); document.getElementById('dock').append(panel.el); panel.setRoot(symbol);
const ids = (q.get('ids') || 'gexProfile,expectedMove,greekExposure,ivTermStructure').split(','), defs = ids.map(id => optionSuite.find(d => d.id === id)).filter(Boolean);
const answers = new Map(), sources = { get: (k, url) => { if (!answers.has(k)) { answers.set(k, { status: 'loading', value: null }); fetch(url).then(r => r.json()).then(value => { answers.set(k, { status: value.status, value }); draw(); }); } return answers.get(k); } };
const now = Date.now(), bars = Array.from({ length: 160 }, (_, i) => { const c = 25250 + Math.sin(i / 11) * 60 + Math.sin(i / 3) * 12; return { t: now - (159 - i) * 300000, o: c - 6, h: c + 14, l: c - 14, c: c + 6, v: 5 }; });
const canvas = document.getElementById('chart'), ctx = canvas.getContext('2d');
window.demo = { panel, defs, results: {}, draw };
function draw() {
  const r = canvas.getBoundingClientRect(), d = devicePixelRatio; if (!r.width) return; canvas.width = r.width * d; canvas.height = r.height * d; ctx.setTransform(d, 0, 0, d, 0, 0); ctx.fillStyle = T.bg; ctx.fillRect(0, 0, r.width, r.height);
  const plotW = r.width - 60, spacing = 5, x = t => plotW - 130 + (t - bars.at(-1).t) / 300000 * spacing, panes = defs.filter(f => f.position === 'pane'), low = panes.length ? r.height * Math.min(0.62, 0.3 * panes.length) : 0, main = { top: 0, h: r.height - low };
  const host = { plotW, spacing, bars, xAtTime: x, y: (p, v) => (p === main ? main.h / 2 - (v - 25250) * main.h / 3400 : 0) };
  const compute = def => (demo.results[def.id] = def.compute({ bars, tz: 'UTC', inputs: resolveInputColors(def, Object.fromEntries(def.inputs.map(i => [i.name, i.default]))), ...optionInputs(sources, def, symbol, { method: q.get('method') === 'flow' ? 'Dealer flow, estimated' : '' }) }));
  for (const def of defs.filter(f => f.position === 'overlay')) drawBoard(host, ctx, main, compute(def).board);
  for (const b of bars) { ctx.fillStyle = T.up; const bx = x(b.t); ctx.fillRect(bx + 2, host.y(main, b.h), 1, host.y(main, b.l) - host.y(main, b.h)); ctx.fillRect(bx, host.y(main, b.c), 4, Math.max(1, host.y(main, b.o) - host.y(main, b.c))); }
  panes.forEach((def, i) => {
    const p = { top: main.h + i * low / panes.length, h: low / panes.length }, out = compute(def); ctx.fillStyle = T.border; ctx.fillRect(0, p.top, r.width, 1); ctx.font = font(11, 600); ctx.textBaseline = 'top'; ctx.textAlign = 'left'; ctx.fillStyle = T.text; ctx.fillText(def.title + (out.reason ? `: ${out.reason.text}. ${out.reason.detail || ''}` : ''), 8, p.top + 8);
    drawBoard(host, ctx, p, out.board);
    const all = out.plots.flatMap(l => [...l.values].filter(Number.isFinite)); if (all.length) { const lo = Math.min(0, ...all), hi = Math.max(0, ...all); for (const l of out.plots) { ctx.strokeStyle = l.color; ctx.beginPath(); l.values.forEach((v, k) => { if (Number.isFinite(v)) ctx.lineTo(x(bars[k].t), p.top + p.h - 8 - (v - lo) / (hi - lo || 1) * (p.h - 36)); }); ctx.stroke(); } }
  });
}
addEventListener('resize', draw); draw();
