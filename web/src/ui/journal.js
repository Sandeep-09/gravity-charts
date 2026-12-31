// Journal: notes tied to a symbol and a moment on its chart, read by day, week or month. Kept in this browser only.
import { SidePanel, setHTML, emptyState, download, pickFile } from './panel-kit.js';
import { zonedInput, zonedTime } from '../data/replay.js';
import { MONTHS, escapeHTML, fmtHM, fmtPrice, lowerBound, store, tfLabel, tzOffset } from '../util.js';

const KEY = 'journalNotes', MAX_TEXT = 10000, MAX_NOTES = 20000;
export const PERIODS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month']];

const pad = n => String(n).padStart(2, '0');
const zoned = (ts, tz) => new Date(ts + tzOffset(tz, ts)); // its UTC fields read as local time
const localMidnight = (y, m, d, tz) => { const x = new Date(Date.UTC(y, m, d)); return zonedTime(`${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}T00:00`, tz); };

/** [from, to) of the calendar day, week (from Monday) or month that holds `ts` in time zone `tz`. */
export function period(kind, ts, tz) {
  const z = zoned(ts, tz), y = z.getUTCFullYear(), m = z.getUTCMonth(), d = z.getUTCDate();
  if (kind === 'month') return [localMidnight(y, m, 1, tz), localMidnight(y, m + 1, 1, tz)];
  const first = kind === 'week' ? d - (z.getUTCDay() + 6) % 7 : d; return [localMidnight(y, m, first, tz), localMidnight(y, m, first + (kind === 'week' ? 7 : 1), tz)];
}
/** A moment in the period before (-1) or after (1). */
export function movePeriod(kind, ts, dir, tz) { const [from, to] = period(kind, ts, tz); return dir < 0 ? from - 1 : to; }
export function periodTitle(kind, ts, tz) {
  const [from, to] = period(kind, ts, tz), a = zoned(from, tz), b = zoned(to - 1, tz), day = x => `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`;
  return kind === 'month' ? `${MONTHS[a.getUTCMonth()]} ${a.getUTCFullYear()}` : kind === 'week' ? `${day(a)} to ${day(b)} ${b.getUTCFullYear()}` : `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][a.getUTCDay()]} ${day(a)} ${a.getUTCFullYear()}`;
}

/** A note as stored, or null when it cannot be one. Everything read from a file or from storage passes here. */
export function cleanNote(n) {
  if (!n || typeof n !== 'object') return null;
  const t = n.t, text = typeof n.text === 'string' ? n.text.trim().slice(0, MAX_TEXT) : '', created = Number.isFinite(n.created) ? n.created : t;
  if (!Number.isFinite(t) || Math.abs(t) > 8e15 || !text || typeof n.root !== 'string' || !/^[\w:.&!-]{1,40}$/.test(n.root)) return null;
  return { id: typeof n.id === 'string' && /^[\w-]{1,64}$/.test(n.id) ? n.id : `${created}-${n.root.replace(/\W/g, '')}-${t}`, t, root: n.root, tf: Number.isInteger(n.tf) && n.tf > 0 ? n.tf : null, price: Number.isFinite(n.price) ? n.price : null, decimals: Number.isInteger(n.decimals) && n.decimals >= 0 && n.decimals <= 8 ? n.decimals : 2, text, created, updated: Number.isFinite(n.updated) ? n.updated : created };
}
/** Both lists as one, oldest first; for the same note the one changed last wins. */
export function mergeNotes(a, b) {
  const byId = new Map(); for (const n of [...a, ...b]) { const old = byId.get(n.id); if (!old || n.updated > old.updated) byId.set(n.id, n); }
  return [...byId.values()].sort((x, y) => x.t - y.t || x.created - y.created);
}
export function exportNotes(notes) { return JSON.stringify({ kind: 'gravity-journal', version: 1, notes }, null, 2); }
/** Notes from an exported file, and how many entries were not usable. Throws when the file is something else. */
export function parseNotes(text) {
  let data; try { data = JSON.parse(text); } catch { throw new Error('This is not a journal file'); }
  const list = Array.isArray(data) ? data : data?.kind === 'gravity-journal' ? data.notes : null; if (!Array.isArray(list)) throw new Error('This is not a journal file');
  if (list.length > MAX_NOTES) throw new Error(`A journal file can hold up to ${MAX_NOTES} notes`);
  const notes = list.map(cleanNote).filter(Boolean); return { notes, skipped: list.length - notes.length };
}
export class Journal {
  constructor(storage = store) { this.storage = storage; }
  /** Always read again, so two open windows do not overwrite each other. */
  all() { const v = this.storage.get(KEY, []); return mergeNotes((Array.isArray(v) ? v : []).map(cleanNote).filter(Boolean), []); }
  write(notes) { if (this.storage.set(KEY, notes) === false) throw new Error('This browser could not store the journal. Export it to keep it.'); return notes; }
  put(note) { const n = cleanNote(note); if (!n) throw new Error('Write something first'); this.write(mergeNotes(this.all().filter(x => x.id !== n.id), [n])); return n; }
  remove(id) { const all = this.all(), n = all.find(x => x.id === id); this.write(all.filter(x => x.id !== id)); return n; }
  add(notes) { const before = this.all(), after = mergeNotes(before, notes); this.write(after); return after.length - before.length; }
}

