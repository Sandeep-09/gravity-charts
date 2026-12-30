// Paper panel demo: a made-up NQ market with an order-by-order style book, and a small stand-in chart for the order lines.
import { applyTheme, font, T } from '../src/chart/theme.js';
import { initTooltips } from '../src/ui/popover.js';
import { mountPaper, PaperPanel } from '../src/ui/paper/index.js';

const q = new URLSearchParams(location.search);
applyTheme(q.get('theme') === 'light' ? 'light' : 'dark'); initTooltips();
const META = { symbol: 'NQZ6', tick: 0.25, pointValue: 20, decimals: 2, kind: 'FUT', currency: 'USD', queue: true };
const watchers = new Set(), prices = [];
let price = 20000, seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const feed = { meta: r => (r === 'NQ' ? META : null), last: () => price, onSymbols: () => () => {}, watch: (root, h) => { watchers.add(h); return () => watchers.delete(h); } };
const canvas = document.getElementById('chart'), ctx = canvas.getContext('2d');
const chart = { s: { root: 'NQ' }, panes: [{}], plotW: 0, y: (p, v) => p.h / 2 - (v - chart.mid) * 4, vAtY: (p, y) => chart.mid + (p.h / 2 - y) / 4, invalidate: () => draw(), mid: 20000 };
const paper = mountPaper({ feed, redraw: () => draw() });
const panel = new PaperPanel({ app: { paper, tz: 'UTC', togglePanel() {} } });
document.getElementById('dock').append(panel.el); panel.setRoot('NQ');
window.demo = { paper, panel, step, set: p => { price = p; step(0); } };

function step(move = rnd() - 0.5) {
  price = Math.round((price + move * 3) / 0.25) * 0.25; prices.push(price); if (prices.length > 400) prices.shift();
  const now = Date.now(), side = k => Array.from({ length: 20 }, (_, i) => [price + k * (i + (k > 0 ? 1 : 0)) * 0.25, 3 + (i * 7) % 11]);
  for (const h of watchers) { h.trade([{ ts: now, price, size: 1 + Math.floor(rnd() * 5), side: rnd() > 0.5 ? 1 : -1 }]); h.book({ ts: now, bids: side(-1), asks: side(1) }); }
  draw();
}
function draw() {
  const r = canvas.getBoundingClientRect(), d = devicePixelRatio; if (canvas.width !== Math.round(r.width * d)) { canvas.width = r.width * d; canvas.height = r.height * d; }
  ctx.setTransform(d, 0, 0, d, 0, 0); chart.plotW = r.width - 60; chart.panes[0] = { top: 0, h: r.height };
  ctx.fillStyle = T.bg; ctx.fillRect(0, 0, r.width, r.height);
  ctx.strokeStyle = T.text2; ctx.lineWidth = 1.2; ctx.beginPath(); prices.forEach((p, i) => ctx.lineTo(chart.plotW - (prices.length - i) * 2, chart.y(chart.panes[0], p))); ctx.stroke();
  ctx.fillStyle = T.text2; ctx.font = font(11); ctx.fillText('Made-up prices', 14, 22);
  paper.overlay.draw(chart, ctx, chart.panes[0]);
}
const at = e => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
canvas.addEventListener('pointerdown', e => { if (paper.overlay.onDown(chart, at(e))) canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', e => { if (!paper.overlay.onMove(chart, at(e))) canvas.style.cursor = paper.overlay.cursor(chart, at(e)) || 'crosshair'; });
canvas.addEventListener('pointerup', () => paper.overlay.onUp(chart));
canvas.addEventListener('pointercancel', () => paper.overlay.onUp(chart, true));
addEventListener('resize', draw);
for (let i = 0; i < 200; i++) step();
if (!q.has('still')) setInterval(step, 400);
