// Fast line handling for DataProbe JSONL. Only `trade`, `depth_diff`/`depth_pdiff`, `checkpoint` and the segment
// markers are JSON.parse'd; everything else is skipped after a cheap byte sniff of the header.

const TYPE = Buffer.from('"type":"');
const RX = Buffer.from('"received_at_ms":');
const HEADER_MAX = 600; // the envelope fields (seq, session, received_at_ms, type) come before `data`

export const T_OTHER = 0, T_TRADE = 1, T_DIFF = 2, T_CHECKPOINT = 3, T_SEG_START = 4, T_SEG_END = 5, T_PDIFF = 6;

/** Classify one line by its "type" without parsing it. */
export function sniffType(buf, start, end) {
  const lim = Math.min(end, start + HEADER_MAX);
  const p = buf.indexOf(TYPE, start);
  if (p < 0 || p >= lim) return T_OTHER;
  const q = p + 8;
  switch (buf[q]) {
    case 116: // t
      return buf[q + 1] === 114 && buf[q + 5] === 34 ? T_TRADE : T_OTHER; // "trade"
    case 100: // d
      if (buf[q + 1] === 101 && buf[q + 5] === 95 && buf[q + 6] === 99 && buf[q + 16] === 34) return T_CHECKPOINT; // "depth_checkpoint"
      if (buf[q + 1] !== 101 || buf[q + 5] !== 95) return T_OTHER;
      if (buf[q + 6] === 100) return T_DIFF;                                   // "depth_diff"
      return buf[q + 6] === 112 && buf[q + 11] === 34 ? T_PDIFF : T_OTHER;     // "depth_pdiff" (probe 1.4+)
    case 99: // c
      return buf[q + 1] === 104 && buf[q + 2] === 101 ? T_CHECKPOINT : T_OTHER; // "checkpoint"
    case 115: // s
      if (buf[q + 1] !== 101 || buf[q + 7] !== 95) return T_OTHER; // "segment_"
      if (buf[q + 8] === 115) return T_SEG_START;
      if (buf[q + 8] === 101) return T_SEG_END;
      return T_OTHER;
    default:
      return T_OTHER;
  }
}

/** received_at_ms from the envelope, or 0. */
export function sniffReceived(buf, start, end) {
  const lim = Math.min(end, start + HEADER_MAX);
  const p = buf.indexOf(RX, start);
  if (p < 0 || p >= lim) return 0;
  let v = 0;
  for (let i = p + 17; i < lim; i++) {
    const c = buf[i];
    if (c < 48 || c > 57) break;
    v = v * 10 + (c - 48);
  }
  return v;
}

/** Splits a byte stream into complete lines; keeps the partial tail between pushes. */
export class LineSplitter {
  constructor() {
    this.rest = null;
  }

  /** Calls fn(buf, start, end) per complete line; returns the number of bytes consumed from this chunk's stream. */
  push(chunk, fn) {
    let buf = chunk;
    if (this.rest) {
      buf = Buffer.concat([this.rest, chunk]);
      this.rest = null;
    }
    let s = 0;
    for (;;) {
      const nl = buf.indexOf(10, s);
      if (nl < 0) break;
      if (nl > s) fn(buf, s, nl);
      s = nl + 1;
    }
    if (s < buf.length) this.rest = buf.subarray(s).length > 64 << 20 ? null : Buffer.from(buf.subarray(s)); // drop absurd >64MB partials
    return buf.length - (this.rest ? this.rest.length : 0);
  }

  pending() {
    return this.rest ? this.rest.length : 0;
  }

  reset() {
    this.rest = null;
  }
}
