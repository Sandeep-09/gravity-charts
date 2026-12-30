// /api/paper: storage for the paper account, the one-tab lease and orders proposed by agents. SIMULATION ONLY.
// This folder has no way to reach a market: it imports node:fs and node:path and nothing else (see test/paper.test.js).
//
//   GET  /api/paper                    {rev, state, savedAt, lease:{held,until}, proposals}
//   POST /api/paper                    {action, tab, ...} from the chart; every write needs the lease
//          lease {takeover?} · release · save {rev, state} · decide {id, status, orderId?, note?}
//   GET  /api/paper/agent/orders       proposals and their outcome
//   POST /api/paper/agent/orders       {agent, order, reason?, key?} proposes a paper order; it never places one
import fs from 'node:fs';
import path from 'node:path';

export const LEASE_MS = 15000;
export const PROPOSAL_MS = 10 * 60000;
const MAX_BODY = 4 * 1024 * 1024, MAX_AGENT_BODY = 16384, MAX_PROPOSALS = 200, MAX_WAITING = 20;
const TYPES = ['market', 'limit', 'stop', 'stop-limit', 'take', 'take-limit'], TIFS = ['GTC', 'DAY', 'IOC', 'FOK'];

export class PaperError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }
const obj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');

/** Rejects shapes the engine never writes. Meaning is checked by the engine when it loads the state. */
function checkState(state) {
  if (!obj(state) || !Number.isInteger(state.v)) throw new PaperError(400, 'state is required');
  let nodes = 0;
  const walk = (v, depth) => {
    if (++nodes > 200000 || depth > 6) throw new PaperError(413, 'paper state is too large');
    if (typeof v === 'string' && v.length > 1000) throw new PaperError(413, 'paper state has text that is too long');
    if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (obj(v)) for (const [k, x] of Object.entries(v)) { if (k === '__proto__') throw new PaperError(400, 'bad key'); walk(x, depth + 1); }
  };
  walk(state, 0);
  return state;
}

export function cleanProposal(body) {
  const o = body?.order, bad = m => { throw new PaperError(400, m); };
  if (!obj(o)) bad('order is required');
  const agent = text(body.agent, 40), root = text(o.symbol, 40).toUpperCase();
  if (!agent) bad('agent name is required');
  if (!root) bad('order.symbol is required');
  if (!['buy', 'sell'].includes(o.side)) bad('order.side must be buy or sell');
  if (!TYPES.includes(o.type)) bad(`order.type must be one of ${TYPES.join(', ')}`);
  if (!Number.isInteger(o.qty) || o.qty < 1 || o.qty > 1e6) bad('order.qty must be a whole number of at least 1');
  if (o.tif !== undefined && !TIFS.includes(o.tif)) bad(`order.tif must be one of ${TIFS.join(', ')}`);
  const order = { root, side: o.side, type: o.type, qty: o.qty, tif: o.tif || 'GTC', reduceOnly: o.reduceOnly === true };
  for (const k of ['limit', 'stop', 'target', 'stopLoss']) if (o[k] != null) { if (typeof o[k] !== 'number' || !(o[k] > 0) || !Number.isFinite(o[k])) bad(`order.${k} must be a positive number`); order[k] = o[k]; }
  if (/limit/.test(o.type) && !order.limit) bad('order.limit is required for this type');
  if (/stop|take/.test(o.type) && !order.stop) bad('order.stop is required for this type');
  return { agent, order, reason: text(body.reason, 500), key: text(body.key, 80) };
}

export class PaperStore {
  constructor(file, { now = Date.now } = {}) {
    this.file = file; this.now = now; this.lease = null; this.rev = 0; this.savedAt = null; this.state = null; this.proposals = []; this.nextId = 1;
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (raw === undefined) return;
    try {
      const d = JSON.parse(raw);
      if (!obj(d) || !Number.isInteger(d.rev)) throw new Error('unknown format');
      this.rev = d.rev; this.savedAt = d.savedAt || null; this.state = d.state || null;
      this.proposals = Array.isArray(d.proposals) ? d.proposals.filter(p => obj(p) && obj(p.order)) : [];
      this.nextId = 1 + this.proposals.reduce((m, p) => Math.max(m, Number(String(p.id).slice(1)) || 0), 0);
    } catch { fs.renameSync(file, `${file}.unreadable-${now()}`); }   // keep it for the owner; never overwrite it
  }
  held() { return this.lease && this.lease.until > this.now() ? this.lease : null; }
  leaseInfo(tab) { const l = this.held(); return { held: !!l, mine: !!l && l.tab === tab, until: l?.until ?? null }; }
  expire() {
    const now = this.now();
    for (const p of this.proposals) if (p.status === 'waiting' && p.expiresAt <= now) { p.status = 'expired'; p.decidedAt = now; p.note = 'Nobody answered in time.'; }
  }
  view(tab) { this.expire(); return { simulation: true, rev: this.rev, savedAt: this.savedAt, state: this.state, lease: this.leaseInfo(tab), proposals: this.proposals }; }
  agentView() { this.expire(); return { simulation: true, mode: this.agentMode(), orders: this.proposals.map(({ key, ...p }) => p) }; }
  agentMode() { return this.state?.settings?.agent?.mode ?? 'confirm'; }

