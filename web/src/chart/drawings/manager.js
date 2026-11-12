// The drawing manager for one chart. Keeps the item list in the chart-settings slot, builds
// pixel shapes from (time, price) anchors, and handles selection, creation, snapping and undo.
import { T, font } from '../theme.js';
import { clamp, fmtPrice, fmtHMS } from '../../util.js';
import { ICONS } from '../../icons.js';
import { toolDef, defaultItem, TOOLS } from './types.js';
import {
  normalizeList, visibleOnTf, serialize, deserialize, readLegacy,
  newId, cloneItem, initialStyle, applyStyle,
} from './store.js';
import { drawShapes, roundRect } from './render.js';
import { hitShapes, shapesBBox } from './hit.js';
import { defaultLevels } from './levels.js';
import { vwapPoints } from './volume.js';
import { QuickBar } from './quickbar.js';
import { openDrawingSettings } from './settings-dialog.js';
import { constrainAngle, dist } from './geometry.js';
import { rectangleHandles, resizeRectangle, rectangleCursor } from './rectangle.js';

// Loading the drawing manager must not open a market-data connection (including in tests).
const profileRequest = params => import('../../data/hub.js').then(({ API }) => API('profile', params));
const baseType = item => toolDef(item.type)?.baseId || item.baseId || item.type;

const PRICE_TAG = new Set(['hline', 'hray', 'crossLine', 'priceLabel', 'priceNote']);
const TEXT_TOOLS = new Set(['text', 'anchoredText', 'note', 'anchoredNote', 'callout', 'priceNote', 'signpost', 'comment', 'emoji']);

export class Drawings {
  constructor(ch) {
    this.ch = ch;
    this.items = [];
    this.sel = null;
    this.hover = null;
    this.creating = null;
    this.drag = null;
    this.measure = null;
    this.images = new Map();
    this.icons = new Map();
    this.profiles = new Map();
    this.vwaps = new Map();
    this.root = null;
    this.snapshot = '[]';
    this.tbPos = null;
    this.tbFor = null;
    this.quick = new QuickBar(this);
    this.gen = 0;
  }
  get app() { return this.ch.app; }
  get s() { return this.ch.s; }
  get tick() { return this.ch.tick; }
  get decimals() { return this.ch.decimals; }

  // ------------------------------------------------------------------ persistence
  load() {
    const s = this.ch.s, root = s.root;
    s.drawingsBySymbol = s.drawingsBySymbol || {};
    if (this.root && this.root !== root) s.drawingsBySymbol[this.root] = Array.isArray(s.drawings) ? s.drawings : [];
    let list = s.drawingsBySymbol[root];
    if (!Array.isArray(list)) {
      const legacy = readLegacy(root);
      list = Array.isArray(s.drawings) && !this.root ? s.drawings : legacy;
    }
    list = normalizeList(list);
    s.drawings = list;
    s.drawingsBySymbol[root] = list;
    this.items = list;
    this.root = root;
    this.gen++;
    this.sel = null; this.creating = null; this.measure = null; this.drag = null; this.hover = null;
    this.tbPos = null; this.tbFor = null;
    this.profiles.clear(); this.vwaps.clear();
    this.snapshot = serialize(this.items);
    this.quick.hide();
  }
  reloadFromStore() { const sel = this.sel && this.sel.id; this.load(); this.sel = this.items.find(d => d.id === sel) || null; this.ch.invalidate(); }
  save() {
    const json = serialize(this.items);
    if (json !== this.snapshot) {
      this.app.recordDrawing && this.app.recordDrawing(this.ch, this.snapshot, json, this.root);
      this.snapshot = json;
    }
    this.s.drawings = this.items;
    this.s.drawingsBySymbol = this.s.drawingsBySymbol || {};
    this.s.drawingsBySymbol[this.root] = this.items;
    this.ch.emit('settings');
    this.app.emit && this.app.emit('drawings', this.ch);
  }
  applyJSON(json, root = this.root) {
    const list = deserialize(json);
    this.s.drawingsBySymbol = this.s.drawingsBySymbol || {};
    this.s.drawingsBySymbol[root] = list;
    if (root !== this.root) { this.ch.emit('settings'); return; }
    this.items = list;
    this.s.drawings = list;
    this.s.drawingsBySymbol = this.s.drawingsBySymbol || {};
    this.s.drawingsBySymbol[this.root] = list;
    this.snapshot = serialize(list);
    this.sel = null; this.creating = null; this.measure = null; this.drag = null; this.hover = null;
    this.profiles.clear(); this.vwaps.clear();
    this.quick.hide();
    this.ch.invalidate();
    this.ch.emit('settings');
    this.app.emit && this.app.emit('drawings', this.ch);
  }

