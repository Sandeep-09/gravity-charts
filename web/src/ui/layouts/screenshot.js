// Chart pictures: one chart or the whole grid, as a file or on the clipboard.
import { T } from '../../chart/theme.js';
import { openPopover, sec, sep, item, toggleItem, toast } from '../popover.js';
import { tfLabel, fmtPrice, fmtCrosshairTime } from '../../util.js';
import { symbolName } from '../alerts.js';

export const SHOT_DEFAULTS = { area: 'all', scale: 1, type: 'png', title: true, time: false };
export const shotOptions = state => ({ ...SHOT_DEFAULTS, ...state.screenshot });
export function shotName(root, type, now) { return `gravity-${String(root).replace(/[^\w-]+/g, '-')}-${new Date(now).toISOString().replace(/[:.]/g, '-').slice(0, 19)}.${type === 'jpeg' ? 'jpg' : 'png'}`; }

function paint(app, opts) {
  const charts = opts.area === 'one' ? [app.active] : app.charts.filter(c => c.el.offsetParent);
  const box = (opts.area === 'one' ? app.active.el : document.getElementById('charts')).getBoundingClientRect();
  const scale = (window.devicePixelRatio || 1) * opts.scale, out = document.createElement('canvas');
  out.width = Math.round(box.width * scale); out.height = Math.round(box.height * scale);
  const x = out.getContext('2d');
  x.scale(scale, scale); x.fillStyle = T.border; x.fillRect(0, 0, box.width, box.height);
  for (const ch of charts) {
    const r = ch.el.getBoundingClientRect(), left = r.left - box.left, top = r.top - box.top;
    if (ch.dpr !== scale) { // draw the chart again at the size of the picture, then put it back
      ch.dpr = scale; ch.main.width = Math.round(ch.W * scale); ch.main.height = Math.round(ch.H * scale); ch.drawMain();
      x.drawImage(ch.main, left, top, ch.W, ch.H); ch.resize();
    } else { if (ch.dirtyMain) { ch.dirtyMain = false; ch.drawMain(); } x.drawImage(ch.main, left, top, ch.W, ch.H); }
    const last = ch.bars.at(-1), text = [opts.title && `${symbolName(ch.s.root)} · ${tfLabel(ch.s.tf)}${last ? ' · ' + fmtPrice(last.c, ch.decimals) : ''} · Gravity`, opts.time && fmtCrosshairTime(Date.now(), app.tz, 60)].filter(Boolean).join(' · ');
    if (!text) continue;
    x.font = `600 13px ${T.font}`; x.textBaseline = 'middle'; x.textAlign = 'left';
    const w = x.measureText(text).width;
    x.fillStyle = T.bg; x.globalAlpha = .85; x.fillRect(left + 12, top + 10, w + 16, 24); x.globalAlpha = 1;
    x.fillStyle = T.text; x.fillText(text, left + 20, top + 22.5);
  }
  return out;
}
const toBlob = (canvas, type) => new Promise((ok, no) => canvas.toBlob(b => b ? ok(b) : no(new Error('empty picture')), 'image/' + type, .92));

export async function saveScreenshot(app, opts = shotOptions(app.state)) {
  try {
    const url = URL.createObjectURL(await toBlob(paint(app, opts), opts.type)), a = document.createElement('a');
    a.href = url; a.download = shotName(app.active.s.root, opts.type, Date.now()); a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('Screenshot saved', 1500);
  } catch (e) { console.warn('screenshot', e); toast('The screenshot could not be made. Try normal size.', 4000); }
}
export async function copyScreenshot(app, opts = shotOptions(app.state)) {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('no clipboard');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': toBlob(paint(app, opts), 'png') })]);
    toast('Screenshot copied', 1500);
  } catch (e) { console.warn('screenshot', e); toast('This browser did not allow copying a picture. Save it as a file instead.', 4000); }
}

export async function shareScreenshot(app, opts = shotOptions(app.state)) {
  try {
    const image = await toBlob(paint(app, opts), opts.type);
    const files = [new File([image], shotName(app.active.s.root, opts.type, Date.now()), { type: image.type })];
    if (!navigator.canShare?.({ files })) return toast('File sharing unavailable. Use Copy picture to paste into chat.');
    await navigator.share({ files, title: 'Gravity chart' });
  } catch (e) { if (e.name !== 'AbortError') toast('Could not share. Try Copy picture.'); }
}

export function openScreenshotMenu(app, anchor) {
  openPopover(anchor, (el, close) => {
    el.style.width = '230px';
    const set = (k, v) => { app.state.screenshot = { ...shotOptions(app.state), [k]: v }; app.save(); draw(); };
    const draw = () => {
      const o = shotOptions(app.state); el.replaceChildren();
      item(el, { label: 'Save picture', onClick: () => { close(); saveScreenshot(app); } });
      if (navigator.share) item(el, { label: 'Share picture…', onClick: () => { close(); shareScreenshot(app); } });
      item(el, { label: 'Copy picture', onClick: () => { close(); copyScreenshot(app); } });
      if (app.charts.length > 1) { sep(el); sec(el, 'Charts'); for (const [v, label] of [['all', 'Whole layout'], ['one', 'Active chart only']]) item(el, { label, sel: o.area === v, check: o.area === v, onClick: () => set('area', v) }); }
      sep(el); sec(el, 'Size');
      for (const [v, label] of [[1, 'As on screen'], [2, 'Double size']]) item(el, { label, sel: o.scale === v, check: o.scale === v, onClick: () => set('scale', v) });
      sep(el); sec(el, 'File');
      for (const [v, label] of [['png', 'PNG'], ['jpeg', 'JPEG, smaller']]) item(el, { label, sel: o.type === v, check: o.type === v, onClick: () => set('type', v) });
      sep(el);
      toggleItem(el, { label: 'Symbol and price', on: o.title, onChange: v => set('title', v) });
      toggleItem(el, { label: 'Date and time', on: o.time, onChange: v => set('time', v) });
    };
    draw();
  }, { align: 'right' });
}
