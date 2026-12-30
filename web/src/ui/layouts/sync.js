// Symbol, interval and time sync between the charts of one layout. Saved with the layout as ws.sync.
import { goTo } from './navigate.js';

export const SYNC_KINDS = [['symbol', 'Sync symbol'], ['interval', 'Sync interval'], ['time', 'Sync time']];

export class LayoutSync {
  constructor(app) { this.app = app; this.busy = false; this.source = null; }
  on(kind) { return this.app.ws.sync?.[kind] === true; }
  set(kind, value) {
    const ws = this.app.ws; ws.sync = { symbol: false, interval: false, time: false, ...ws.sync, [kind]: !!value };
    this.app.save();
    if (value) this.push(this.app.active, kind); // the other charts follow the active one right away
  }
  attach(ch) {
    let { root, tf } = ch.s;
    ch.on('settings', () => {
      const symbol = ch.s.root !== root, interval = ch.s.tf !== tf; ({ root, tf } = ch.s);
      if (this.busy) return;
      if (symbol && this.on('symbol')) this.push(ch, 'symbol');
      if (interval && this.on('interval')) this.push(ch, 'interval');
      if ((symbol || interval) && this.on('time')) this.push(ch, 'time');
    });
    ch.on('touch', () => { this.source = ch; });
    // Only the chart the user is moving leads; a chart that moved because it followed does not.
    ch.on('view', () => { if (!this.busy && this.on('time') && ch === this.leader()) this.push(ch, 'time'); });
  }
  leader() { return this.app.charts.includes(this.source) ? this.source : this.app.active; }
  push(from, kind) {
    const others = this.app.charts.filter(c => c !== from); if (!from || !others.length) return;
    const edge = kind === 'time' && from.ro != null && from.bars.length ? from.timeAtX(from.plotW) : null;
    this.busy = true;
    try {
      for (const ch of others) {
        if (kind === 'symbol' && ch.s.root !== from.s.root) ch.setSymbol(from.s.root);
        if (kind === 'interval' && ch.s.tf !== from.s.tf) ch.setTf(from.s.tf);
        if (edge != null) from.lastInView() ? ch.ro != null && !ch.lastInView() && ch.scrollToLive() : goTo(ch, { kind: 'edge', t: edge });
      }
    } finally { this.busy = false; }
  }
}
