// Dhan's aggregated market-by-price feed. Quantities exposed by Gravity are lots.
export const IST_OFFSET = 19800000;
export function parseDepth(message, securityId, levels = 200) {
  const out = [];
  for (let p = 0; p < message.length;) {
    if (p + 12 > message.length) throw new Error('truncated depth header');
    const len = message.readUInt16LE(p), code = message[p + 2];
    if (len < 12 || p + len > message.length) throw new Error('invalid depth length');
    if (code === 50) throw new DhanDisconnect(len >= 14 ? message.readUInt16LE(p + 12) : 0);
    if ((len - 12) % 16) throw new Error('invalid depth rows');
    const sid = message.readUInt32LE(p + 4), segment = message[p + 3];
    const instrument = securityId instanceof Map ? securityId.get(instrumentKey(segment, sid)) : null;
    if ((code === 41 || code === 51) && (instrument || sid === +securityId)) {
      const count = (len - 12) / 16;
      if (count > levels || (levels === 20 && count !== 20) || (levels === 200 && message.readUInt32LE(p + 8) !== count)) throw new Error('invalid depth count');
      const rows = [];
      for (let j = p + 12; j < p + len; j += 16) {
        const price = message.readDoubleLE(j), quantity = message.readUInt32LE(j + 8), orders = message.readUInt32LE(j + 12);
        if (!Number.isFinite(price) || price < 0) throw new Error('invalid depth price');
        if (price > 0 && quantity > 0) rows.push({ price, quantity, orders });
      }
      out.push({ side: code === 41 ? 'bid' : 'ask', rows, ...(instrument ? { instrument, securityId: sid, segment, sequence: message.readUInt32LE(p + 8) } : {}) });
    }
    p += len;
  }
  return out;
}

export function parseQuotes(message, securityId) {
  const out = [];
  for (let p = 0; p < message.length;) {
    if (p + 8 > message.length) throw new Error('truncated quote header');
    const code = message[p], len = message.readUInt16LE(p + 1);
    if (len < 8 || p + len > message.length) throw new Error('invalid quote length');
    if (code === 50) throw new DhanDisconnect(len >= 10 ? message.readUInt16LE(p + 8) : 0);
    const sid = message.readUInt32LE(p + 4), segment = message[p + 3];
    const instrument = securityId instanceof Map ? securityId.get(instrumentKey(segment, sid)) : null;
    if (code === 6 && instrument && len >= 16) out.push({ type: 'previous', instrument, securityId: sid, segment, prevClose: message.readFloatLE(p + 8) });
    // IDX_I ticker packets contain only LTP and LTT; never derive traded volume.
    if (code === 2 && segment === 0 && instrument?.kind === 'INDEX') {
      if (len < 16) throw new Error('truncated index ticker');
      const price = message.readFloatLE(p + 8);
      if (!(price > 0) || !Number.isFinite(price)) throw new Error('invalid index price');
      out.push({ type: 'price', instrument, securityId: sid, segment, price, rawTs: message.readUInt32LE(p + 12) * 1000 });
    }
    if (code === 8 && (instrument || sid === +securityId)) {
      if (len < 162) throw new Error('truncated full packet');
      const price = message.readFloatLE(p + 8), volume = message.readUInt32LE(p + 22);
      if (!(price > 0) || !Number.isFinite(price)) throw new Error('invalid quote price');
      const book = { bids: [], asks: [] };
      for (let n = 0; n < 5; n++) {
        const offset = p + 62 + n * 20;
        for (const [side, qty, orders, px] of [['bids', 0, 8, 12], ['asks', 4, 10, 16]]) {
          const price = message.readFloatLE(offset + px), quantity = message.readUInt32LE(offset + qty);
          if (Number.isFinite(price) && price > 0 && quantity > 0) book[side].push({ price, quantity, orders: message.readUInt16LE(offset + orders) });
        }
      }
      out.push({ ...(instrument ? { instrument, securityId: sid, segment } : {}), book, open: message.readFloatLE(p + 46), price, volume, lastQty: message.readUInt16LE(p + 12), rawTs: message.readUInt32LE(p + 14) * 1000,
        oi: message.readUInt32LE(p + 34), prevClose: message.readFloatLE(p + 50),
        bid: message.readFloatLE(p + 74), ask: message.readFloatLE(p + 78) });
    }
    p += len;
  }
  return out;
}

// Live LTT was verified against wall time and REST candles: this feed encodes IST wall
// seconds as epoch. REST history already uses UTC and must NOT receive this correction.
export function quoteTime(rawTs, offset = IST_OFFSET) { return rawTs - offset; }

// Ticker LTT is documented as UTC epoch; Full futures packets have also been
// observed using IST wall epoch. Select a plausible exchange clock without ever
// replacing the source timestamp with receipt time, and expose its chosen offset.
export function indexQuoteTime(rawTs, receivedAt, knownOffset = null) {
  const offsets = knownOffset == null ? [0, IST_OFFSET] : [knownOffset];
  const candidates = offsets.map(offset => ({ ts: rawTs - offset, offset })).filter(({ ts }) => {
    if (!Number.isFinite(ts) || !(rawTs > 0) || ts > receivedAt + 60000 || ts < receivedAt - 7 * 86400000) return false;
    const minute = Math.floor((ts + IST_OFFSET) % 86400000 / 60000);
    return minute >= 555 && minute <= 930;
  }).sort((a, b) => Math.abs(receivedAt - a.ts) - Math.abs(receivedAt - b.ts));
  if (!candidates.length) throw new Error('Dhan index timestamp outside expected session/range');
  return candidates[0];
}