  // ------------------------------------------------------------------ coordinates
  toPt(x, y, snap = true) {
    const ch = this.ch;
    const price = ch.vAtY(ch.panes[0], y);
    const t = ch.timeAtX(x);
    let p = snap ? this.snapAt(x, price, y) : price;
    p = Math.round(p / this.tick) * this.tick;
    return { t, p: +p.toFixed(8) };
  }
  // magnet: weak snaps within 12 px, strong always snaps to the nearest OHLC
  snapAt(x, price, y) {
    const mode = this.app.magnet;
    if (!mode) return price;
    const ch = this.ch, i = clamp(Math.round(ch.idxAtX(x)), 0, ch.bars.length - 1), b = ch.bars[i];
    if (!b) return price;
    let best = price, bd = Infinity;
    for (const v of [b.o, b.h, b.l, b.c]) { const d = Math.abs(ch.py(v) - y); if (d < bd) { bd = d; best = v; } }
    if (mode === 'strong' || bd <= 12) return best;
    return price;
  }
  snapPrice(i, price, y) {
    const b = this.ch.bars[i];
    if (!b) return null;
    let best = null, bd = Infinity;
    for (const v of [b.o, b.h, b.l, b.c]) { const d = Math.abs(this.ch.py(v) - y); if (d < bd) { bd = d; best = v; } }
    const limit = this.app.magnet === 'strong' ? Infinity : 12;
    return bd <= limit ? best : null;
  }
  xy(pt) { const ch = this.ch; return [ch.xAtTime(pt.t), ch.py(pt.p)]; }

  buildCtx() {
    const ch = this.ch;
    return {
      W: ch.plotW, H: ch.plotH, barW: ch.spacing,
      tick: ch.tick, pointValue: ch.meta?.pointValue || 0, decimals: ch.decimals,
      symbol: ch.s.root,
      bars: ch.bars,
      priceAt: y => ch.vAtY(ch.panes[0], y),
      yAtPrice: p => ch.py(p),
      xAtTime: t => ch.xAtTime(t),
      timeLabel: x => fmtHMS(ch.timeAtX(x), this.app.tz),
      upColor: T.up, downColor: T.down,
    };
  }
  buildItem(item, ptsOverride) {
    const def = toolDef(item.type) || toolDef(item.baseId);
    if (!def) return [];
    if (!visibleOnTf(item, this.ch.s.tf)) return [];
    const pts = (ptsOverride || item.pts).map(p => this.xy(p));
    if (!pts.length) return [];
    if (def.anchors === 'free' && pts.length < 2) return [];
    const ctx = this.buildCtx();
    if (item.type === 'fixedRangeProfile') ctx.profile = this.profileFor(item);
    if (item.type === 'anchoredVwap') ctx.vwap = this.vwapFor(item);
    try { return def.build(pts, ctx, item) || []; } catch (e) { console.warn('drawing', item.type, e); return []; }
  }
  // which shapes are hit by a chart position
  hit(pos) {
    if (this.app.hideDrawings) return null;
    for (let k = this.items.length - 1; k >= 0; k--) {
      const item = this.items[k];
      if (!visibleOnTf(item, this.ch.s.tf)) continue;
      const P = item.pts.map(p => this.xy(p));
      const handles = baseType(item) === 'rect' ? rectangleHandles(P) : P.map((xy, id) => ({ xy, id }));
      for (const h of handles) if (Math.hypot(pos.x - h.xy[0], pos.y - h.xy[1]) < 8) return { item, handle: h.id };
      const shapes = this.buildItem(item);
      const h = hitShapes(shapes, [pos.x, pos.y], 6);
      if (h) return { item, handle: null, shape: h.shape };
    }
    return null;
  }

