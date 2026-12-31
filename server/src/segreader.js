// Readers for one segment: a growing .jsonl (held open by fd, so the compressor deleting it after
// gzip does not interrupt us) or a closed .jsonl.gz (streamed through gunzip).
import fs from 'node:fs';
import zlib from 'node:zlib';

export class JsonlReader {
  constructor(file, chunk = 4 << 20) {
    this.file = file;
    this.fd = fs.openSync(file, 'r');
    this.pos = 0;
    this.buf = Buffer.allocUnsafe(chunk);
    this.gz = false;
  }

  /** Next chunk (valid until the next call) or null at the current end of file. */
  async read() {
    const n = fs.readSync(this.fd, this.buf, 0, this.buf.length, this.pos);
    if (n <= 0) return null;
    this.pos += n;
    return this.buf.subarray(0, n);
  }

  /** Bytes in the file not read yet (the file may have been unlinked; fstat still works). */
  behind() {
    try { return Math.max(0, fs.fstatSync(this.fd).size - this.pos); } catch { return 0; }
  }

  close() {
    try { fs.closeSync(this.fd); } catch { /* closed */ }
  }
}

export class GzReader {
  constructor(file) {
    this.file = file;
    this.gz = true;
    this.ended = false;
    this.error = null;
    this.src = fs.createReadStream(file, { highWaterMark: 1 << 20 });
    this.z = zlib.createGunzip({ chunkSize: 1 << 20 });
    this.src.on('error', (e) => { this.error = e; this.z.destroy(e); });
    this.z.on('error', (e) => { this.error ??= e; }); // an error may arrive before the first read()
    this.it = this.src.pipe(this.z)[Symbol.asyncIterator]();
  }

  async read() {
    if (this.ended) return null;
    try {
      const r = await this.it.next();
      if (r.done) { this.ended = true; return null; }
      return r.value;
    } catch (e) {
      this.error = e;
      this.ended = true;
      return null;
    }
  }

  behind() { return 0; }

  close() {
    try { this.src.destroy(); this.z.destroy(); } catch { /* closed */ }
  }
}
