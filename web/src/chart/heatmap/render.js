import { T, font, HEAT_LUT } from '../theme.js';
import { fmtPrice, fmtHMS } from '../../util.js';
import { heatV } from './scale.js';

export function palette(name) {
  return [T.fpBuy, T.fpSell].map(side => {
    const lut = new Uint8ClampedArray(HEAT_LUT);
    for (let v = 0; v < 256; v++) {
      const i = v * 4;
      if (name === 'One tone' || name === 'Two tone') {
        lut.set(name === 'One tone' ? T.fpBuy : side, i);
        lut[i + 3] *= v / 255;
      } else lut[i + 3] *= Math.min(1, 0.3 + v / 255 * 1.4);
    }
    return lut;
  });
}

// Keep both sides: a price can trade through the spread during an aggregate window.
// Allocate only the covered price span, with spare ticks for movement in live frames.
function merge(old, levels, img) {
  let lo = old?.lo ?? Infinity, hi = old?.hi ?? -Infinity;
  for (const [pt, size] of levels) {
    if (!(size > 0) || pt < img.lo || pt > img.hi) continue;
    lo = Math.min(lo, pt); hi = Math.max(hi, pt);
  }
  if (hi < lo) return null;
  let data = old;
  if (!old || lo < old.lo || hi > old.hi) {
    lo = Math.max(img.lo, lo - 8); hi = Math.min(img.hi, hi + 8);
    data = { lo, hi, sizes: new Float64Array(hi - lo + 1) };
    if (old) data.sizes.set(old.sizes, old.lo - lo);
  }
  for (const [pt, size] of levels) {
    const i = pt - data.lo;
    if (size > data.sizes[i]) data.sizes[i] = size;
  }
  return data;
}

export function record(img, c, { b = [], a = [] }) {
  const prev = img.books[c];
  img.books[c] = [merge(prev?.[0], b, img), merge(prev?.[1], a, img)];
  let bid = -Infinity, ask = Infinity;
  for (const [pt, size] of b) if (size > 0) bid = Math.max(bid, pt);
  for (const [pt, size] of a) if (size > 0) ask = Math.min(ask, pt);
  img.bestB[c] = Number.isFinite(bid) ? bid : NaN;
  img.bestA[c] = Number.isFinite(ask) ? ask : NaN;
  img.cols = Math.max(img.cols, c + 1);
  img.tEnd = img.t0 + img.cols * img.res;
}

const sizeAt = (side, pt) => side?.sizes[pt - side.lo] || 0;

export function raster(img, start = 0, width = img.W) {
  const id = img.cx.createImageData(width, img.rows);
  for (let c = start; c < start + width; c++) {
    const book = img.books[c];
    if (!book) continue;
    for (let s = 0; s < 2; s++) {
      const side = book[s], lut = img.lut[s];
      if (!side) continue;
      for (let i = 0; i < side.sizes.length; i++) {
        const size = side.sizes[i], pt = side.lo + i;
        if (size <= img.scale.floor || (s && size <= sizeAt(book[0], pt))) continue;
        const v = heatV(size, img.scale) * 4;
        const o = ((img.hi - pt) * width + c - start) * 4;
        id.data[o] = lut[v]; id.data[o + 1] = lut[v + 1];
        id.data[o + 2] = lut[v + 2]; id.data[o + 3] = lut[v + 3];
      }
    }
  }
  img.cx.putImageData(id, start, 0);
}

// Below a few pixels a bead is indistinguishable from a pixel. Keep the fast bitmap path.
export function drawCells(ctx, img, opt, c0, c1, top, bot, dx, dy, w, h, alpha) {
  const beads = opt.style === 'Beads' && Math.min(w, h) >= 4;
  const labels = opt.values && h >= 13 && w >= 12;
  if (!beads) ctx.drawImage(img.canvas, c0, img.hi - top, c1 - c0, top - bot + 1, dx, dy, (c1 - c0) * w, (top - bot + 1) * h);
  if (!beads && !labels) return;
  ctx.save();
  ctx.beginPath(); ctx.rect(dx, dy, (c1 - c0) * w, (top - bot + 1) * h); ctx.clip();
  ctx.font = font(11, 600); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let c = Math.floor(c0); c < c1; c++) {
    const book = img.books[c];
    if (!book) continue;
    const x = dx + (c + 0.5 - c0) * w;
    for (let pt = top; pt >= bot; pt--) {
      const bid = sizeAt(book[0], pt), ask = sizeAt(book[1], pt), size = Math.max(bid, ask);
      const v = heatV(size, img.scale);
      if (v < 0) continue;
      const y = dy + (top - pt + 0.5) * h;
      if (beads) {
        const lut = img.lut[+(ask > bid)], i = v * 4;
        ctx.globalAlpha = alpha * lut[i + 3] / 255;
        ctx.fillStyle = 'rgb(' + lut[i] + ',' + lut[i+1] + ',' + lut[i+2] + ')';
        ctx.beginPath(); ctx.arc(x, y, Math.min(w,h) * 0.46 * Math.sqrt(v/255), 0, 2*Math.PI); ctx.fill();
      }
      if (labels && ctx.measureText(String(size)).width + 4 <= w) {
        ctx.globalAlpha = 1; ctx.strokeStyle = T.bg; ctx.lineWidth = 2;
        ctx.strokeText(size, x, y); ctx.fillStyle = T.text; ctx.fillText(size, x, y);
      }
    }
  }
  ctx.restore();
}

