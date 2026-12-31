// Follows one contract's recording on its own file handle. The live ingest worker reads the same files;
// nothing is shared, so this reader can fall behind, fail or restart without the charts noticing.
import fs from 'node:fs';
import { LineSplitter } from '../lines.js';
import { JsonlReader, GzReader } from '../segreader.js';
import { listFolders, listSegments, snapshotPath, mtimeMs } from '../probe.js';

const LIVE_MS = 3 * 60e3, SWITCH_MS = 10e3, MAX_BACKLOG_SEGMENTS = 3, STEP_BYTES = 4 << 20, QUIET_MS = 15e3;

export class MboReader {
  /** stream: MboStream. saved: {folder, session, seg, offset} from the last run. */
  constructor({ contract, stream, saved = null, log = () => {} }) {
    Object.assign(this, { contract, stream, saved, log });
    this.folder = null; this.reader = null; this.cur = null; this.finished = null;
    this.splitter = new LineSplitter();
    this.offset = 0; this.streamPos = 0; this.replayUntil = 0;
    this.lastDataAt = Date.now(); this.checkedAt = 0; this.dropped = null; this.dropAt = 0;
    this.bytes = 0;
  }

  /** Lines read before the last restart: rebuild state from them, but do not announce their events again. */
  get replaying() { return this.replayUntil > 0 && this.offset <= this.replayUntil; }

  /** Stay with the current folder while it is written; move when another one is clearly the live one. */
  pickFolder(now = Date.now()) {
    if (now - this.checkedAt < (this.folder ? 5000 : 2000)) return;
    this.checkedAt = now;
    let best = null, mine = 0;
    for (const f of listFolders()) {
      if (f.contract !== this.contract) continue;
      let m = mtimeMs(snapshotPath(f.folder));
      if (now - m > LIVE_MS) { const last = listSegments(f.dir).at(-1); m = Math.max(m, last?.jsonl ? mtimeMs(last.jsonl) : 0); }
      if (f.folder === this.folder?.folder) mine = m;
      if (now - m <= LIVE_MS && (!best || m > best.m)) best = { f, m };
    }
    if (best && best.f.folder !== this.folder?.folder && best.m - mine > SWITCH_MS) {
      this.log(`following ${best.f.folder}`);
      if (this.folder) this.saved = null;
      this.close(); this.finished = null; this.folder = best.f; this.dropped = null;
      this.stream.reconnect();
    }
    if (this.folder) this._drops(now);
  }

  /** The recorder counts updates it had to drop under load; evidence from such a period is weaker. */
  _drops(now) {
    try {
      const n = JSON.parse(fs.readFileSync(snapshotPath(this.folder.folder), 'utf8')).event_recorder?.dropped_callbacks;
      if (!Number.isFinite(n)) return;
      if (this.dropped !== null && n > this.dropped) this.dropAt = now;
      this.dropped = n;
    } catch { /* being rewritten or missing */ }
    this.stream.engine.lossy = this.dropAt > 0 && now - this.dropAt < 30e3;
  }

  _open() {
    const segs = listSegments(this.folder.dir);
    if (!segs.length) return false;
    const at = (x) => segs.findIndex((s) => s.session === x.session && s.seg === x.seg);
    let pick;
    if (this.finished) {
      const i = at(this.finished);
      pick = i >= 0 ? segs[i + 1] : segs.find((s) => s.session !== this.finished.session || s.seg > this.finished.seg);
      if (!pick) return false;
      if (segs.length - 1 - segs.indexOf(pick) > MAX_BACKLOG_SEGMENTS) { pick = segs.at(-1); this.stream.reconnect(); } // too far behind: skip ahead
    } else {
      pick = segs.at(-1);
      if (this.saved?.folder === this.folder.folder) {
        const i = at(this.saved);
        if (i >= 0 && segs.length - 1 - i <= MAX_BACKLOG_SEGMENTS) { pick = segs[i]; this.replayUntil = this.saved.offset || 0; }
      }
    }
    try { this.reader = pick.jsonl ? new JsonlReader(pick.jsonl) : new GzReader(pick.gz); }
    catch (e) { if (e.code === 'ENOENT') return false; throw e; }  // compressed in between: look again
    this.stream.segmentEnded = false;
    this.cur = pick; this.offset = this.streamPos = 0; this.splitter.reset();
    this.lastDataAt = Date.now();
    return true;
  }

  _finish() {
    this.reader.close(); this.reader = null;
    this.finished = { session: this.cur.session, seg: this.cur.seg };
    this.cur = null; this.replayUntil = 0;
  }

  /** Read up to one step. True when there may be more right away. */
  async step() {
    this.pickFolder();
    if (!this.folder || (!this.reader && !this._open())) return false;
    const reader = this.reader;
    let n = 0;
    while (n < STEP_BYTES) {
      const chunk = await reader.read();
      if (!chunk) break;
      n += chunk.length;
      const base = this.streamPos - this.splitter.pending();
      this.splitter.push(chunk, (buf, s, e) => { this.offset = base + e + 1; this.stream.line(buf, s, e); });
      this.streamPos += chunk.length;
      this.offset = this.streamPos - this.splitter.pending();
    }
    if (n) { this.lastDataAt = Date.now(); this.bytes += n; return true; }
    if (reader.gz) {
      if (reader.error) { this.log(`gz ${this.cur.gz}: ${reader.error.message}`); this.stream.reconnect(); }
      this._finish();
      return true;
    }
    if (this.stream.segmentEnded) { this._finish(); return true; }
    // No end marker (the recorder was killed): go on once a newer segment exists and this one stays quiet.
    if (Date.now() - this.lastDataAt > QUIET_MS) {
      const segs = listSegments(this.folder.dir), i = segs.findIndex((s) => s.session === this.cur.session && s.seg === this.cur.seg);
      if ((i >= 0 && i < segs.length - 1) || (i < 0 && segs.length)) { this._finish(); return true; }
    }
    return false;
  }

  /** After a failed read the place in the file is unknown: start the segment list again. */
  fail() { this.close(); this.finished = null; this.saved = null; this.replayUntil = 0; this.stream.reconnect(); }

  progress() { return this.cur ? { folder: this.folder.folder, session: this.cur.session, seg: this.cur.seg, offset: Math.max(this.offset, this.replayUntil) } : null; }
  behind() { return this.reader ? this.reader.behind() : 0; }
  close() { if (this.reader) this.reader.close(); this.reader = null; this.cur = null; }
}