  // ------------------------------------------------------------------ data-backed tools
  profileFor(item) {
    if (item.pts.length < 2) return null;
    const from = Math.round(Math.min(item.pts[0].t, item.pts[1].t));
    const to = Math.round(Math.max(item.pts[0].t, item.pts[1].t));
    const key = from + '|' + to;
    let rec = this.profiles.get(item.id);
    if (rec && (rec.key === key || rec.pending)) return rec;
    rec = { key, pending: true, rows: null };
    this.profiles.set(item.id, rec);
    const symbol = this.ch.s.root, gen = this.gen;
    profileRequest({ symbol, from, to, va: 0.7 }).then(r => {
      if (gen !== this.gen) return;
      rec.pending = false;
      rec.rows = r.rows || [];
      rec.poc = r.poc; rec.vah = r.vah; rec.val = r.val; rec.total = r.total;
      rec.tick = r.tick || this.ch.tick;
      this.ch.invalidate();
      this.app.emit && this.app.emit('drawings', this.ch);
    }).catch(() => {
      rec.pending = false; rec.rows = []; rec.error = 'Volume profile unavailable for this range';
      item.profileError = rec.error;
      this.ch.invalidate();
    });
    return rec;
  }
  vwapFor(item) {
    if (item.pts.length < 1) return null;
    const bars = this.ch.bars;
    if (!bars.length) return null;
    const from = Math.min(item.pts[0].t, item.pts[1] ? item.pts[1].t : Infinity);
    const to = item.pts[1] ? Math.max(item.pts[0].t, item.pts[1].t) : Infinity;
    const list = bars.filter(b => b.t >= from - 1 && b.t <= to);
    const key = item.id + '|' + from + '|' + to + '|' + bars.length + '|' + (bars[bars.length - 1]?.c);
    let rec = this.vwaps.get(item.id);
    if (rec && rec.key === key) return rec;
    const ch = this.ch;
    const v = vwapPoints(list, t => ch.xAtTime(t), p => ch.py(p));
    rec = { key, points: v.points, sd: v.sd };
    this.vwaps.set(item.id, rec);
    return rec;
  }

  // ------------------------------------------------------------------ images and icons
  imageFor(src) {
    if (!src) return null;
    let img = this.images.get(src);
    if (!img) {
      img = new Image();
      img.onload = () => this.ch.invalidate();
      img.onerror = () => this.ch.invalidate();
      img.src = src;
      this.images.set(src, img);
    }
    return img;
  }
  iconFor(name, color = '#e6e7ec', size = 24) {
    const key = name + '|' + color + '|' + size;
    let img = this.icons.get(key);
    if (!img) {
      const body = ICONS[name] || ICONS.star || '';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
      img = new Image();
      img.onload = () => this.ch.invalidate();
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      this.icons.set(key, img);
    }
    return img;
  }
  get env() { return { imageFor: s => this.imageFor(s), iconFor: (n, c, sz) => this.iconFor(n, c, sz) }; }

