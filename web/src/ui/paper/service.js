// Runs the paper engine in the one tab that holds the lease: feeds it prices, saves the account, answers agent proposals.
// Other tabs show the same account and cannot place, change or fill anything.
import { Emitter, store as browserStore } from '../../util.js';
import { PaperEngine, defaultState } from './engine.js';

const API = '/api/paper';
const BEAT_MS = 5000, SAVE_MS = 250, LOCAL_KEY = 'paperAccount';

export class PaperTrading extends Emitter {
  /**
   * feed: see feed.js. notify(kind, detail): shows fills and problems. confirm(preview) -> Promise<boolean>.
   * request, locks, storage and now exist for tests.
   */
  constructor({ feed, notify = () => {}, confirm = async () => true, request = options => globalThis.fetch(API, options), locks = globalThis.navigator?.locks, storage = browserStore, now = Date.now, tab = null }) {
    super();
    Object.assign(this, { feed, notify, confirm, request, locks, storage, now });
    this.tab = tab || (globalThis.crypto?.randomUUID?.() ?? String(Math.random()));
    this.engine = new PaperEngine(null, { now });
    this.role = 'starting';        // starting | owner | viewer | offline
    this.mode = 'server';          // server | browser
    this.rev = 0; this.savedAt = null; this.dirty = false; this.saving = null; this.proposals = []; this.deciding = new Set();
    this.watched = new Map(); this.activeRoot = null; this.active = false; this.closed = false;
  }

  // ---------------------------------------------------------------- start and lease
  async start() {
    this.offSymbols = this.feed.onSymbols?.(() => { this.syncInstruments(); this.emit('change'); });
    await this.beat();
    if (!this.closed) this.timer = setInterval(() => this.beat(), BEAT_MS);
    this.onHide = () => { if (this.role === 'owner') { this.flush(); this.post({ action: 'release' }, true).catch(() => {}); } };
    globalThis.addEventListener?.('pagehide', this.onHide);
    this.onShow = e => { if (e.persisted) this.beat(); };
    globalThis.addEventListener?.('pageshow', this.onShow);
  }
  destroy() {
    this.closed = true; clearInterval(this.timer); clearTimeout(this.saveTimer); this.offSymbols?.(); this.releaseLock?.();
    globalThis.removeEventListener?.('pagehide', this.onHide); globalThis.removeEventListener?.('pageshow', this.onShow);
    for (const off of this.watched.values()) off(); this.watched.clear();
  }

