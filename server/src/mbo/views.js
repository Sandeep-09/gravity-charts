// What a client may ask for on top of the plain `mbo` channel: event kinds added after v1.6, and "views",
// live answers that cost nothing until somebody asks. Clients asking for the same view share one answer.
import { ASKED_KINDS } from './kinds.js';

export const MAX_VIEWS = 64;               // different live views on the whole server
const bad = (m) => { throw new Error(m); };

/** type -> (raw, estimate) => cleaned arguments. Filled by the tools. */
export const VIEW_ARGS = {};

export function viewOf(type, raw, estimate = false) {
  const args = VIEW_ARGS[type](raw && typeof raw === 'object' ? raw : {}, estimate);
  return { key: `${type}:${JSON.stringify(args)}`, type, args };
}

/** The `mbo` field of a subscribe message → {kinds, views}. Throws a readable error. */
export function parseMboOptions(raw, estimate = false) {
  if (raw === undefined || raw === null) return { kinds: [], views: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) bad('mbo must be an object');
  const kinds = raw.kinds === undefined ? [] : raw.kinds;
  if (!Array.isArray(kinds) || kinds.some((k) => !ASKED_KINDS.includes(k))) bad(`mbo.kinds must be from ${ASKED_KINDS.join(',')}`);
  const views = [];
  for (const type in VIEW_ARGS) if (raw[type]) views.push(viewOf(type, raw[type], estimate));
  return { kinds: ASKED_KINDS.filter((k) => kinds.includes(k)), views };
}