  // ------------------------------------------------------------------ creation
  onDown(pos, e) {
    const ch = this.ch;
    if (pos.y < ch.panes[0].top || pos.y > ch.panes[0].top + ch.panes[0].h) return false;
    const tool = this.app.tool;
    if (this.measure) { this.measure = null; this.ch.invalidate(); if (tool === 'cursor') return true; }
    if (this.creating) { this.addCreatePoint(pos, e); return true; }
    if (tool === 'measure') {
      const pt = this.toPt(pos.x, pos.y);
      this.creating = { item: defaultItem('measure', [pt, { ...pt }]), def: TOOLS.measure, committed: [pt], live: pt, kind: 'measure' };
      this.downAt = pos; this.drag = { kind: 'create' };
      this.ch.invalidate();
      return true;
    }
    if (tool && tool !== 'cursor') {
      const pt = this.toPt(pos.x, pos.y);
      const def = toolDef(tool);
      if (!def) return false;
      const item = defaultItem(tool, [pt]);
      const stored = initialStyle(tool);
      if (stored) applyStyle(item, stored);
      this.creating = { item, def, committed: [pt], live: pt, kind: def.anchors === 'free' ? 'free' : 'shape' };
      this.downAt = pos;
      this.drag = { kind: 'create' };
      if (def.anchors === 'free') item.pts = [pt];
      if (def.anchors === 1) { this.finishCreate(); return true; }
      this.ch.invalidate();
      return true;
    }
    if (this.app.hideDrawings) return false;
    const h = this.hit(pos);
    if (h) {
      let item = h.item;
      if (e && e.altKey && !this.app.lockDrawings && !item.locked && !item.readonly) { // Alt-drag clones the drawing
        const copy = cloneItem(item);
        this.items.push(copy); this.sel = copy; item = copy;
        this.tbPos = null; this.tbFor = null;
        this.drag = { kind: 'move', start: this.toPt(pos.x, pos.y, false), orig: item.pts.map(p => ({ ...p })), clone: true, source: h.item };
        this.ch.invalidate();
        return true;
      }
      this.sel = item; this.tbPos = null; this.tbFor = null;
      if (!this.app.lockDrawings && !item.locked && !item.readonly) {
        this.drag = { kind: h.handle != null ? 'handle' : 'move', handle: h.handle, start: this.toPt(pos.x, pos.y, false), orig: item.pts.map(p => ({ ...p })) };
      }
      this.ch.invalidate();
      this.app.emit && this.app.emit('drawings', this.ch);
      return true;
    }
    if (this.sel) { this.sel = null; this.ch.invalidate(); this.app.emit && this.app.emit('drawings', this.ch); }
    return false;
  }
  // a click while creating: commit the live anchor, finish when the tool has all its points
  addCreatePoint(pos, e) {
    const c = this.creating;
    const pt = this.toPt(pos.x, pos.y);
    if (c.def.anchors === 'free') { c.item.pts.push(pt); this.ch.invalidate(); return; }
    const need = typeof c.def.anchors === 'number' ? c.def.anchors : null;
    const close = c.committed.length >= 2 && dist(this.xy(c.committed[0]), [pos.x, pos.y]) < 10;
    if (c.committed.length === 1) {
      c.committed.push(pt);
    } else if (need && c.committed.length >= need) {
      this.finishCreate(); return;
    } else if (c.def.anchors === 'n' && close && c.committed.length >= (c.def.minAnchors || 3)) {
      this.finishCreate(); return;
    } else {
      c.committed.push(pt);
    }
    c.live = pt;
    if (need && c.committed.length >= need) this.finishCreate();
    else this.ch.invalidate();
    void e;
  }
  onMove(pos, e) {
    const d = this.drag;
    if (!d) return;
    const c = this.creating;
    if (d.kind === 'create' && c) {
      let pt = this.toPt(pos.x, pos.y);
      if (c.kind === 'free') { c.item.pts.push(pt); this.ch.invalidate(); return; }
      if (e && e.shiftKey && c.committed.length) pt = this.constrain(c.committed[c.committed.length - 1], pos, e);
      c.live = pt;
      this.ch.invalidate();
      return;
    }
    if (d.kind === 'handle' && this.sel) {
      let pt = this.toPt(pos.x, pos.y);
      if (baseType(this.sel) === 'rect' && typeof d.handle === 'string') {
        this.sel.pts = resizeRectangle(d.orig, d.handle, pt);
        this.tbPos = null; this.tbFor = null; this.ch.invalidate();
        return;
      }
      if (e && e.shiftKey && this.sel.pts.length > 1) {
        const other = this.sel.pts[d.handle === 0 ? 1 : 0];
        pt = this.constrain(other, pos, e);
      }
      this.sel.pts[d.handle] = pt;
      this.tbPos = null; this.tbFor = null;
      this.ch.invalidate();
    } else if (d.kind === 'move' && this.sel) {
      const cur = this.toPt(pos.x, pos.y, false);
      const dt = cur.t - d.start.t, dp = cur.p - d.start.p;
      let pts = d.orig.map(p => ({ t: p.t + dt, p: +(p.p + dp).toFixed(8) }));
      this.sel.pts = pts;
      this.tbPos = null; this.tbFor = null;
      this.ch.invalidate();
    }
  }
  onUp(pos) {
    const d = this.drag; this.drag = null;
    if (!d) return;
    if (d.kind === 'create' && this.creating) {
      const c = this.creating;
      if (c.kind === 'free') { if (c.item.pts.length > 1) this.finishCreate(); else this.cancel(); return; }
      const moved = Math.hypot(pos.x - this.downAt.x, pos.y - this.downAt.y) > 4;
      const need = typeof c.def.anchors === 'number' ? c.def.anchors : null;
      if (moved) {
        const pt = c.live || this.toPt(pos.x, pos.y);
        const last = c.committed[c.committed.length - 1];
        if (!last || last.t !== pt.t || last.p !== pt.p) c.committed.push(pt);
        if (need && c.committed.length >= need) this.finishCreate();
        else this.ch.invalidate();
      }
      return;
    }
    if (d.kind === 'handle' || d.kind === 'move') {
      this.tbPos = null; this.tbFor = null;
      this.save();
      this.ch.invalidate();
    }
  }
  constrain(origin, pos, e) {
    const originXY = this.xy(origin);
    const target = [pos.x, pos.y];
    const c = constrainAngle(originXY, target, e.altKey ? 15 : 45);
    return this.toPt(c[0], c[1], true);
  }
  pricePerPixel() {
    const p = this.ch.panes[0];
    return Math.abs(this.ch.vAtY(p, 0) - this.ch.vAtY(p, 100)) / 100;
  }
  finishCreate() {
    const c = this.creating;
    if (!c) return;
    const required = typeof c.def.anchors === 'number' ? c.def.anchors : c.def.anchors === 'free' ? 2 : c.def.minAnchors || 2;
    const count = c.kind === 'free' ? c.item.pts.length : c.committed.length;
    if (count < required) return false;
    this.creating = null;
    const item = c.item;
    if (c.kind === 'free') { if (!item.pts.length) return; }
    else {
      const need = typeof c.def.anchors === 'number' ? c.def.anchors : Math.max(c.def.minAnchors || 3, c.committed.length);
      let pts = c.committed.slice(0, need);
      if (c.def.anchors === 'n') pts = c.committed.slice();
      item.pts = pts.map(p => ({ t: p.t, p: p.p }));
    }
    if (!item.pts.length) return;
    if (c.def.anchors === 'n' && item.pts.length < (c.def.minAnchors || 2)) { this.ch.invalidate(); return; }
    if (item.type === 'measure') { this.measure = item; this.doneTool(); this.ch.invalidate(); return; }
    if (baseType(item) === 'barPattern' && item.pts.length >= 2) {
      const from = Math.min(item.pts[0].t, item.pts[1].t), to = Math.max(item.pts[0].t, item.pts[1].t);
      item.pattern = chSafePattern(this.ch.bars.filter(b => b.t >= from && b.t <= to));
    }
    if (!item.id) item.id = newId();
    this.items.push(item);
    this.sel = item;
    this.save();
    this.doneTool();
    this.ch.invalidate();
    this.app.emit && this.app.emit('drawings', this.ch);
    // image and icon tools ask for their source right away
    if (item.type === 'image' && !item.src) this.askImage(item);
    if (item.type === 'iconMark' && !item.icon) this.askIcon(item);
    if (TEXT_TOOLS.has(item.type) && c.def.anchors === 1) this.editText(item, false);
  }
  cancel() {
    if (this.drag && this.sel) {
      if (this.drag.clone) {
        this.items = this.items.filter(d => d !== this.sel);
        this.sel = this.drag.source || null;
        this.s.drawings = this.items;
        this.s.drawingsBySymbol[this.root] = this.items;
      }
      else if (this.drag.orig) this.sel.pts = this.drag.orig.map(p => ({ ...p }));
    }
    if (this.creating) {
      if (this.creating.item && this.creating.kind !== 'measure' && this.items.includes(this.creating.item)) this.items = this.items.filter(d => d !== this.creating.item);
      this.creating = null;
    }
    this.measure = null; this.drag = null;
    this.ch.invalidate();
  }
  doneTool() { if (!this.app.stayInDrawMode) this.app.setTool('cursor'); }