export function drawProfile(ctx, ch, p, book, label, right) {
  const width = Math.min(136, ch.plotW * 0.22);
  const h = Math.abs(ch.y(p, ch.tick) - ch.y(p, 0));
  let max = 0;
  for (const side of book) for (const [,size] of side) max = Math.max(max, size);
  if (!max) return;
  ctx.save();
  ctx.beginPath(); ctx.rect(right - width, p.top, width, p.h); ctx.clip();
  const bids = new Set(book[0].map(([pt]) => pt));
  const overlaps = new Set(book[1].filter(([pt]) => bids.has(pt)).map(([pt]) => pt));
  ctx.font = font(11, 600); ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let s = 0; s < 2; s++) {
    for (const [pt, size] of book[s]) {
      const y = ch.y(p, pt * ch.tick);
      if (y < p.top || y > p.top + p.h) continue;
      const w = size / max * width;
      ctx.fillStyle = s ? T.vpSellPoc : T.vpBuyPoc;
      const height = overlaps.has(pt) ? h / 2 : h;
      const center = y + (s - 0.5) * (h - height);
      ctx.fillRect(right - w, center - height / 2, w, Math.max(1, height - 1));
      if (height >= 14) {
        ctx.strokeStyle = T.bg; ctx.lineWidth = 2; ctx.strokeText(size, right - 3, center);
        ctx.fillStyle = T.text; ctx.fillText(size, right - 3, center);
      }
    }
  }
  ctx.fillStyle = T.tooltip; ctx.fillRect(right - width, p.top, width, 19);
  ctx.fillStyle = T.text; ctx.fillText(label, right - 4, p.top + 10, width - 8);
  ctx.restore();
}

function levels(side) {
  const result = [];
  if (side) side.sizes.forEach((size, i) => { if (size) result.push([side.lo + i, size]); });
  return result;
}

export function inspect(ctx, ch, p, img, opt, mouse) {
  const { x, y } = mouse;
  const index = ch.idxAtX(x) + 0.5, bar = ch.bars[Math.floor(index)];
  if (!bar || x < 0 || x >= ch.plotW || y < p.top || y >= p.top + p.h) return;
  const c = Math.floor((bar.t - img.t0 + (index % 1) * ch.tfms) / img.res);
  const book = img.books[c];
  if (!book || !book.some(Boolean)) return;
  const time = fmtHMS(img.t0 + c * img.res, ch.app.tz);
  if (opt.section) {
    const right = ch.plotW - (opt.profile ? Math.min(136, ch.plotW * 0.22) + 6 : 0);
    drawProfile(ctx, ch, p, book.map(levels), 'Peak · ' + time, right);
  }
  if (!opt.magnifier || ch.plotW < 200 || p.h < 132) return;
  const pt = Math.round(ch.vAtY(p, y) / ch.tick);
  const left = Math.max(0, x + 214 <= ch.plotW ? x + 14 : x - 214);
  const top = Math.min(p.top + p.h - 132, Math.max(p.top, y - 66));
  ctx.save(); ctx.translate(left, top);
  ctx.fillStyle = T.tooltip; ctx.fillRect(0, 0, 200, 132);
  ctx.strokeStyle = T.border; ctx.strokeRect(0, 0, 200, 132);
  ctx.font = font(12, 600); ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
  ctx.fillStyle = T.text2; ctx.fillText(time, 78, 14);
  ctx.fillStyle = T.up; ctx.fillText('Bid', 134, 14);
  ctx.fillStyle = T.down; ctx.fillText('Ask', 192, 14);
  for (let k = -2; k <= 2; k++) {
    const price = pt - k, row = 78 + k * 21;
    if (!k) { ctx.fillStyle = T.upVol; ctx.fillRect(1, row - 10, 198, 20); }
    ctx.fillStyle = T.text; ctx.fillText(fmtPrice(price * ch.tick, ch.decimals), 78, row, 72);
    for (let s = 0; s < 2; s++) {
      const size = sizeAt(book[s], price);
      if (!size) continue;
      const v = heatV(size, img.scale);
      if (v >= 0) {
        const lut = img.lut[s], i = v * 4;
        ctx.fillStyle = 'rgba(' + lut[i] + ',' + lut[i+1] + ',' + lut[i+2] + ',' + lut[i+3] / 420 + ')';
        ctx.fillRect(80 + s * 58, row - 10, 56, 20);
      }
      ctx.fillStyle = T.text; ctx.fillText(size, 134 + s * 58, row, 54);
    }
  }
  ctx.restore();
}