export class JournalPanel extends SidePanel {
  constructor(dock) {
    super(dock, 'journal', 'Journal'); this.journal = new Journal(); this.kind = PERIODS.some(p => p[0] === store.get('journalPeriod', 'day')) ? store.get('journalPeriod', 'day') : 'day'; this.when = this.app.replay?.active ? this.app.replay.cutoff - 1 : Date.now(); this.only = false;
    this.headButton('arrow-up-from-line', 'Export or import notes', () => { const f = this.$('.jr-files'); f.hidden = !f.hidden; if (!f.hidden) f.querySelector('button').focus(); });
    this.headButton('plus', 'New note', () => this.edit({}));
    this.body.innerHTML = `<div class="jr-top"><div class="jr-seg" role="group" aria-label="Period">${PERIODS.map(([k, l]) => `<button class="sp-btn" data-kind="${k}">${l}</button>`).join('')}</div><button class="sp-btn" data-j="now">Today</button></div>
      <div class="jr-nav"><button class="sp-btn" data-j="prev" aria-label="Earlier">‹</button><strong role="status"></strong><button class="sp-btn" data-j="next" aria-label="Later">›</button></div>
      <div class="jr-files" hidden><button class="sp-btn" data-j="export">Export</button><button class="sp-btn" data-j="import">Import</button><span class="sp-note">Notes are kept in this browser only.</span></div>
      <label class="jr-only"><input type="checkbox"> Only this symbol</label>
      <form class="jr-form" hidden><div class="jr-ref"></div><label class="sr-only" for="jr-when">Time on the chart</label><div class="jr-line"><input id="jr-when" type="datetime-local"><button type="button" class="sp-btn" data-j="pick" aria-pressed="false">Pick on chart</button></div>
        <label class="sr-only" for="jr-text">Note</label><textarea id="jr-text" rows="5" maxlength="${MAX_TEXT}" placeholder="What did you see or do?"></textarea><div class="jr-line"><button class="sp-btn primary">Save note</button><button type="button" class="sp-btn" data-j="cancel">Cancel</button></div></form>
      <p class="jr-msg sp-note" role="status"></p><div class="sp-scroll jr-list"></div>`;
    this.$ = s => this.body.querySelector(s); this.form = this.$('form');
    this.$('.jr-only input').onchange = e => { this.only = e.target.checked; this.render(); };
    this.form.onsubmit = e => { e.preventDefault(); this.save(); };
    this.form.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) this.save(); if (e.key === 'Escape') this.close(); };
    this.body.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.kind) { this.kind = b.dataset.kind; store.set('journalPeriod', this.kind); this.render(); } else if (b.dataset.j) this.act(b.dataset.j, b.closest('[data-id]')?.dataset.id); });
    this.onStorage = e => { if (e.key === 'gravity.' + KEY) this.schedule(); }; addEventListener('storage', this.onStorage);
  }
  say(text, undo) { setHTML(this.$('.jr-msg'), escapeHTML(text) + (undo ? ' <button class="sp-btn" data-j="undo">Undo</button>' : '')); }
  async act(what, id) {
    const tz = this.app.tz, note = id && this.journal.all().find(n => n.id === id); this.say('');
    try {
      if (what === 'prev' || what === 'next') this.when = movePeriod(this.kind, this.when, what === 'prev' ? -1 : 1, tz);
      else if (what === 'now') this.when = Date.now();
      else if (what === 'cancel') return this.close();
      else if (what === 'pick') return this.pick(!this.picking);
      else if (what === 'edit' && note) return this.edit(note);
      else if (what === 'go' && note) return this.go(note);
      else if (what === 'delete' && note) { this.removed = this.journal.remove(id); this.say('Note deleted.', true); }
      else if (what === 'undo' && this.removed) { this.journal.put(this.removed); this.removed = null; }
      else if (what === 'export') { const all = this.journal.all(); if (!all.length) this.say('There are no notes to export.'); else download(`gravity-journal-${zonedInput(Date.now(), tz).slice(0, 10)}.json`, exportNotes(all)); }
      else if (what === 'import') {
        const text = await pickFile('.json,application/json', 5e7); if (text == null) return;
        const { notes, skipped } = parseNotes(text), added = this.journal.add(notes); this.say(`${added} new ${added === 1 ? 'note' : 'notes'}, ${notes.length - added} already here${skipped ? `, ${skipped} not readable` : ''}.`);
      }
    } catch (e) { this.say(e.message); }
    this.render();
  }
  /** The bar a new note belongs to: the newest one on the chart, which in replay is the replayed one. */
  anchor(t) {
    const ch = this.app.active; if (!ch?.bars.length) return null; const i = t == null ? ch.bars.length - 1 : lowerBound(ch.bars, t + 1, b => b.t) - 1, b = ch.bars[i];
    return { root: ch.s.root, tf: ch.s.tf, t: t ?? b.t, price: b ? b.c : null, decimals: ch.decimals };
  }
  edit(note) {
    const at = note.id ? note : this.anchor(); if (!at) return this.say('Open a chart first.');
    this.draft = { ...at }; this.form.hidden = false; this.$('#jr-when').value = zonedInput(at.t, this.app.tz); this.$('#jr-text').value = note.text || ''; this.ref(); this.$('#jr-text').focus();
  }
  ref() { const d = this.draft; setHTML(this.$('.jr-ref'), `<b>${escapeHTML(d.root.replace(/^EQ:/, ''))}</b>${d.tf ? ` ${escapeHTML(tfLabel(d.tf))}` : ''}${d.price == null ? '' : ` at ${fmtPrice(d.price, d.decimals)}`}`); }
  close() { this.pick(false); this.draft = null; this.form.hidden = true; }
  pick(on) {
    this.offPick?.(); this.offPick = null; this.picking = on; this.$('[data-j=pick]').setAttribute('aria-pressed', on); const ch = this.app.active; if (!on || !ch) return;
    this.say('Click a bar on the chart.');
    const down = e => {
      const r = ch.over.getBoundingClientRect(), x = e.clientX - r.left, b = x <= ch.plotW ? ch.bars[Math.round(ch.idxAtX(x))] : null; if (!b) return;
      e.preventDefault(); e.stopImmediatePropagation(); this.pick(false); this.say(''); if (!this.draft) return;
      Object.assign(this.draft, { root: ch.s.root, tf: ch.s.tf, t: b.t, price: b.c, decimals: ch.decimals }); this.$('#jr-when').value = zonedInput(b.t, this.app.tz); this.ref(); this.$('#jr-text').focus();
    };
    const host = ch.el; host.addEventListener('pointerdown', down, true); host.classList.add('replay-pick'); this.offPick = () => { host.removeEventListener('pointerdown', down, true); host.classList.remove('replay-pick'); };
  }
  save() {
    if (!this.draft) return; const d = this.draft, typed = this.$('#jr-when').value;
    try {
      if (typed !== zonedInput(d.t, this.app.tz)) { const t = zonedTime(typed, this.app.tz); if (!Number.isFinite(t)) throw new Error('Choose a date and time'); d.t = t; d.price = d.root === this.app.active?.s.root ? this.anchor(t)?.price ?? null : null; }
      const now = Date.now(), n = this.journal.put({ ...d, id: d.id || crypto.randomUUID?.() || `${now}-${Math.random().toString(36).slice(2)}`, text: this.$('#jr-text').value, created: d.created || now, updated: now });
      this.when = n.t; this.close(); this.say('Saved.');
    } catch (e) { this.say(e.message); }
    this.render();
  }
  async go(note) {
    const ch = this.app.active; if (!ch) return; if (ch.s.root !== note.root) return this.say(`Open ${note.root.replace(/^EQ:/, '')} first to see this note on its chart.`);
    if (this.app.replay?.active && note.t >= this.app.replay.cutoff) return this.say('This note is after the replay time.');
    const s = ch.series; for (let i = 0; i < 20 && ch.series === s && s.hasMore && note.t < s.bars[0]?.t; i++) await s.loadMore?.();
    if (ch.series === s) { if (note.t < s.bars[0]?.t) this.say('The chart has no bars that old.'); else this.app.focusTime(note.t); }
  }
  render() {
    const tz = this.app.tz, [from, to] = period(this.kind, this.when, tz), all = this.journal.all(), list = all.filter(n => n.t >= from && n.t < to && (!this.only || n.root === this.root)).reverse();
    for (const b of this.body.querySelectorAll('[data-kind]')) b.setAttribute('aria-pressed', b.dataset.kind === this.kind); this.$('.jr-nav strong').textContent = periodTitle(this.kind, this.when, tz);
    if (!list.length) { const n = all.length; return setHTML(this.$('.jr-list'), emptyState('No notes here', n ? `${n} ${n === 1 ? 'note' : 'notes'} in other periods${this.only ? ' or symbols' : ''}.` : 'Add a note to remember what you saw on a chart.')); }
    let day = ''; setHTML(this.$('.jr-list'), list.map(n => {
      const title = periodTitle('day', n.t, tz), head = title === day ? '' : `<h3>${title}</h3>`; day = title; const what = escapeHTML(`${n.root.replace(/^EQ:/, '')} ${fmtHM(n.t, tz)}`);
      return `${head}<article data-id="${escapeHTML(n.id)}"><div class="jr-meta"><b>${escapeHTML(n.root.replace(/^EQ:/, ''))}</b><span class="num">${fmtHM(n.t, tz)}${n.tf ? ' · ' + escapeHTML(tfLabel(n.tf)) : ''}${n.price == null ? '' : ' · ' + fmtPrice(n.price, n.decimals)}</span></div><p>${escapeHTML(n.text)}</p><div class="jr-acts"><button data-j="go" aria-label="Show ${what} on the chart">Show on chart</button><button data-j="edit" aria-label="Edit note ${what}">Edit</button><button data-j="delete" aria-label="Delete note ${what}">Delete</button></div></article>`;
    }).join(''));
  }
  destroy() { this.pick(false); removeEventListener('storage', this.onStorage); super.destroy(); }
}