  /** A hidden tab's timers can be a minute late. If nobody else took the lease it is still in charge; `rev` guards its saves. */
  owner(tab) { const l = this.held(); if (l ? l.tab === tab : this.lease?.tab === tab) { this.lease = { tab, until: this.now() + LEASE_MS }; return; } throw new PaperError(409, 'Another tab is in charge of paper trading.', { lease: this.leaseInfo(tab) }); }
  act(body) {
    if (!obj(body)) throw new PaperError(400, 'invalid request');
    const tab = text(body.tab, 80);
    if (!tab) throw new PaperError(400, 'tab is required');
    this.expire();
    switch (body.action) {
      case 'lease': {
        const l = this.held();
        if (l && l.tab !== tab && body.takeover !== true) return { rev: this.rev, lease: this.leaseInfo(tab), proposals: this.proposals };
        this.lease = { tab, until: this.now() + LEASE_MS };
        return { rev: this.rev, lease: this.leaseInfo(tab), proposals: this.proposals };
      }
      case 'release': if (this.held()?.tab === tab) this.lease = null; return { lease: this.leaseInfo(tab) };
      case 'save':
        this.owner(tab);
        if (body.rev !== this.rev) throw new PaperError(409, 'The paper account changed on the server.', { rev: this.rev, lease: this.leaseInfo(tab) });
        this.write({ state: checkState(body.state) });
        return { rev: this.rev, savedAt: this.savedAt, lease: this.leaseInfo(tab) };
      case 'decide': {
        this.owner(tab);
        const p = this.proposals.find(x => x.id === body.id);
        if (!p) throw new PaperError(404, 'proposal not found');
        if (p.status !== 'waiting') throw new PaperError(409, `This proposal is already ${p.status}.`);
        if (!['accepted', 'refused'].includes(body.status)) throw new PaperError(400, 'status must be accepted or refused');
        Object.assign(p, { status: body.status, decidedAt: this.now(), decidedBy: body.automatic === true ? 'limits' : 'owner', orderId: text(body.orderId, 40) || null, note: text(body.note, 300) });
        this.write({});
        return { proposals: this.proposals };
      }
      default: throw new PaperError(400, 'unknown action');
    }
  }
  propose(body) {
    const c = cleanProposal(body);
    this.expire();
    if (this.agentMode() === 'off') throw new PaperError(403, 'The owner has switched agent orders off.');
    const again = c.key && this.proposals.find(p => p.key === c.key && p.agent === c.agent);
    if (again) return again;                                       // a retried request must not become a second order
    if (this.proposals.filter(p => p.status === 'waiting').length >= MAX_WAITING) throw new PaperError(429, 'Too many proposals are waiting for the owner.');
    const now = this.now(), p = { id: 'p' + this.nextId++, ...c, status: 'waiting', createdAt: now, expiresAt: now + PROPOSAL_MS, decidedAt: null, decidedBy: null, orderId: null, note: '' };
    this.proposals.push(p);
    if (this.proposals.length > MAX_PROPOSALS) this.proposals.splice(0, this.proposals.length - MAX_PROPOSALS);
    this.write({});
    return p;
  }
  write(change) {
    const state = change.state ?? this.state, rev = change.state ? this.rev + 1 : this.rev, savedAt = this.now(), tmp = this.file + '.tmp';
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ rev, savedAt, state, proposals: this.proposals }), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.rev = rev; this.state = state; this.savedAt = savedAt;
  }
}

async function readJson(req, max) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new PaperError(415, 'send application/json');
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new PaperError(413, 'request is too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new PaperError(400, 'invalid JSON'); }
}
/** Keeps other web sites out. It is not a login: anything that can reach this port may use it. */
function sameSite(req, allowed) {
  const host = req.headers.host;
  let name; try { name = new URL('http://' + host).hostname; } catch { throw new PaperError(403, 'invalid host'); }
  if (!['localhost', '127.0.0.1', '[::1]', ...allowed].includes(name)) throw new PaperError(403, 'host is not allowed');
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new PaperError(403, 'cross-site request');
  if (req.headers.origin) { let o; try { o = new URL(req.headers.origin); } catch { throw new PaperError(403, 'invalid origin'); } if (o.host !== host) throw new PaperError(403, 'origin does not match'); }
}

/** Returns handle(req, res, url) -> true when the path was one of ours. allowedHosts: host names besides loopback. */
export function createPaperApi({ dataDir, allowedHosts = [], now = Date.now, store = null }) {
  const reply = (res, code, body) => { if (res.headersSent || res.destroyed) return; const b = Buffer.from(JSON.stringify(body)); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': b.length }); res.end(b); };
  return async function handle(req, res, url) {
    if (url.pathname !== '/api/paper' && url.pathname !== '/api/paper/agent/orders') return false;
    try {
      sameSite(req, allowedHosts);
      store ||= new PaperStore(path.join(dataDir, 'paper.json'), { now });
      const agent = url.pathname !== '/api/paper';
      if (req.method === 'GET') reply(res, 200, agent ? store.agentView() : store.view(url.searchParams.get('tab')));
      else if (req.method !== 'POST') reply(res, 405, { error: 'method not allowed' });
      else if (agent) reply(res, 202, store.propose(await readJson(req, MAX_AGENT_BODY)));
      else reply(res, 200, store.act(await readJson(req, MAX_BODY)));
    } catch (e) { reply(res, e.status || 500, { error: e.status ? e.message : 'paper storage failed', ...e.extra }); }
    return true;
  };
}
