// Public entry point for command search (Cmd/Ctrl+K) and editable keyboard shortcuts.
export {
  SHORTCUT_STORAGE_KEY,
  DEFAULT_SHORTCUTS,
  isMacPlatform,
  isEditableTarget,
  normalizeKey,
  normalizeChord,
  validateChord,
  formatChordParts,
  formatChord,
  ShortcutManager,
} from './shortcuts.js';

export {
  RECENTS_STORAGE_KEY,
  MAX_RECENTS,
  CATEGORIES,
  normalizeText,
  parseQuery,
  subsequenceScore,
  scoreCommand,
  commandKey,
  RecentCommands,
  CommandSearch,
} from './search.js';

export {
  chordHTML,
  commandRowHTML,
  shortcutRowHTML,
  mountShortcutsEditor,
  openShortcutsDialog,
  mountCommandPalette,
  openCommandPalette,
} from './palette.js';
