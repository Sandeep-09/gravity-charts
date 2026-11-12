// Image / icon picker for the two media drawing tools.
import { openDialog, toast } from '../../ui/popover.js';
import { icon, ICONS } from '../../icons.js';
import { escapeHTML } from '../../util.js';
import { validImageSource, MAX_IMAGE_BYTES } from './store.js';

export function openImageDialog(manager, item) {
  openDialog((d, close) => {
    d.classList.add('card');
    d.style.width = 'min(520px, calc(100vw - 32px))';
    d.innerHTML = `<div class="dlg-head">Image<span class="sp"></span><button data-a="x" aria-label="Close">${icon('x', 16, 1.8)}</button></div>
      <div class="form draw-form" style="padding:12px 20px">
        <label>Image URL</label><input type="url" data-a="url" placeholder="https://example.com/chart.png" value="${/^https?:/i.test(item.src || '') ? escapeHTML(item.src) : ''}" aria-label="Image URL">
        <label>Upload</label><span><input type="file" data-a="file" accept="image/png,image/jpeg,image/gif,image/webp" aria-label="Upload image"></span>
      </div>
      <div class="draw-note" style="padding:0 20px 10px">An uploaded image is stored as a data URL in this browser, up to ${Math.round(MAX_IMAGE_BYTES / 1024)} KB.</div>
      <div class="dlg-foot"><button class="btn" data-a="cancel">Cancel</button><span style="flex:1"></span><button class="btn primary" data-a="apply">Apply</button></div>`;
    const url = d.querySelector('[data-a=url]'), file = d.querySelector('[data-a=file]');
    let upload = null;
    d.querySelector('[data-a=x]').onclick = close;
    d.querySelector('[data-a=cancel]').onclick = close;
    file.onchange = () => {
      const f = file.files && file.files[0];
      if (!f) return;
      if (f.size > MAX_IMAGE_BYTES) return toast(`The image must be ${Math.round(MAX_IMAGE_BYTES / 1024)} KB or smaller`, 2600);
      const rd = new FileReader();
      rd.onload = () => { upload = String(rd.result); };
      rd.readAsDataURL(f);
    };
    d.querySelector('[data-a=apply]').onclick = () => {
      const src = upload || url.value.trim();
      const ok = validImageSource(src);
      if (!ok.ok) return toast(ok.reason, 2600);
      item.src = ok.src;
      if (upload) item.name = item.name || 'Image';
      manager.save(); manager.ch.invalidate();
      close();
    };
  });
}

export function openIconDialog(manager, item) {
  const names = Object.keys(ICONS).sort();
  openDialog((d, close) => {
    d.classList.add('card');
    d.style.width = 'min(560px, calc(100vw - 32px))';
    d.innerHTML = `<div class="dlg-head">Icon<span class="sp"></span><button data-a="x" aria-label="Close">${icon('x', 16, 1.8)}</button></div>
      <label class="search-card" style="margin:10px 14px">${icon('search', 18, 1.8)}<input type="text" placeholder="Search icons" aria-label="Search icons"></label>
      <div class="icon-grid"></div>
      <div class="dlg-foot"><button class="btn" data-a="cancel">Cancel</button></div>`;
    const grid = d.querySelector('.icon-grid'), search = d.querySelector('input');
    const render = () => {
      const q = search.value.trim().toLowerCase();
      grid.innerHTML = names.filter(n => !q || n.includes(q)).map(n => `<button class="icon-cell${item.icon === n ? ' sel' : ''}" data-n="${n}" data-tip="${n}" aria-label="${n}">${icon(n, 20, 1.7)}</button>`).join('');
      grid.querySelectorAll('[data-n]').forEach(b => b.onclick = () => {
        item.icon = b.dataset.n;
        manager.save(); manager.ch.invalidate(); close();
      });
    };
    search.oninput = render;
    render();
    d.querySelector('[data-a=x]').onclick = close;
    d.querySelector('[data-a=cancel]').onclick = close;
  });
}
