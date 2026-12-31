// Popover menus, modal dialogs, toasts and tooltips.
import { icon } from '../icons.js';

const layer = () => document.getElementById('layer');
let openPop = null;

export function closePopover() { if (openPop) { const p = openPop; openPop = null; p.close(); } }

// openPopover(anchorEl, build(el, close), { align: 'left'|'right', onClose })
export function openPopover(anchor, build, opts = {}) {
  if (openPop && openPop.anchor === anchor) { closePopover(); return null; }
  closePopover();
  const el = document.createElement('div');
  el.className = 'popover ' + (opts.cls || '');
  el.setAttribute('role', 'menu');
  layer().append(el);
  const close = () => {
    el.remove();
    anchor.classList.remove('open');
    document.removeEventListener('pointerdown', onDoc, true);
    document.removeEventListener('keydown', onKey, true);
    if (openPop && openPop.el === el) openPop = null;
    opts.onClose && opts.onClose();
  };
  const onDoc = e => { if (!el.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  build(el, close);
  anchor.classList.add('open');
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth, h = el.offsetHeight;
  let x = opts.align === 'right' ? r.right - w : r.left;
  x = Math.max(8, Math.min(window.innerWidth - w - 8, x));
  let y = r.bottom + 6;
  if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 6);
  el.style.left = x + 'px'; el.style.top = y + 'px';
  setTimeout(() => { document.addEventListener('pointerdown', onDoc, true); document.addEventListener('keydown', onKey, true); });
  openPop = { el, anchor, close };
  return el;
}

// small builder helpers for menus
export function sec(el, title) { const d = document.createElement('div'); d.className = 'menu-sec'; d.textContent = title; el.append(d); return d; }
export function sep(el) { const d = document.createElement('div'); d.className = 'menu-sep'; el.append(d); }
export function item(el, { label, ic, sel, check, kbd, onClick, right, html, disabled }) {
  const b = document.createElement('button');
  b.className = 'mi' + (sel ? ' sel' : '');
  b.setAttribute('role', 'menuitem');
  b.innerHTML = (ic || '') + `<span class="grow">${html || label}</span>` + (kbd ? `<span class="kbd">${(Array.isArray(kbd) ? kbd : [kbd]).map(k => `<span>${k}</span>`).join('')}</span>` : '') + (right || '') + (check ? `<span class="chk">${icon('check', 15, 2)}</span>` : '');
  if (disabled) { b.disabled = true; b.style.opacity = '.45'; b.style.cursor = 'default'; }
  b.addEventListener('click', e => onClick && !disabled && onClick(e, b));
  el.append(b);
  return b;
}
export function toggleItem(el, { label, ic, on, onChange, extra }) {
  const b = document.createElement('button');
  b.className = 'mi';
  b.setAttribute('role', 'menuitemcheckbox');
  b.setAttribute('aria-checked', on ? 'true' : 'false');
  b.innerHTML = (ic || '') + `<span class="grow">${label}</span>` + (extra || '') + `<span class="switch${on ? ' on' : ''}"></span>`;
  b.addEventListener('click', e => {
    if (e.target.closest('input')) return;
    on = !on; b.querySelector('.switch').classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); onChange(on);
  });
  el.append(b);
  return b;
}

// modal dialog
export function openDialog(build, opts = {}) {
  closePopover();
  const bd = document.createElement('div');
  bd.className = 'backdrop' + (opts.clear ? ' clear' : '');
  const dlg = document.createElement('div');
  dlg.className = 'dialog ' + (opts.cls || '');
  dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true');
  if (opts.width) dlg.style.width = `min(${opts.width}px, calc(100vw - 32px))`;
  bd.append(dlg);
  layer().append(bd);
  const prevFocus = document.activeElement;
  const close = () => { bd.remove(); document.removeEventListener('keydown', onKey, true); opts.onClose && opts.onClose(); const back = prevFocus?.isConnected ? prevFocus : opts.returnFocus?.(); back?.focus?.(); };
  const onKey = e => {
    if (e.key === 'Tab') return keepFocusIn(dlg, e);
    if (e.key !== 'Escape') return;
    e.stopPropagation(); e.preventDefault();
    // something open inside the dialog may take the first Escape
    if (!dlg.contains(document.activeElement) || document.activeElement.dispatchEvent(new CustomEvent('dialog-escape', { bubbles: true, cancelable: true }))) close();
  };
  bd.addEventListener('pointerdown', e => { if (e.target === bd) close(); });
  document.addEventListener('keydown', onKey, true);
  build(dlg, close);
  const f = dlg.querySelector('[data-autofocus]') || dlg.querySelector('input, button'); if (f) f.focus();
  return { el: dlg, close };
}
// Tab and Shift+Tab stay inside the open dialog
function keepFocusIn(dlg, e) {
  if (!dlg.contains(document.activeElement) && document.activeElement !== document.body) return; // a menu opened over the dialog
  const all = [...dlg.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')].filter(x => !x.disabled && x.tabIndex >= 0 && x.checkVisibility());
  if (!all.length) return;
  const first = all[0], last = all[all.length - 1], at = document.activeElement;
  if (e.shiftKey ? at === first || !dlg.contains(at) : at === last || !dlg.contains(at)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
}

export function toast(html, ms = 4000) {
  let w = document.querySelector('.toast-wrap');
  if (!w) { w = document.createElement('div'); w.className = 'toast-wrap'; document.body.append(w); }
  const t = document.createElement('div'); t.className = 'toast'; t.innerHTML = html;
  w.append(t);
  while (w.children.length > 5) w.firstChild.remove();
  setTimeout(() => t.remove(), ms);
}

// hover tooltips from [data-tip]
let tipEl = null, tipT = 0;
export function initTooltips() {
  document.addEventListener('pointerover', e => {
    const a = e.target.closest('[data-tip]');
    clearTimeout(tipT);
    if (tipEl) { tipEl.remove(); tipEl = null; }
    if (!a) return;
    tipT = setTimeout(() => {
      tipEl = document.createElement('div'); tipEl.className = 'tip'; tipEl.textContent = a.dataset.tip; if (a.dataset.kbd) { const k = document.createElement('kbd'); k.textContent = a.dataset.kbd; tipEl.append(k); }
      document.body.append(tipEl);
      const r = a.getBoundingClientRect();
      const w = tipEl.offsetWidth;
      const side = a.dataset.tipSide;
      if (side === 'right') { tipEl.style.left = r.right + 8 + 'px'; tipEl.style.top = r.top + r.height / 2 - tipEl.offsetHeight / 2 + 'px'; }
      else { tipEl.style.left = Math.max(6, Math.min(window.innerWidth - w - 6, r.left + r.width / 2 - w / 2)) + 'px'; tipEl.style.top = r.bottom + 6 + 'px'; }
    }, 400);
  });
  document.addEventListener('pointerdown', () => { clearTimeout(tipT); if (tipEl) { tipEl.remove(); tipEl = null; } }, true);
}