  // ------------------------------------------------------------------ item ops
  add(d) { d.id = d.id || newId(); this.items.push(d); this.sel = d; this.save(); this.ch.invalidate(); }
  deleteSelected() {
    if (!this.sel) return false;
    this.items = this.items.filter(d => d !== this.sel);
    this.sel = null; this.tbPos = null; this.tbFor = null;
    this.save(); this.quick.hide(); this.ch.invalidate();
    this.app.emit && this.app.emit('drawings', this.ch);
    return true;
  }
  removeItem(item) {
    if (!item) return;
    this.items = this.items.filter(d => d !== item);
    if (this.sel === item) { this.sel = null; this.quick.hide(); }
    this.save(); this.ch.invalidate();
    this.app.emit && this.app.emit('drawings', this.ch);
  }
  clearAll() {
    this.items = []; this.sel = null; this.measure = null; this.creating = null;
    this.quick.hide(); this.save(); this.ch.invalidate();
    this.app.emit && this.app.emit('drawings', this.ch);
  }
  select(item) {
    if (!item) return;
    this.sel = item; this.tbPos = null; this.tbFor = null;
    this.ch.invalidate();
    this.app.emit && this.app.emit('drawings', this.ch);
  }
  selectById(id) { this.select(this.items.find(d => d.id === +id)); }
  scrollTo(item) {
    if (!item) return;
    const times = item.pts.map(p => p.t);
    const t = (Math.min(...times) + Math.max(...times)) / 2;
    this.app.focusTime && this.app.focusTime(t);
    this.select(item);
  }
  rename(item, name) { item.name = String(name || '').slice(0, 60) || item.name; this.save(); }
  toggleHidden(item) { item.hidden = !item.hidden; this.save(); this.ch.invalidate(); }
  toggleLocked(item) { item.locked = !item.locked; this.save(); }
  applyTemplate(item, style) { applyStyle(item, style); this.save(); this.ch.invalidate(); }