  async call(options) {
    const r = await this.request({ cache: 'no-store', ...options });
    const body = await r.json().catch(() => null);
    if (!r.ok || !body) throw Object.assign(new Error(body?.error || `HTTP ${r.status}`), { status: r.ok ? 0 : r.status });
    return body;
  }
  post(body, keepalive = false) { return this.call({ method: 'POST', keepalive, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tab: this.tab, ...body }) }); }

  async beat({ takeover = false } = {}) {
    if (this.closed || this.beating) return this.beating;
    this.beating = (this.mode === 'browser' ? this.beatBrowser() : this.beatServer(takeover)).finally(() => { this.beating = null; });
    return this.beating;
  }
  async beatServer(takeover) {
    let r;
    try { r = await this.post({ action: 'lease', takeover }); } catch (e) {
      if ((e.status === 404 || e.status === 405) && this.role === 'starting') { this.mode = 'browser'; return this.beatBrowser(); }
      return this.setRole('offline');
    }
    this.setProposals(r.proposals);
    if (!r.lease.mine) {
      if (r.rev !== this.rev || this.role !== 'viewer') await this.load().catch(() => {});
      return this.setRole('viewer');
    }
    if (this.role !== 'owner') {
      // Our own unsaved fills survive a short outage only if nobody else has saved since.
      if (!(this.role === 'offline' && this.dirty && r.rev === this.rev)) { try { await this.load(); } catch { return this.setRole('offline'); } }
      this.setRole('owner');
    }
    this.housekeeping();
  }
  /** Older servers have no paper route: keep the account in this browser, still with one tab in charge. */
  async beatBrowser() {
    if (this.role === 'owner') return this.housekeeping();
    const got = !this.locks || await new Promise(done => {
      this.locks.request('gravity-paper', { ifAvailable: true }, lock => { done(!!lock); return lock ? new Promise(r => { this.releaseLock = r; }) : null; }).catch(() => done(false));
    });
    this.engine = new PaperEngine(this.storage.get(LOCAL_KEY, null), { now: this.now });
    this.syncInstruments();
    this.setRole(got ? 'owner' : 'viewer'); this.emit('change');
  }
  async load() {
    const r = await this.call();
    this.rev = r.rev; this.savedAt = r.savedAt; this.dirty = false;
    this.engine = new PaperEngine(r.state || defaultState(this.now()), { now: this.now });
    this.syncInstruments(); this.setProposals(r.proposals); this.emit('change');
  }
  setRole(role) {
    if (this.role === role) return;
    this.role = role; this.syncWatch(); this.emit('change');
  }
  /** Make this tab the one that places orders. */
  takeOver() { return this.mode === 'server' ? this.beat({ takeover: true }) : this.beat(); }
  get canTrade() { return this.role === 'owner'; }
  why() {
    return this.role === 'viewer' ? 'Another tab is in charge of paper trading.' : this.role === 'offline' ? 'The chart server cannot be reached. Paper orders are paused.' : 'Paper trading is starting.';
  }

  housekeeping() {
    const gone = this.engine.expire();
    if (gone.length) this.changed();
    else if (this.markDirty) { this.markDirty = false; this.queueSave(); }
    this.syncWatch(); this.answerAgents();
  }

  // ---------------------------------------------------------------- saving
  changed() { this.dirty = true; this.queueSave(); this.syncWatch(); this.emit('change'); }
  queueSave() { this.dirty = true; clearTimeout(this.saveTimer); this.saveTimer = setTimeout(() => this.flush(), SAVE_MS); }
  async flush() {
    clearTimeout(this.saveTimer);
    if (!this.dirty || this.role !== 'owner') return;
    if (this.mode === 'browser') { this.dirty = false; this.storage.set(LOCAL_KEY, this.engine.toJSON()); return; }
    if (this.saving) return this.saving;
    this.dirty = false;
    this.saving = this.post({ action: 'save', rev: this.rev, state: this.engine.toJSON() }).then(r => { this.rev = r.rev; this.savedAt = r.savedAt; }, async e => {
      if (e.status === 409) { await this.load().catch(() => {}); this.setRole('viewer'); this.notify('error', 'Another tab took over paper trading.'); return; }
      this.dirty = true; this.setRole('offline'); this.notify('error', 'The paper account could not be saved.');
    }).finally(() => { this.saving = null; if (this.dirty && this.role === 'owner') this.queueSave(); });
    return this.saving;
  }

  // ---------------------------------------------------------------- prices
  syncInstruments() {
    const roots = new Set([...this.watched.keys(), ...this.engine.working().map(o => o.root), ...Object.keys(this.engine.state.positions), this.activeRoot].filter(Boolean));
    for (const root of roots) this.learn(root);
  }
  learn(root) { const m = this.feed.meta(root); return m ? this.engine.setInstrument(root, m) : this.engine.instrument(root); }
  /** open: the paper panel is showing, so the active symbol needs live prices as well. */
  setActive(root, open = this.active) { this.activeRoot = root; this.active = open; if (root) this.learn(root); this.syncWatch(); this.emit('change'); }
  syncWatch() {
    const want = new Set();
    if (this.role === 'owner') {
      for (const o of this.engine.working()) want.add(o.root);
      for (const p of Object.keys(this.engine.state.positions)) want.add(p);
      for (const p of this.waiting()) if (this.feed.meta(p.order.root)) want.add(p.order.root);
      if (this.active && this.activeRoot) want.add(this.activeRoot);
    }
    for (const [root, off] of this.watched) if (!want.has(root)) { off(); this.watched.delete(root); }
    for (const root of want) if (!this.watched.has(root)) {
      this.learn(root);
      this.watched.set(root, this.feed.watch(root, { trade: rows => this.onTrades(root, rows), book: b => this.after(this.engine.onBook(root, b)) }));
    }
  }
  onTrades(root, rows) {
    if (this.role !== 'owner') return;
    const events = rows.flatMap(t => this.engine.onTrade(root, t));
    if (this.engine.position(root)) this.markDirty = true;
    this.after(events);
  }
  after(events) {
    if (this.role !== 'owner') return;
    for (const e of events) if (e.kind === 'fill') this.notify('fill', e); else if (e.kind === 'cancel') this.notify('cancel', e);
    if (events.length) this.changed(); else this.emit('tick');
  }

  // ---------------------------------------------------------------- owner actions
  guard(fn) { if (!this.canTrade) return { ok: false, reason: this.why() }; const r = fn(); if (r?.ok !== false) this.changed(); return r; }
  async submit(req, origin = 'ticket') {
    if (!this.canTrade) return { ok: false, reason: this.why() };
    this.learn(req.root);
    const c = this.engine.check(req);
    if (!c.ok) return c;
    if (this.engine.state.settings.confirm && !await this.confirm(c)) return { ok: false, reason: 'Not sent.', dismissed: true };
    return this.guard(() => this.engine.place(req, { origin }));   // checked again: price and role can change while the question is open
  }
  cancel(id) { return this.guard(() => ({ ok: this.engine.cancel(id) })); }
  cancelAll(root) { return this.guard(() => ({ ok: true, count: this.engine.cancelAll(root) })); }
  modify(id, patch) { return this.guard(() => this.engine.modify(id, patch)); }
  closePosition(root, options) { return this.guard(() => this.engine.close(root, options)); }
  setSettings(patch) { return this.guard(() => { this.engine.setSettings(patch); return { ok: true }; }); }
  setNote(id, note) { return this.guard(() => ({ ok: this.engine.setNote(id, note) })); }
  reset(currency, balance) { return this.guard(() => ({ ok: this.engine.reset(currency, balance) })); }

  // ---------------------------------------------------------------- agent proposals
  setProposals(list) { if (!Array.isArray(list)) return; const key = JSON.stringify(list); if (key === this.proposalKey) return; this.proposalKey = key; this.proposals = list; this.syncWatch(); this.emit('change'); }
  waiting() { return this.proposals.filter(p => p.status === 'waiting' && p.expiresAt > this.now()); }
  review(p) { this.learn(p.order.root); return this.engine.checkAgent(p.order); }
  answerAgents() { for (const p of this.waiting()) if (!this.deciding.has(p.id) && this.review(p).automatic) this.decide(p.id, true, { automatic: true }); }
  /** The server records the answer first, so a proposal can become at most one order. */
  async decide(id, accept, { automatic = false } = {}) {
    if (!this.canTrade) return { ok: false, reason: this.why() };
    const p = this.waiting().find(x => x.id === id);
    if (!p || this.deciding.has(id)) return { ok: false, reason: 'This proposal is no longer waiting.' };
    if (accept) { const c = this.review(p); if (!c.ok) return c; }
    this.deciding.add(id);
    try {
      const r = await this.post({ action: 'decide', id, status: accept ? 'accepted' : 'refused', automatic });
      this.setProposals(r.proposals);
      if (!accept) return { ok: true };
      const placed = this.guard(() => this.engine.place(p.order, { origin: 'agent', agent: p.agent, proposalId: id }));
      if (!placed.ok) this.notify('error', `The agent order was accepted but not placed: ${placed.reason}`);
      return placed;
    } catch (e) { return { ok: false, reason: e.message }; } finally { this.deciding.delete(id); }
  }
}
