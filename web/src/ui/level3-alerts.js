// Watches the order-by-order feed of the symbols on open charts and sends alerts to the alert centre.
// Nothing is requested from the server until the user switches these alerts on.
import { Level3Watch, LEVEL3, LEVEL3_IDS, level3Request } from '../data/alerts/level3.js';
import { available } from '../data/mbo-tools.js';

const INDEX_REASON = 'This index has no order book.';
const GAP_MS = 3000;       // one message per symbol and type in this time: sweeps can come many a second

export class Level3Alerts {
  /** report(root, alert) shows one; note() is called when what is available changes. */
  constructor({ source, roots, isIndex = () => false, settings, report, note = () => {}, now = Date.now }) {
    Object.assign(this, { source, roots, isIndex, settings, report, note, now });
    this.held = new Map(); this.key = '';
  }
  sync() {
    const s = this.settings(), source = this.source(), ask = level3Request(s);
    const wanted = s.on && source && (ask.kinds.length || ask.alerts) ? new Set(this.roots().filter(root => !this.isIndex(root))) : new Set(), key = JSON.stringify(ask);
    for (const [root, h] of this.held) if (!wanted.has(root) || key !== this.key) { h.stop(); this.held.delete(root); }
    this.key = key;
    for (const root of wanted) if (!this.held.has(root)) this.hold(root, source, ask);
  }
  hold(root, source, ask) {
    const h = { watch: new Level3Watch(this.now()), caps: null, last: new Map(), stop: () => {} };
    this.held.set(root, h);
    h.stop = source.watch(root, { kinds: ask.kinds, ...(ask.alerts ? { alerts: true } : {}) }, frame => this.frame(root, h, frame));
  }
  frame(root, h, f) {
    if (this.held.get(root) !== h) return;
    if (f.full) { h.caps = f; h.problem = ''; this.note(); return; }
    if (f.ch === 'error') { h.problem = f.reason || f.error || f.message || 'Not connected'; this.note(); return; }
    const s = this.settings();
    if (!s.on) return;
    const found = [...(f.events ? h.watch.events(f.events, s) : []), ...(f.view === 'alerts' ? h.watch.table(f.data, s) : [])];
    for (const a of found) {
      const type = a.type === 'stack' ? 'pull' : a.type, now = this.now();
      if (now - (h.last.get(type) ?? -Infinity) < GAP_MS) continue;
      h.last.set(type, now); this.report(root, a);
    }
  }
  /** Why a type cannot work for this symbol, or ''. */
  reason(root, id) {
    if (this.isIndex(root)) return INDEX_REASON;
    const h = this.held.get(root), tool = LEVEL3[id].tool;
    if (!h?.caps) return h?.problem || '';
    return available(h.caps, tool) ? '' : h.caps.tools?.[tool]?.reason || h.caps.reason || 'Not available for this symbol';
  }
  estimated(root, id) { return this.held.get(root)?.caps?.tools?.[LEVEL3[id].tool]?.mode === 'estimate'; }
  summary(root) {
    const h = this.held.get(root), s = this.settings(), on = LEVEL3_IDS.filter(id => s[id].on);
    if (!s.on) return 'Icebergs, sweeps, large orders and pulling, from the order-by-order feed';
    if (this.isIndex(root)) return INDEX_REASON;
    if (!on.length) return 'Choose at least one below';
    if (!h) return 'Open a chart to watch its symbol';
    if (h.problem) return h.problem;
    if (!h.caps) return 'Connecting';
    const missing = on.filter(id => this.reason(root, id)).length;
    return missing === on.length ? this.reason(root, on[0]) : `Watching symbols on open charts${missing ? `. ${missing} not available here` : ''}`;
  }
  close() { for (const h of this.held.values()) h.stop(); this.held.clear(); }
}
