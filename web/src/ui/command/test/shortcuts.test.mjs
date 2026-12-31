import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SHORTCUTS,
  ShortcutManager,
  formatChord,
  formatChordParts,
  isEditableTarget,
  normalizeChord,
  normalizeKey,
  validateChord,
} from '../shortcuts.js';
import { chordHTML, shortcutRowHTML } from '../palette.js';

function memoryStore(initial = null, ok = true) {
  let raw = initial == null ? null : JSON.stringify(initial);
  return {
    get() { return raw == null ? null : JSON.parse(raw); },
    set(_, v) { if (ok) raw = JSON.stringify(v); return ok; },
    peek() { return raw == null ? null : JSON.parse(raw); },
  };
}

test('normalizeKey and normalizeChord produce canonical chords for strings, glyphs and events', () => {
  assert.equal(normalizeChord('cmd+k'), 'Mod+K');
  assert.equal(normalizeChord('Ctrl + K'), 'Mod+K');
  assert.equal(normalizeChord('⌘K'), 'Mod+K');
  assert.equal(normalizeChord('⌥⇧h'), 'Alt+Shift+H');
  assert.equal(normalizeChord('shift+alt+mod+z'), 'Mod+Alt+Shift+Z');
  assert.equal(normalizeChord('/'), '/');
  assert.equal(normalizeChord('?'), 'Shift+/');
  assert.equal(normalizeChord('esc'), 'Escape');
  assert.equal(normalizeChord('del'), 'Delete');
  assert.equal(normalizeChord(' '), 'Space');

  // KeyboardEvent-like objects, including macOS Option+T which produces key="†"
  assert.equal(normalizeChord({ metaKey: true, key: 'k', code: 'KeyK' }), 'Mod+K');
  assert.equal(normalizeChord({ ctrlKey: true, key: 'k', code: 'KeyK' }), 'Mod+K');
  assert.equal(normalizeChord({ altKey: true, key: '†', code: 'KeyT' }), 'Alt+T');
  assert.equal(normalizeChord({ altKey: true, shiftKey: true, key: 'Ó', code: 'KeyH' }), 'Alt+Shift+H');
  assert.equal(normalizeChord({ shiftKey: true, key: '?', code: 'Slash' }), 'Shift+/');
  assert.equal(normalizeChord({ key: '/', code: 'Slash' }), '/');

  // Modifier-only or empty inputs return null
  assert.equal(normalizeKey('Shift', 'ShiftLeft'), null);
  assert.equal(normalizeChord('Mod'), null);
  assert.equal(normalizeChord('Alt+Shift'), null);
  assert.equal(normalizeChord({ metaKey: true, key: 'Meta', code: 'MetaLeft' }), null);
  assert.equal(normalizeChord(''), null);
});

test('validateChord rejects invalid chords and warns on browser-reserved or bare letters', () => {
  assert.equal(validateChord('Shift').ok, false);
  const ok = validateChord('Alt+T');
  assert.deepEqual(ok, { ok: true, chord: 'Alt+T', warning: null });

  const reserved = validateChord('Cmd+W');
  assert.equal(reserved.ok, true);
  assert.equal(reserved.chord, 'Mod+W');
  assert.match(reserved.warning, /browser/i);

  const single = validateChord('t');
  assert.equal(single.ok, true);
  assert.equal(single.chord, 'T');
  assert.match(single.warning, /single letter/i);
});

test('formatChord and formatChordParts adapt to Mac vs non-Mac platforms', () => {
  assert.deepEqual(formatChordParts('Mod+Shift+Z', { mac: true }), ['⌘', '⇧', 'Z']);
  assert.deepEqual(formatChordParts('Mod+Shift+Z', { mac: false }), ['Ctrl', 'Shift', 'Z']);
  assert.equal(formatChord('Alt+Shift+H', { mac: true }), '⌥ ⇧ H');
  assert.equal(formatChord('Alt+Shift+H', { mac: false }), 'Alt+Shift+H');
  assert.equal(formatChord(null, { mac: false }), '');
});

test('isEditableTarget protects inputs, textareas, selects, contenteditable and ARIA textboxes', () => {
  assert.equal(isEditableTarget(null), false);
  assert.equal(isEditableTarget({ tagName: 'CANVAS' }), false);
  assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false);
  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true);
  assert.equal(isEditableTarget({ tagName: 'textarea' }), true);
  assert.equal(isEditableTarget({ tagName: 'SELECT' }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', getAttribute: k => (k === 'contenteditable' ? '' : null) }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', getAttribute: k => (k === 'contenteditable' ? 'true' : null) }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', getAttribute: k => (k === 'contenteditable' ? 'false' : null) }), false);
  assert.equal(isEditableTarget({ tagName: 'DIV', getAttribute: k => (k === 'role' ? 'textbox' : null) }), true);
  assert.equal(isEditableTarget({ tagName: 'SPAN', closest: () => ({ tagName: 'DIV' }) }), true);
});