  openSettings(item = this.sel) {
    if (!item) return;
    openDrawingSettings(this, item);
  }
  askImage(item) {
    import('./image-dialog.js').then(m => m.openImageDialog(this, item)).catch(() => {});
  }
  askIcon(item) {
    import('./image-dialog.js').then(m => m.openIconDialog(this, item)).catch(() => {});
  }

  editText(item, isNew) {
    if (!item) return;
    const at = item.pts[item.type === 'anchoredText' || item.type === 'callout' || item.type === 'anchoredNote' ? 1 : 0] || item.pts[0];
    const [x, y] = this.xy(at);
    const inp = document.createElement('textarea');
    inp.className = 'draw-text-input'; inp.value = item.text || ''; inp.placeholder = 'Text'; inp.rows = 1;
    inp.style.left = clamp(Math.round(x), 4, this.ch.plotW - 180) + 'px';
    inp.style.top = clamp(Math.round(y - 18), 4, this.ch.plotH - 40) + 'px';
    this.ch.el.append(inp);
    inp.focus(); inp.select();
    let done = false;
    const outside = e => { if (!inp.contains(e.target)) commit(true); };
    const commit = ok => {
      if (done) return; done = true;
      document.removeEventListener('pointerdown', outside, true);
      const v = inp.value.replace(/\s+$/, ''); inp.remove();
      if (!ok) { if (isNew && !item.text) this.removeItem(item); return; }
      if (!v) { this.removeItem(item); return; }
      item.text = v;
      this.save(); this.ch.invalidate();
      this.app.emit && this.app.emit('drawings', this.ch);
    };
    // the chart takes focus back on click, so commit on a click outside instead of on blur
    setTimeout(() => { if (!done) document.addEventListener('pointerdown', outside, true); }, 0);
    inp.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(true); }
      if (e.key === 'Escape') commit(false);
    });
  }
  onDblClick(pos) {
    const h = this.hit(pos);
    if (!h) return;
    const item = h.item;
    this.select(item);
    if (TEXT_TOOLS.has(item.type)) this.editText(item, false);
    else this.openSettings(item);
  }
  onHover(pos) {
    if (this.drag) return;
    // click-click drawing: the preview follows the cursor between clicks
    if (this.creating) {
      const c = this.creating;
      if (c.kind !== 'free') {
        const pt = this.toPt(pos.x, pos.y);
        c.live = pt;
        this.ch.invalidate();
      }
      return;
    }
    if (this.app.hideDrawings) { this.hover = null; return; }
    const h = this.hit(pos);
    const changed = (h && h.item) !== (this.hover && this.hover.item);
    this.hover = h;
    if (changed) this.ch.invalidate();
  }
  cursor() {
    if (this.creating) return 'crosshair';
    if (!this.hover) return null;
    if (this.hover.item.locked || this.app.lockDrawings || this.hover.item.readonly) return 'default';
    if (baseType(this.hover.item) === 'rect' && typeof this.hover.handle === 'string') return rectangleCursor(this.hover.handle);
    return this.hover.handle != null ? 'pointer' : 'move';
  }

  // ------------------------------------------------------------------ rendering
  draw(ctx, p) {
    if (!this.app.hideDrawings) {
      for (const item of this.items) {
        if (!visibleOnTf(item, this.ch.s.tf)) continue;
        const shapes = this.buildItem(item);
        if (!shapes.length) continue;
        const faded = item === this.sel || item === (this.hover && this.hover.item);
        drawShapes(ctx, shapes, item, this.env);
        if (faded) this.drawSelection(ctx, item, shapes);
      }
    }
    if (this.creating) this.drawCreating(ctx);
    if (this.measure) drawShapes(ctx, this.buildItem(this.measure), this.measure, this.env);
    this.quick.update();
    void p;
  }
  drawSelection(ctx, item, shapes) {
    const points = item.pts.map(pt => this.xy(pt));
    const P = baseType(item) === 'rect' ? rectangleHandles(points).map(h => h.xy) : points;
    ctx.save();
    ctx.lineWidth = 1.5;
    for (const q of P) {
      ctx.beginPath(); ctx.arc(q[0], q[1], 4.5, 0, Math.PI * 2);
      ctx.fillStyle = T.bg; ctx.fill();
      ctx.strokeStyle = item.locked ? T.text2 : (item.color || T.drawingSel || T.drawing);
      ctx.stroke();
    }
    if (item.locked) {
      const b = shapesBBox(shapes);
      ctx.fillStyle = T.text2; ctx.font = font(10, 600);
      ctx.fillText('locked', b.x0, b.y0 - 6);
    }
    ctx.restore();
  }
  drawCreating(ctx) {
    const c = this.creating;
    if (!c) return;
    const pts = c.item.pts.slice();
    if (c.kind !== 'free') {
      const anchors = c.committed.slice();
      if (c.live) anchors.push(c.live);
      const preview = { ...c.item, pts: anchors };
      const def = c.def;
      const mapped = anchors.map(p => this.xy(p));
      if (mapped.length) {
        const shapes = (() => { try { return def.build(mapped, this.buildCtx(), preview) || []; } catch { return []; } })();
        ctx.save(); ctx.globalAlpha = 0.9;
        drawShapes(ctx, shapes, preview, this.env);
        ctx.restore();
      }
      for (const q of mapped) {
        ctx.beginPath(); ctx.arc(q[0], q[1], 3.5, 0, Math.PI * 2);
        ctx.fillStyle = T.drawing; ctx.fill();
      }
      if (c.live) {
        const [x, y] = this.xy(c.live);
        ctx.fillStyle = T.text2; ctx.font = font(10, 500); ctx.textAlign = 'left';
        const price = this.ch.vAtY(this.ch.panes[0], y);
        ctx.fillText(fmtPrice(price, this.decimals), clamp(x + 10, 4, this.ch.plotW - 70), clamp(y - 8, 12, this.ch.plotH - 6));
      }
    }
    void pts;
  }
  drawPreview() { /* live previews are drawn on the main canvas */ }
  drawAxisLabels(ctx) {
    if (this.app.hideDrawings) return;
    const ch = this.ch;
    for (const item of this.items) {
      if (!visibleOnTf(item, ch.s.tf)) continue;
      const isPrice = PRICE_TAG.has(item.type);
      if (!isPrice && item !== this.sel) continue;
      const anchors = isPrice ? [item.pts[0]] : (item === this.sel ? item.pts : []);
      for (const pt of anchors) {
        if (!pt) continue;
        const y = ch.py(pt.p);
        if (y < 0 || y > ch.panes[0].h) continue;
        ctx.fillStyle = item.color || T.drawing;
        roundRect(ctx, ch.plotW + 3, y - 9, 74, 18, 3); ctx.fill();
        ctx.fillStyle = '#0d0d0f'; ctx.font = font(11, 600); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(fmtPrice(pt.p, ch.decimals), ch.plotW + 8, y);
      }
    }
  }

  // ------------------------------------------------------------------ quick bar
  updateToolbar() { this.quick.update(); }
  hideToolbar() { this.quick.hide(); }

  // ------------------------------------------------------------------ objects panel helpers
  listForPanel() {
    return this.items.map(item => ({ item, visible: visibleOnTf(item, this.ch.s.tf), selected: item === this.sel }));
  }
  label(item) {
    const def = toolDef(item.type);
    return item.name || (def && def.name) || item.type;
  }
  iconForType(item) {
    const def = toolDef(item.type);
    return (def && ICONS[def.icon] && def.icon) || 'square';
  }
  levelsFor(item) { return item.levels || defaultLevels(item.type); }
}

function chSafePattern(bars) {
  return bars.slice(0, 500).map(({ o, h, l, c }) => ({ o, h, l, c }));
}
