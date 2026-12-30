import { previousBlockMaximum } from './previous-colors.js';
import { blockRange, blockColor, blockTextColor, snapEdge } from './footprint-blocks.js';
// Order-flow renderers (spec §10): footprint, volume profiles (session + visible range), big-trade bubbles, CVD pane.
import { T, font } from './theme.js';
import { fpRows } from '../data/hub.js';
import { clamp, fmtVol, isNseSymbol, sessionStart, lowerBound, tzOffset } from '../util.js';
import { footprintUnavailable, studyInputs } from './studies.js';
import { rowGroup, groupPriceRows, formatFootprintVolume } from './footprint-grid.js';
import { advanceLevels, analyzeRows, bigRows, sessionScales, shade } from './footprint-analysis.js';
import { markCell, paintLevels, paintMetrics, paintStats } from './footprint-paint.js';
import { IMB_RATIO, IMB_MIN } from './footprint-imbalance.js';
import { hasFootprintRows } from './adaptive-footprint.js';

export { IMB_RATIO, IMB_MIN };
export const VALUE_AREA = 0.7;
const GROUPS = [1, 2, 4, 5, 10, 20, 25, 50];
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`;
export function fmtK(v) {
  return formatFootprintVolume(v);
}

// value area rule (CONTRACT.md): start at the POC, add the larger neighbour (tie -> below) until va * total
export function valueArea(rows, va = VALUE_AREA) {
  // rows: sorted [[key, sell, buy], ...]
  if (!rows.length) return null;
  let total = 0, pi = 0;
  for (let i = 0; i < rows.length; i++) { const t = rows[i][1] + rows[i][2]; total += t; if (t > rows[pi][1] + rows[pi][2]) pi = i; }
  let lo = pi, hi = pi, acc = rows[pi][1] + rows[pi][2];
  while (acc < va * total && (lo > 0 || hi < rows.length - 1)) {
    const below = lo > 0 ? rows[lo - 1][1] + rows[lo - 1][2] : -1;
    const above = hi < rows.length - 1 ? rows[hi + 1][1] + rows[hi + 1][2] : -1;
    if (below >= above) { lo--; acc += below; } else { hi++; acc += above; }
  }
  return { poc: rows[pi][0], val: rows[lo][0], vah: rows[hi][0], total };
}

// ------------------------------------------------------------------ footprint (§10.1)
export function footprintGeometry(ch) {
  if (ch.spacing < 60) return null;
  const p = ch.panes[0];
  if (!p) return null;
  const mid = ch.inv(p, (p.lo + p.hi) / 2);
  const pxPerTick = Math.abs(ch.y(p, mid) - ch.y(p, mid + ch.tick));
  if (!isFinite(pxPerTick) || pxPerTick <= 0) return null;
  const fixed = Math.round(+studyInputs(ch.s, 'footprint').rowTicks) || 0;
  if (fixed) return pxPerTick * fixed >= 8 ? { g: fixed, rowPx: pxPerTick * fixed } : null;
  for (const g of GROUPS) if (pxPerTick * g >= 12) return { g, rowPx: pxPerTick * g };
  return null;
}

function grouped(bar, g, fraction, src = fpRows(bar)) {
  const c = bar._fpg;
  if (c && c.g === g && c.fraction === fraction && c.src === src) return c;
  const rows = groupPriceRows(src, g);
  const m = new Map(rows.map(([key, sell, buy]) => [key, [sell, buy]]));
  let maxCell = 0, maxVolume = 0, sell = 0, buy = 0;
  for (const [, s, b] of rows) {
    maxCell = Math.max(maxCell, s, b);
    maxVolume = Math.max(maxVolume, s + b);
    sell += s; buy += b;
  }
  const va = valueArea(rows, fraction);
  return (bar._fpg = { g, fraction, src, m, rows, maxCell, maxVolume, sell, buy, blockRange: blockRange(rows), maxDelta: previousBlockMaximum(rows), va });
}

// Keep a snapshot immediately before the visible range. Reuse it as the live bar
// changes, but rebuild on history replacement, late fills, or a different rule.
const prefixes = new WeakMap();
function precedingLevels(ch, end, key, opt, getFrame) {
  const { bars, tick, sym } = ch;
  const big = opt.bigOnly ? sym?.big : null;
  const count = big && bars[end] ? lowerBound(big, bars[end].t, r => r[0]) : 0;
  const old = prefixes.get(ch);
  if (old && old.key === key && old.big === big && old.count === count && old.end === end &&
      old.sources.every(({bar, fp}, i) => bars[i] === bar && !bar.fpDirty && bar.fp === fp))
    return new Map(old.levels);

  const levels = new Map(), sources = [];
  for (let i = 0; i < end; i++) {
    const bar = bars[i];
    const fr = getFrame(i);
    advanceLevels(levels, bar, fr, i, tick, opt);
    sources.push({ bar, fp: bar.fp });
  }
  prefixes.set(ch, { key, big, count, end, sources, levels });
  return new Map(levels);
}

function prepare(ch, a, b, g, opt) {
  const { bars, sym, tick, s } = ch;
  const frames = new Map();
  for (const field of ['steps', 'stack', 'levelLimit']) opt[field] = Math.round(opt[field]);
  const unavailable = footprintUnavailable(sym?.meta) || footprintUnavailable(s.root);
  const extend = opt.nakedPoc || opt.nakedImb || opt.nakedAuction;
  const session = opt.scale === 'Session';
  const first = extend || session ? 0 : a;
  if (!unavailable && opt.bigOnly && bars[first]?.t < sym?.bigLoadedFrom) sym.loadBig?.(bars[first].t);
  const key = [g, opt.imbRule, opt.imbRatio, opt.imbMin, opt.skipEmpty, opt.stack, opt.filter,
    opt.filterMetric, opt.filterMin, opt.search, opt.searchVolume, opt.searchDelta].join('|');
  const getFrame = i => {
    const bar = bars[i];
    if (unavailable || !hasFootprintRows(bar)) return null;
    let fr;
    if (opt.bigOnly) {
      if (!sym?.big || bar.t < sym.bigLoadedFrom || sym.bigLoading) return null;
      const src = bigRows(sym.big, bar, s.tf, s.root, tick);
      fr = grouped({}, g, opt.va / 100, groupPriceRows(src, 1));
    } else {
      // Off-screen levels need no long-lived maps for each individual price.
      fr = grouped(i < a ? {} : bar, g, opt.va / 100, fpRows(bar));
    }
    // A bar may be shared by charts with different filters. Keep each drawn
    // frame immutable for the overlay until that chart paints again.
    if (fr.analysis?.key !== key) fr.analysis = { key, cells: analyzeRows(fr, opt) };
    return { ...fr, cells: fr.analysis.cells };
  };
  const levelKey = [key, tick, s.root, s.tf, opt.bigOnly, sym?.bigLoading, opt.nakedPoc,
    opt.nakedImb, opt.nakedAuction, opt.levelLimit, unavailable].join('|');
  const levels = extend && a > 0 && a <= b ? precedingLevels(ch, a, levelKey, opt, getFrame) : new Map();
  let screen = 1, volume = 1, any = false;
  for (let i = a; i <= b; i++) {
    const fr = getFrame(i);
    if (extend && bars[i]) advanceLevels(levels, bars[i], fr, i, tick, opt);
    if (!fr) continue;
    frames.set(i, fr);
    screen = Math.max(screen, fr.maxCell);
    volume = Math.max(volume, fr.maxVolume);
    any ||= !!fr.rows.length;
  }
  const scales = session ? sessionScales(bars, s.root, s.tf, a, b, i => {
    if (i >= a) return frames.get(i);
    if (opt.bigOnly) return getFrame(i);
    if (unavailable || !hasFootprintRows(bars[i])) return null;
    return grouped(bars[i], g, opt.va / 100);
  }) : null;
  const perBar = opt.scale === 'Bar' || (opt.scale === 'Default' && opt.style === 'Full blocks');
  const scale = (i, fr) => session ? scales.get(i) : perBar ? fr.maxCell : screen;
  const note = [!unavailable && isNseSymbol(s.root) && 'estimate', opt.bigOnly && 'Big ≥ ' + (sym?.bigMin ?? '—')].filter(Boolean).join(' · ');
  const status = unavailable || (opt.bigOnly && !any ? (sym?.bigLoading ? 'Loading big trades' : 'No recorded big trades') :
    session && frames.size > scales.size ? 'Session shading needs continuous history from open' : '');
  return (ch._fpFrame = { frames, opt, levels, g, scale, volume, note, status });
}

function finish(ch, ctx, p, { levels, note, status }) {
  paintLevels(ch, ctx, p, levels);
  if (note || status) {
    ctx.fillStyle = T.text2; ctx.font = font(11, 500); ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
    ctx.fillText([note, status].filter(Boolean).join(' · '), ch.plotW - 6, p.top + p.h - 4, ch.plotW - 12);
  }
}

function blockFill(s, b, fr, opt, max) {
  if (opt.scale === 'Default' && !opt.steps) return blockColor(s, b, fr.blockRange, fr.maxDelta);
  if (!max || s === b) return null;
  return rgba(b > s ? T.fpBuy : T.fpSell, .08 + .48 * shade(Math.abs(b - s) / max, opt.steps));
}

export function drawFootprint(ch, ctx, p, a, b, geo = footprintGeometry(ch)) {
  if (!geo) return;
  const { g, rowPx } = geo;
  const tick = ch.tick, bars = ch.bars;
  const fs = rowPx >= 16 ? 11 : 10;
  const opt = studyInputs(ch.s, 'footprint');
  const blocks = opt.style === 'Full blocks';
  const mode = opt.mode, one = 1 / ch.dpr;
  const frame = prepare(ch, a, b, g, opt);
  const custom = ['Ladder', 'Columns', 'Cluster'].includes(opt.style);
  const yTopPane = p.top, yBotPane = p.top + p.h;
  ctx.textBaseline = 'middle';
  for (let i = a; i <= b; i++) {
    const bar = bars[i];
    const fr = frame.frames.get(i);
    if (!fr?.rows.length) { if (bar) ch.drawPrice(ctx, p, i, i, 'candles'); continue; }
    const maxCell = frame.scale(i, fr) || 0;
    const xc = ch.xAt(i);
    const x0 = Math.round(xc - ch.spacing / 2 + 2), x1 = Math.round(xc + ch.spacing / 2 - 2);
    const up = bar.c >= bar.o;
    const bw = blocks ? Math.max(4, Math.min(7, Math.round(ch.spacing * .055))) : Math.max(4, Math.round(ch.spacing * .1));
    const candleX = opt.candle === 'Right' ? x1 - bw : x0;
    if (opt.candle !== 'Hidden') {
      const yh = ch.py(bar.h), yl = ch.py(bar.l), yo = ch.py(bar.o), yc = ch.py(bar.c);
      ctx.fillStyle = up ? T.up : T.down;
      ctx.fillRect(candleX + Math.floor(bw / 2), yh, 1, Math.max(1, yl - yh));
      ctx.fillRect(candleX, Math.min(yo, yc), bw, Math.max(one, Math.abs(yc - yo)));
    }
    const left = x0 + (opt.candle === 'Left' ? bw + 3 : 0), right = x1 - (opt.candle === 'Right' ? bw + 3 : 0);
    const cx0 = blocks ? snapEdge(left,ch.dpr) : left, end = blocks ? snapEdge(right,ch.dpr) : right;
    const extra = !custom && opt.secondMetric !== 'None' ? (end - cx0) / 3 : 0;
    const cx1 = end - extra, mid = Math.round((cx0 + cx1) / 2), half = mid - cx0;
    const marks = [];
    const extraOpt = extra ? { ...opt, mode: opt.secondMetric } : null;
    let lowY = -Infinity;
    for (const [k, s, bu] of fr.rows) {
      const yT = snapEdge(ch.py((k + g - 0.5) * tick), ch.dpr), yB = snapEdge(ch.py((k - 0.5) * tick), ch.dpr);
      if (yB < yTopPane || yT > yBotPane) continue;
      const cell = fr.cells.get(k);
      if (!cell.visible) continue;
      const { buy: buyImb, sell: sellImb } = cell;
      marks.push([cell, yT, yB - yT]);
      if (yB > lowY) lowY = yB;
      const h = yB - yT - one;
      const ym = (yT + yB) / 2 + 0.5;
      if (extra) paintMetrics(ctx, extraOpt, k, tick, ch.decimals, s, bu, cell, cx1, yT, extra, yB-yT, maxCell, fs);
      if (custom) {
        paintMetrics(ctx, opt, k, tick, ch.decimals, s, bu, cell, cx0, yT, cx1-cx0, yB-yT, maxCell, fs);
        continue;
      }
      if (blocks) {
        const fill = blockFill(s, bu, fr, opt, maxCell);
        if (fill) { ctx.fillStyle=fill;ctx.fillRect(cx0,yT,cx1-cx0,yB-yT); }
        // Centre the complete Bid × Ask label; fit each part without crossing row edges.
        const textY=(yT+yB)/2;
        const size=Math.min(fs, Math.max(8,rowPx-2));
        ctx.font=font(size,500);ctx.textAlign='center';
        if (mode !== 'Bid x Ask') {
          const v=mode==='Delta'?bu-s:bu+s;
          ctx.fillStyle=blockTextColor(fill);ctx.fillText((mode==='Delta'&&v>0?'+':'')+fmtK(v),mid,textY,cx1-cx0-4);
        } else {
          const left=fmtK(s),right=fmtK(bu),sep=' × ';
          ctx.font=font(size,700);
          const widths=[left,sep,right].map(t=>ctx.measureText(t).width);
          const scale=Math.min(1,(cx1-cx0-4)/widths.reduce((a,b)=>a+b,0));
          let x=mid-widths.reduce((a,b)=>a+b,0)*scale/2;
          [left,sep,right].forEach((text,j)=>{
            const highlight=j===0?sellImb:j===2?buyImb:false;
            ctx.font=font(size,highlight?700:500);ctx.fillStyle=blockTextColor(fill,highlight);
            const width=widths[j]*scale;ctx.fillText(text,x+width/2,textY,width);x+=width;
          });
        }
        continue;
      }
      if (mode === 'Delta' || mode === 'Volume') {
        const v = mode === 'Delta' ? bu - s : bu + s;
        const r = maxCell ? Math.min(1, Math.abs(v) / (mode === 'Delta' ? maxCell : 2 * maxCell)) : 0;
        const col = mode === 'Delta' ? (v >= 0 ? T.fpBuy : T.fpSell) : (bu >= s ? T.fpBuy : T.fpSell);
        ctx.fillStyle = rgba(col, 0.25 + 0.6 * shade(r, opt.steps));
        if (maxCell && mode === 'Delta') { const w = Math.max(1, r * (half - 1)); ctx.fillRect(v >= 0 ? mid : mid - w, yT + one, w, h); }
        else if (maxCell) ctx.fillRect(cx0, yT + one, Math.max(1, r * (cx1 - cx0)), h);
        ctx.textAlign = 'center'; ctx.font = font(fs, 500); ctx.fillStyle = T.fpText;
        ctx.fillText((mode === 'Delta' && v > 0 ? '+' : '') + fmtK(v), mid, ym);
        continue;
      }
      // bars grow outward from the centre line
      const rs = maxCell ? s / maxCell : 0, rb = maxCell ? bu / maxCell : 0;
      if (maxCell && s) { ctx.fillStyle = rgba(T.fpSell, 0.25 + 0.6 * shade(rs, opt.steps)); const w = Math.max(1, rs * (half - 1)); ctx.fillRect(mid - w, yT + one, w, h); }
      if (maxCell && bu) { ctx.fillStyle = rgba(T.fpBuy, 0.25 + 0.6 * shade(rb, opt.steps)); const w = Math.max(1, rb * (half - 1)); ctx.fillRect(mid, yT + one, w, h); }
      if (buyImb) { ctx.fillStyle = rgba(T.fpBuy, 1); ctx.fillRect(cx1 - 2, yT + one, 2, h); }
      if (sellImb) { ctx.fillStyle = rgba(T.fpSell, 1); ctx.fillRect(cx0, yT + one, 2, h); }
      ctx.textAlign = 'center';
      ctx.font = font(fs, sellImb ? 700 : 500); ctx.fillStyle = sellImb ? T.fpSellImb : T.fpText;
      ctx.fillText(fmtK(s), (cx0 + mid) / 2, ym, half - 2);
      ctx.font = font(fs, buyImb ? 700 : 500); ctx.fillStyle = buyImb ? T.fpBuyImb : T.fpText;
      ctx.fillText(fmtK(bu), (mid + cx1) / 2, ym, cx1 - mid - 2);
    }
    // POC outline and value-area edges
    if (fr.va && opt.showPoc && fr.cells.get(fr.va.poc).visible) {
      const yT = ch.py((fr.va.poc + g - 0.5) * tick), yB = ch.py((fr.va.poc - 0.5) * tick);
      ctx.strokeStyle = T.fpPoc; ctx.lineWidth = 1;
      ctx.strokeRect(cx0 + 0.5, Math.round(yT) + 0.5, end - cx0 - 1, Math.round(yB - yT) - 1);
    }
    if (fr.va && opt.showVA && opt.filter !== 'Show only') {
      ctx.fillStyle = T.fpVA;
      ctx.fillRect(cx0, Math.round(ch.py((fr.va.vah + g - 0.5) * tick)), end - cx0, 1);
      ctx.fillRect(cx0, Math.round(ch.py((fr.va.val - 0.5) * tick)), end - cx0, 1);
    }
    for (const [cell, y, height] of marks) {
      if ((custom || (mode !== 'Bid x Ask' && (opt.imbRule !== 'Diagonal' || opt.skipEmpty || opt.stack))) && (cell.buy || cell.sell)) {
        ctx.fillStyle = T.line3;
        if (cell.buy) ctx.fillRect(end - 2, y, 2, height);
        ctx.fillStyle = T.line6;
        if (cell.sell) ctx.fillRect(cx0, y, 2, height);
      }
      markCell(ctx, cell, opt, cx0, y, end - cx0, height);
    }
    const center = Math.round((cx0 + end) / 2);
    if (opt.stats && isFinite(lowY)) paintStats(ctx, fr, center, lowY + (opt.showFooter ? 26 : 0), end - cx0);
    if (opt.showFooter && isFinite(lowY) && lowY < yBotPane - 6) {
      const d = opt.bigOnly ? fr.buy - fr.sell : bar.bv - bar.sv;
      ctx.textAlign = 'center';
      ctx.font = font(10, 600); ctx.fillStyle = d >= 0 ? T.accent : T.down;
      ctx.fillText((d > 0 ? '+' : '') + formatFootprintVolume(d, true), center, lowY + 10);
      ctx.font = font(10, 500); ctx.fillStyle = T.text2;
      ctx.fillText(formatFootprintVolume(opt.bigOnly ? fr.buy + fr.sell : bar.v, true), center, lowY + 23);
    }
  }
  finish(ch, ctx, p, frame);
}

// compact footprint for zoomed-out views: coloured cells per price row (no numbers)
export function drawFootprintCompact(ch, ctx, p, a, b) {
  const bars = ch.bars, tick = ch.tick;
  const mid = ch.inv(p, (p.lo + p.hi) / 2);
  const pxPerTick = Math.abs(ch.y(p, mid) - ch.y(p, mid + tick)) || 1;
  const opt = studyInputs(ch.s, 'footprint');
  const g = rowGroup(pxPerTick, opt.rowTicks, 2);
  const blocks = opt.style === 'Full blocks';
  const w = Math.max(1, ch.barWidth());
  const frame = prepare(ch, a, b, g, opt);
  for (let i = a; i <= b; i++) {
    const fr = frame.frames.get(i);
    const x0 = ch.snap(ch.xAt(i) - w / 2);
    if (!fr?.rows.length) { if (bars[i]) ch.drawPrice(ctx, p, i, i, 'candles'); continue; }
    const maxCell = frame.scale(i, fr) || 0;
    const max = opt.scale === 'Default' ? frame.volume : 2 * maxCell;
    for (const [k, s, bu] of fr.rows) {
      const yT = ch.py((k + g - 0.5) * tick), yB = ch.py((k - 0.5) * tick);
      if (yB < p.top || yT > p.top + p.h) continue;
      const cell = fr.cells.get(k);
      if (!cell.visible) continue;
      const tot = s + bu, r = max ? tot / max : 0, d = tot ? (bu - s) / tot : 0;
      const col = d >= 0 ? T.fpBuy : T.fpSell;
      const fill = blocks ? blockFill(s, bu, fr, opt, maxCell) : max ? rgba(col, 0.18 + 0.7 * shade(r * (0.6 + Math.abs(d)), opt.steps)) : null;
      if (cell.found || cell.highlight || cell.stacked || (opt.unfinished && cell.auction)) {
        ctx.fillStyle = cell.found ? T.line4 : cell.stacked ? T.line3 : T.line2;
        ctx.fillRect(x0, yT, w, Math.max(1, yB - yT));
        continue;
      }
      if(!fill)continue;
      ctx.fillStyle = fill;
      if (blocks) { const top=snapEdge(yT,ch.dpr),bottom=snapEdge(yB,ch.dpr),left=snapEdge(x0,ch.dpr);ctx.fillRect(left,top,snapEdge(x0+w,ch.dpr)-left,Math.max(1/ch.dpr,bottom-top)); }
      else ctx.fillRect(x0, yT, w, Math.max(1, yB - yT - (pxPerTick * g > 4 ? 1 : 0)));
    }
    if (opt.showPoc && fr.va && fr.cells.get(fr.va.poc).visible && w >= 3) {
      ctx.fillStyle = T.fpPoc;
      ctx.fillRect(x0, Math.round(ch.py(fr.va.poc * tick)), w, 1);
    }
  }
  finish(ch, ctx, p, frame);
}

// ------------------------------------------------------------------ volume profile (§10.2)
function buildProfile(bars, a, b, va = VALUE_AREA, filter = null) {
  const m = new Map();
  for (let i = a; i <= b; i++) {
    if (filter && !filter(bars[i])) continue;
    for (const [pt, s, bu] of fpRows(bars[i])) { let e = m.get(pt); if (!e) m.set(pt, e = [0, 0]); e[0] += s; e[1] += bu; }
  }
  const rows = [...m.entries()].sort((x, y) => x[0] - y[0]).map(([pt, e]) => [pt, e[0], e[1]]);
  return { rows, va: valueArea(rows, va) };
}
function sessionBounds(bars, i, root) {
  const n = bars.length, ss = sessionStart(bars[i].t, root);
  let k = i, j = i;
  while (k > 0 && sessionStart(bars[k - 1].t, root) === ss) k--;
  while (j + 1 < n && sessionStart(bars[j + 1].t, root) === ss) j++;
  return [k, j];
}
function rthFilter(ch) {
  const ses = (ch.sym.meta && ch.sym.meta.session) || {};
  const [ho, mo] = String(ses.rthOpen || (ch.s.root === 'GC' ? '08:20' : '09:30')).split(':').map(Number);
  const [hc, mc] = String(ses.rthClose || (ch.s.root === 'GC' ? '13:30' : '16:00')).split(':').map(Number);
  const o = ho * 60 + mo, c = hc * 60 + mc;
  return b => { const l = new Date(b.t + tzOffset(ses.tz || 'America/New_York', b.t)); const m = l.getUTCHours() * 60 + l.getUTCMinutes(); return m >= o && m < c; };
}

export function drawProfiles(ch, ctx, p, a, b) {
  const bars = ch.bars;
  if (!bars.length || b < a) return;
  const cache = ch._vp || (ch._vp = { sess: null, sessKey: '', vis: null, visKey: '', t1: 0, t2: 0 });
  const now = performance.now();
  const n = bars.length;
  if (ch.studyVis('svp')) {
    const o = studyInputs(ch.s, 'svp');
    const layer = ch.sessionProfile, profile = layer?.profile;
    let k = 0;
    if (layer?.range) while (k < bars.length - 1 && bars[k].t < layer.range.start) k++;
    const xs = Math.max(0, ch.xAt(k) - ch.spacing / 2);
    const right = o.side !== 'Left';
    if (profile?.rows && ch.s.tf < 86400) {
      ctx.save();
      if (profile.status === 'stale') ctx.globalAlpha = .4;
      renderProfile(ch, ctx, p, { rows: profile.rows, va: profile }, right ? ch.plotW : 0, ch.plotW * o.width / 100, right, xs, ch.plotW, o);
      ctx.restore();
    }
  }
  if (ch.studyVis('vvp')) {
    const o = studyInputs(ch.s, 'vvp');
    const key = [a, b, n, bars[0].t, o.va].join('|');
    if (!cache.vis || cache.visKey !== key || (b === n - 1 && now - cache.t2 > 300)) { cache.vis = buildProfile(bars, a, b, o.va / 100); cache.visKey = key; cache.t2 = now; }
    const right = o.side === 'Right';
    renderProfile(ch, ctx, p, cache.vis, right ? ch.plotW : 0, ch.plotW * o.width / 100, right, 0, ch.plotW, o);
  }
}

function renderProfile(ch, ctx, p, pr, xAnchor, maxW, fromRight, rangeX0, rangeX1, o = {}) {
  if (!pr.rows.length || !pr.va) return;
  const tick = ch.tick;
  const mid = ch.inv(p, (p.lo + p.hi) / 2);
  const pxPerTick = Math.abs(ch.y(p, mid) - ch.y(p, mid + tick)) || 1;
  const bin = Math.max(1, Math.ceil(3 / pxPerTick));
  const bins = new Map();
  for (const [pt, s, b] of pr.rows) {
    const k = Math.floor(pt / bin) * bin;
    let e = bins.get(k); if (!e) bins.set(k, e = [0, 0]); e[0] += s; e[1] += b;
  }
  let max = 0; for (const e of bins.values()) max = Math.max(max, e[0] + e[1]);
  const { poc, vah, val } = pr.va;
  const pocBin = Math.floor(poc / bin) * bin;
  for (const [k, e] of bins) {
    const yT = ch.y(p, (k + bin - 0.5) * tick), yB = ch.y(p, (k - 0.5) * tick);
    if (yB < p.top || yT > p.top + p.h) continue;
    const isPoc = k === pocBin;
    const inVA = k + bin - 1 >= val && k <= vah;
    const wb = e[1] / max * maxW, ws = e[0] / max * maxW;
    const h = Math.max(1, yB - yT - 1);
    const cb = isPoc ? T.vpBuyPoc : inVA ? T.vpBuy : T.vpBuyOut;
    const cs = isPoc ? T.vpSellPoc : inVA ? T.vpSell : T.vpSellOut;
    const x0 = fromRight ? xAnchor - wb - ws : xAnchor;
    ctx.fillStyle = cb; ctx.fillRect(x0, yT, wb, h);
    ctx.fillStyle = cs; ctx.fillRect(x0 + wb, yT, ws, h);
    if (h >= 5 && wb + ws > 26) {
      ctx.font = font(Math.min(11, Math.floor(h - 1)), 500); ctx.fillStyle = T.profileText; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      ctx.fillText(fmtK(e[0] + e[1]), x0 + 2, yT + h / 2 + 0.5);
    }
  }
  const line = (v, dash, color) => {
    const y = Math.round(ch.y(p, v * tick)) + 0.5;
    ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash(dash);
    ctx.beginPath(); ctx.moveTo(rangeX0, y); ctx.lineTo(rangeX1, y); ctx.stroke(); ctx.setLineDash([]);
  };
  if (o.showVA !== false) { line(vah + 0.5, [4, 3], T.vpVA); line(val - 0.5, [4, 3], T.vpVA); }
  if (o.showPoc !== false) line(poc, [], T.vpPoc);
}

// ------------------------------------------------------------------ developing session profile
export function drawDevelopingProfile(ch, ctx, p, a, b) {
  const bars = ch.bars, n = bars.length; if (!n) return;
  const o = studyInputs(ch.s, 'dsp');
  const c = ch._dsp || (ch._dsp = { key: '', poc: null, vah: null, val: null, t: 0 });
  const key = [n, bars[0].t, o.va].join('|');
  const now = performance.now();
  if (c.key !== key || now - c.t > 500) {
    const poc = new Float64Array(n).fill(NaN), vah = new Float64Array(n).fill(NaN), val = new Float64Array(n).fill(NaN);
    let ss = null, m = null;
    for (let i = 0; i < n; i++) {
      const s0 = ch.s.tf < 86400 ? sessionStart(bars[i].t, ch.s.root) : 0;
      if (s0 !== ss) { ss = s0; m = new Map(); }
      for (const [pt, s, bu] of fpRows(bars[i])) { const e = m.get(pt); if (e) { e[0] += s; e[1] += bu; } else m.set(pt, [s, bu]); }
      if (i < a - 2 || i > b + 1) continue; // only compute what is visible (the map is still accumulated)
      const rows = [...m.entries()].sort((x, y) => x[0] - y[0]).map(([pt, e]) => [pt, e[0], e[1]]);
      const va = valueArea(rows, o.va / 100);
      if (va) { poc[i] = va.poc; vah[i] = va.vah; val[i] = va.val; }
    }
    Object.assign(c, { key: key + '|' + a + '|' + b, poc, vah, val, t: now, a, b });
  }
  if (c.a > a || c.b < b) c.t = 0; // range moved: refresh next frame
  const step = (arr, color, dash) => {
    ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.setLineDash(dash); ctx.beginPath();
    let open = false;
    for (let i = a; i <= b; i++) {
      const v = arr[i]; if (!isFinite(v)) { open = false; continue; }
      const y = Math.round(ch.y(p, v * ch.tick)) + 0.5, x0 = ch.xAt(i) - ch.spacing / 2, x1 = x0 + ch.spacing;
      if (!open || (i > 0 && ch.s.tf < 86400 && sessionStart(bars[i].t, ch.s.root) !== sessionStart(bars[i - 1].t, ch.s.root))) { ctx.moveTo(x0, y); open = true; } else ctx.lineTo(x0, y);
      ctx.lineTo(x1, y);
    }
    ctx.stroke(); ctx.setLineDash([]);
  };
  if (o.showVA) { step(c.vah, T.fpVA, [4, 3]); step(c.val, T.fpVA, [4, 3]); }
  step(c.poc, T.accent, []);
}

// ------------------------------------------------------------------ delta profile
export function drawDeltaProfile(ch, ctx, p, a, b) {
  const bars = ch.bars, n = bars.length; if (!n) return;
  const o = studyInputs(ch.s, 'dprof');
  let k = a, j = b;
  if (o.range === 'Session' && ch.s.tf < 86400) [k, j] = sessionBounds(bars, b, ch.s.root);
  const pr = buildProfile(bars, k, j);
  const tick = ch.tick;
  const mid = ch.inv(p, (p.lo + p.hi) / 2);
  const pxPerTick = Math.abs(ch.y(p, mid) - ch.y(p, mid + tick)) || 1;
  const bin = Math.max(1, Math.ceil(3 / pxPerTick));
  const bins = new Map();
  for (const [pt, s, bu] of pr.rows) { const kk = Math.floor(pt / bin) * bin; bins.set(kk, (bins.get(kk) || 0) + bu - s); }
  let max = 1; for (const v of bins.values()) max = Math.max(max, Math.abs(v));
  const W = ch.plotW * o.width / 100, axis = ch.plotW - W / 2 - 6;
  ctx.fillStyle = T.neutralCell; ctx.fillRect(Math.round(axis), p.top, 1, p.h);
  for (const [kk, v] of bins) {
    const yT = ch.y(p, (kk + bin - 0.5) * tick), yB = ch.y(p, (kk - 0.5) * tick);
    if (yB < p.top || yT > p.top + p.h) continue;
    const w = Math.abs(v) / max * (W / 2), h = Math.max(1, yB - yT - 1);
    ctx.fillStyle = v >= 0 ? T.vpBuy : T.vpSell;
    ctx.fillRect(v >= 0 ? axis : axis - w, yT, w, h);
    if (h >= 7 && w > 22) { ctx.font = font(Math.min(10, h - 1), 500); ctx.fillStyle = T.profileText; ctx.textBaseline = 'middle'; ctx.textAlign = v >= 0 ? 'left' : 'right'; ctx.fillText((v > 0 ? '+' : '') + fmtK(v), v >= 0 ? axis + 3 : axis - 3, yT + h / 2 + 0.5); }
  }
}

// ------------------------------------------------------------------ order book profile (live resting liquidity)
export function drawBookProfile(ch, ctx, p) {
  const bk = ch.sym.book; if (!bk || !bk.bids) return;
  const o = studyInputs(ch.s, 'obprof');
  const tick = ch.tick, W = ch.plotW * o.width / 100;
  const depth = o.depth || 60;
  const bids = bk.bids.slice(0, depth), asks = bk.asks.slice(0, depth);
  let max = 1; for (const l of bids) max = Math.max(max, l[1]); for (const l of asks) max = Math.max(max, l[1]);
  const mid = ch.inv(p, (p.lo + p.hi) / 2);
  const pxPerTick = Math.abs(ch.y(p, mid) - ch.y(p, mid + tick)) || 1;
  const h = Math.max(1, pxPerTick - (pxPerTick > 3 ? 1 : 0));
  const draw = (ls, col) => {
    for (const [pt, size] of ls) {
      const y = ch.y(p, (pt + 0.5) * tick); if (y < p.top - h || y > p.top + p.h) continue;
      const w = size / max * W;
      ctx.fillStyle = `rgba(${col},${(0.25 + 0.55 * size / max).toFixed(3)})`;
      ctx.fillRect(ch.plotW - w, y, w, h);
      if (h >= 9 && w > 20) { ctx.font = font(Math.min(10, h - 1), 500); ctx.fillStyle = T.profileText; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(String(size), ch.plotW - 3, y + h / 2 + 0.5); }
    }
  };
  draw(bids, '217,119,87'); draw(asks, '206,206,206');
}

// ------------------------------------------------------------------ big-trade bubbles (§10.5)
export function drawBubbles(ch, ctx, p, a, b) {
  const sym = ch.sym, bars = ch.bars;
  ch._bubbles = [];
  if (!bars.length) return;
  const tA = bars[a].t, tB = bars[b].t + ch.tfms;
  if (tA < sym.bigLoadedFrom && sym.bigLoadedFrom !== Infinity) sym.loadBig(Math.max(bars[0].t, tA - 6 * 3600000));
  const big = sym.big;
  if (!big.length) return;
  let i = lowerBound(big, tA, r => r[0]);
  const hits = ch._bubbles;
  const scale = +studyInputs(ch.s, 'bubbles').scale || 1;
  const minimum=studyInputs(ch.s,'bubbles').min;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (; i < big.length && big[i][0] < tB; i++) {
    const [ts, price, size, side] = big[i];
    if(size<minimum)continue;
    const x = ch.xAtTime(ts);
    const y = ch.y(p, price);
    const r = clamp(2.2 * Math.sqrt(size) * scale, 3, 28 * scale);
    if (y < p.top - r || y > p.top + p.h + r) continue;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = side > 0 ? T.bubbleBuy : T.bubbleSell; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = side > 0 ? T.bubbleBuyStroke : T.bubbleSellStroke; ctx.stroke();
    if (r >= 10) { ctx.font = font(10, 600); ctx.fillStyle = T.bubbleText; ctx.fillText(fmtK(size), x, y + 0.5); }
    hits.push({ x, y, r, row: big[i] });
  }
}

// ------------------------------------------------------------------ CVD pane (§10.4)
export function cvdRange(ch, a, b) {
  const bars = ch.bars; let lo = Infinity, hi = -Infinity;
  for (let i = a; i <= b; i++) { const x = bars[i]; if (!Number.isFinite(x.cvd)) continue; lo = Math.min(lo, x.cvo, x.cvd); hi = Math.max(hi, x.cvo, x.cvd); }
  return isFinite(lo) ? [lo, hi] : null;
}
export function drawCVDPane(ch, ctx, p, a, b) {
  const bars = ch.bars;
  const z = ch.y(p, 0);
  if (z > p.top && z < p.top + p.h) {
    ctx.strokeStyle = T.zero; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(0, Math.round(z) + 0.5); ctx.lineTo(ch.plotW, Math.round(z) + 0.5); ctx.stroke(); ctx.setLineDash([]);
  }
  if (studyInputs(ch.s, 'cvd').style === 'Line') {
    ctx.strokeStyle = T.accent; ctx.lineWidth = 1.5; ctx.beginPath();
    let open = false;
    for (let i = a; i <= b; i++) {
      const x = bars[i]; if (!Number.isFinite(x.cvd)) continue;
      const brk = i > 0 && x.cvo === 0;
      const X = ch.xAt(i), Y = ch.y(p, x.cvd);
      if (!open || brk) { ctx.moveTo(X, Y); open = true; } else ctx.lineTo(X, Y);
    }
    ctx.stroke();
    return;
  }
  const w = Math.max(1 / ch.dpr, ch.barWidth());
  const up = new Path2D(), dn = new Path2D();
  for (let i = a; i <= b; i++) {
    const x = bars[i]; if (!Number.isFinite(x.cvd)) continue;
    const xc = ch.xAt(i);
    const y0 = ch.y(p, x.cvo), y1 = ch.y(p, x.cvd);
    (x.cvd >= x.cvo ? up : dn).rect(ch.snap(xc - w / 2), Math.min(y0, y1), w, Math.max(1 / ch.dpr, Math.abs(y1 - y0)));
  }
  ctx.fillStyle = T.cvdUp; ctx.fill(up);
  ctx.fillStyle = T.cvdDown; ctx.fill(dn);
}
export { fmtVol };