test('ShortcutManager persists edits, warns on conflicts, reassigns cleanly and resets', () => {
  const storage = memoryStore();
  const mgr = new ShortcutManager({ storage, actions: DEFAULT_SHORTCUTS });

  assert.equal(mgr.getChord('command.open'), 'Mod+K');
  assert.equal(mgr.getChord('tool.trend'), 'Alt+T');
  assert.equal(mgr.hasCustomBindings(), false);
  assert.equal(mgr.allConflicts().size, 0);

  // Assign a non-conflicting chord
  const r1 = mgr.setChord('tool.trend', 'Alt+L');
  assert.equal(r1.ok, true);
  assert.equal(r1.chord, 'Alt+L');
  assert.deepEqual(r1.conflicts, []);
  assert.equal(mgr.isCustom('tool.trend'), true);
  assert.equal(mgr.hasCustomBindings(), true);

  // Persistence survives reload into a new ShortcutManager instance
  const reloaded = new ShortcutManager({ storage, actions: DEFAULT_SHORTCUTS });
  assert.equal(reloaded.getChord('tool.trend'), 'Alt+L');

  // Assigning a conflicting chord without reassign keeps both and reports conflict on both sides
  const r2 = mgr.setChord('tool.ray', 'Alt+L');
  assert.equal(r2.ok, true);
  assert.equal(r2.conflicts.length, 1);
  assert.equal(r2.conflicts[0].id, 'tool.trend');
  assert.equal(mgr.allConflicts().size, 1);
  assert.equal(mgr.conflictsFor('tool.trend')[0].id, 'tool.ray');

  // Reassigning clears the conflicting binding so conflicts drop back to 0
  const r3 = mgr.setChord('tool.hline', 'Alt+L', { reassign: true });
  assert.equal(r3.ok, true);
  assert.equal(r3.conflicts.length, 0);
  assert.equal(r3.reassigned.length, 2);
  assert.equal(mgr.getChord('tool.trend'), null);
  assert.equal(mgr.getChord('tool.ray'), null);
  assert.equal(mgr.getChord('tool.hline'), 'Alt+L');
  assert.equal(mgr.allConflicts().size, 0);

  // Single reset restores default
  mgr.reset('tool.trend');
  assert.equal(mgr.getChord('tool.trend'), 'Alt+T');
  assert.equal(mgr.isCustom('tool.trend'), false);

  // Reset all clears every override
  mgr.resetAll();
  assert.equal(mgr.hasCustomBindings(), false);
  assert.equal(mgr.getChord('tool.hline'), 'Alt+H');
  assert.equal(mgr.getChord('tool.ray'), 'Alt+R');
  assert.deepEqual(storage.peek(), {});
});

test('ShortcutManager tolerates corrupted storage and ignores typing fields and paused state', () => {
  const damaged = memoryStore(['not-an-object']);
  let hits = [];
  const mgr = new ShortcutManager({
    storage: damaged,
    actions: [
      { id: 'cmd', label: 'Open', defaultChord: 'Mod+K', run: () => hits.push('cmd') },
      { id: 'trend', label: 'Trend', defaultChord: 'Alt+T', run: () => hits.push('trend') },
    ],
  });

  // Fires on normal non-editable target
  let prevented = false;
  const res1 = mgr.handleKeydown({
    ctrlKey: true, key: 'k', code: 'KeyK', target: { tagName: 'BODY' },
    preventDefault() { prevented = true; },
  });
  assert.equal(res1.handled, true);
  assert.equal(prevented, true);
  assert.deepEqual(hits, ['cmd']);

  // Does NOT clash when typing inside an <input>, <textarea>, or contenteditable
  for (const target of [
    { tagName: 'INPUT' },
    { tagName: 'TEXTAREA' },
    { tagName: 'DIV', isContentEditable: true },
  ]) {
    const res = mgr.handleKeydown({ ctrlKey: true, key: 'k', code: 'KeyK', target });
    assert.equal(res.handled, false);
  }
  assert.deepEqual(hits, ['cmd']);

  // Does NOT fire while paused (e.g. during shortcut capture)
  mgr.setPaused(true);
  assert.equal(mgr.handleKeydown({ altKey: true, key: 't', code: 'KeyT', target: { tagName: 'BODY' } }).handled, false);
  mgr.setPaused(false);
  assert.equal(mgr.handleKeydown({ altKey: true, key: 't', code: 'KeyT', target: { tagName: 'BODY' } }).handled, true);
  assert.deepEqual(hits, ['cmd', 'trend']);
});

test('shortcut HTML helpers escape untrusted labels and show conflict warnings', () => {
  assert.match(chordHTML('Mod+K', { mac: false }), /<kbd>Ctrl<\/kbd><kbd>K<\/kbd>/);
  assert.match(chordHTML(null), /Unassigned/);
  const html = shortcutRowHTML({
    id: 'x',
    label: '<img src=x onerror=alert(1)>',
    category: 'Tools',
    chord: 'Alt+T',
    editable: true,
    isCustom: true,
    conflicts: [{ id: 'y', label: '<b>Other</b>', category: 'Tools' }],
  }, { mac: false });
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /<b>Other/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /Conflict with: &lt;b&gt;Other&lt;\/b&gt;/);
});