export function tickRuleSide(price, previousPrice, previousSide = 1) {
  return previousPrice != null && price !== previousPrice ? (price > previousPrice ? 1 : -1) : previousSide;
}

export class QuoteTracker {
  constructor({ lotSize, tick, timestampOffsetMs = IST_OFFSET, classification = 'quote-tick' }) {
    Object.assign(this, { lotSize, tick, timestampOffsetMs, classification });
    this.reset();
  }
  reset() { this.volume = null; this.lastTs = 0; this.price = null; this.lastRecordedPrice = null; this.side = 1; this.day = null; }
  push(q, receivedAt) {
    const ts = quoteTime(q.rawTs, this.timestampOffsetMs);
    if (ts > receivedAt + 60000 || ts < receivedAt - 7 * 86400000) throw new Error('Dhan trade timestamp outside expected range');
    if (ts < this.lastTs) return null;
    const day = Math.floor((ts + IST_OFFSET) / 86400000);
    if (this.volume != null && q.volume < this.volume && day === this.day) return null; // reordered packet, not a session reset
    const prior = this.volume, previousPrice = this.price;
    const changedDay = this.day !== day; this.day = day;
    this.lastTs = ts; this.price = Math.round(q.price / this.tick) * this.tick;
    this.volume = q.volume;
    // Baseline on every connection/session; never manufacture trades for an offline gap.
    if (prior === null || changedDay || q.volume < prior) { this.lastRecordedPrice = this.price; this.side = 1; return null; }
    if (q.volume === prior) return null;
    const size = (q.volume - prior) / this.lotSize;
    const bid = Math.round(q.bid / this.tick) * this.tick, ask = Math.round(q.ask / this.tick) * this.tick;
    if (this.classification === 'tick') {
      this.side = tickRuleSide(this.price, this.lastRecordedPrice, this.side);
    }
    else if (bid > 0 && ask > bid && this.price >= ask) this.side = 1;
    else if (bid > 0 && ask > bid && this.price <= bid) this.side = -1;
    else if (previousPrice != null && this.price !== previousPrice) this.side = this.price > previousPrice ? 1 : -1;
    // A cumulative-volume increment may contain several fills; price/side allocation is estimated.
    this.lastRecordedPrice = this.price;
    return [ts, Math.round(this.price * 1e6) / 1e6, size, this.side, null, null];
  }
}

export function parseCsv(text) {
  return text.trim().split(/\r?\n/).map(line => {
    const row = []; let value = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { if (quoted && line[i + 1] === '"') { value += '"'; i++; } else quoted = !quoted; }
      else if (c === ',' && !quoted) { row.push(value); value = ''; } else value += c;
    }
    row.push(value); return row;
  });
}
export function selectNiftyContract(csv, now = Date.now()) {
  // The NSE directory is large. Parse only candidate lines, rather than allocating an
  // object for every option strike inside the live ingest worker.
  const lines = csv.trim().split(/\r?\n/), head = parseCsv(lines.shift())[0];
  const rows = lines.filter(line => line.includes('FUTIDX') && line.includes('NIFTY-')).map(line => parseCsv(line)[0]);
  const candidates = rows.map(row => Object.fromEntries(head.map((k, i) => [k, row[i]])))
    .filter(r => r.SEM_EXM_EXCH_ID === 'NSE' && r.SEM_SEGMENT === 'D' && r.SEM_INSTRUMENT_NAME === 'FUTIDX' && /^NIFTY-/.test(r.SEM_TRADING_SYMBOL))
    .map(r => ({ ...r, expiryMs: Date.parse(r.SEM_EXPIRY_DATE.slice(0, 10) + 'T15:30:00+05:30') }))
    .filter(r => r.expiryMs >= now).sort((a, b) => a.expiryMs - b.expiryMs);
  const r = candidates[0];
  if (!r) throw new Error('No unexpired Nifty futures in Dhan instrument directory');
  const date = new Date(r.expiryMs), tick = +r.SEM_TICK_SIZE / 100, lotSize = +r.SEM_LOT_UNITS;
  if (!(tick > 0) || !(lotSize > 0) || !/^\d+$/.test(r.SEM_SMST_SECURITY_ID)) throw new Error('Invalid Nifty instrument metadata');
  return { symbol: 'NIFTY' + 'FGHJKMNQUVXZ'[date.getUTCMonth()] + String(date.getUTCFullYear()).slice(-1),
    securityId: r.SEM_SMST_SECURITY_ID, tradingSymbol: r.SEM_TRADING_SYMBOL, expiry: r.SEM_EXPIRY_DATE.slice(0, 10), tick, lotSize,
    timestampOffsetMs: IST_OFFSET };
}

export const instrumentKey = (segment, securityId) => `${segment}:${securityId}`;
export const segmentByte = segment => segment === 'IDX_I' ? 0 : segment === 'NSE_EQ' ? 1 : segment === 'NSE_FNO' ? 2 : null;
export class DhanDisconnect extends Error {
  constructor(code) { super(`Dhan disconnected (${code})`); this.code = code; }
}
export function subscribeChunks(instruments, requestCode = 21, size = 100) {
  const messages = []; size = Math.max(1, Math.min(100, size));
  for (let p = 0; p < instruments.length; p += size) {
    const list = instruments.slice(p, p + size).map(i => ({ ExchangeSegment: i.segment, SecurityId: String(i.securityId) }));
    messages.push({ RequestCode: requestCode, InstrumentCount: list.length, InstrumentList: list });
  }
  return messages;
}
