import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import { JsonlReader, GzReader } from '../src/segreader.js';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-seg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function drain(rd) {
  let s = '';
  for (;;) { const c = await rd.read(); if (!c) return s; s += c.toString('utf8'); }
}

test('jsonl: reads in chunks, reports what is left, and picks up lines appended later', async (t) => {
  const file = path.join(tmp(t), 'a.jsonl');
  fs.writeFileSync(file, '{"n":1}\n{"n":2}\n');
  const rd = new JsonlReader(file, 5);
  t.after(() => rd.close());
  assert.equal(rd.behind(), 16);
  assert.equal((await rd.read()).toString(), '{"n":');
  assert.equal(rd.behind(), 11);
  assert.equal(await drain(rd), '1}\n{"n":2}\n');
  assert.equal(rd.behind(), 0);
  fs.appendFileSync(file, '{"n":3}\n');
  assert.equal(rd.behind(), 8);
  assert.equal(await drain(rd), '{"n":3}\n');
});

test('jsonl: the compressor deleting the file does not lose the unread tail', async (t) => {
  const file = path.join(tmp(t), 'a.jsonl');
  fs.writeFileSync(file, 'abcdef');
  const rd = new JsonlReader(file, 3);
  assert.equal((await rd.read()).toString(), 'abc');
  fs.unlinkSync(file);
  assert.equal(rd.behind(), 3);
  assert.equal(await drain(rd), 'def');
  rd.close(); rd.close(); // closing twice is harmless
  assert.equal(rd.behind(), 0);
});

test('jsonl: a missing file throws ENOENT so the caller can retry', () => {
  assert.throws(() => new JsonlReader('/nonexistent/x.jsonl'), { code: 'ENOENT' });
});

test('gz: streams the whole segment and then stays at the end', async (t) => {
  const file = path.join(tmp(t), 'a.jsonl.gz');
  const text = Array.from({ length: 60000 }, (_, i) => `{"seq":${i},"pad":"${'x'.repeat(30)}"}\n`).join('');
  fs.writeFileSync(file, zlib.gzipSync(text));
  const rd = new GzReader(file);
  t.after(() => rd.close());
  assert.equal(await drain(rd), text);
  assert.equal(rd.error, null);
  assert.equal(await rd.read(), null);
});

test('gz: a truncated segment ends with an error instead of looking complete', async (t) => {
  const file = path.join(tmp(t), 'a.jsonl.gz');
  const gz = zlib.gzipSync(Array.from({ length: 5000 }, (_, i) => `{"seq":${i * 7919 % 5000}}\n`).join(''));
  fs.writeFileSync(file, gz.subarray(0, gz.length >> 1));
  const rd = new GzReader(file);
  t.after(() => rd.close());
  await drain(rd);
  assert.ok(rd.error);
  assert.equal(await rd.read(), null);
});

test('gz: data that is not gzip and a missing file are reported through error', async (t) => {
  const file = path.join(tmp(t), 'bad.gz');
  fs.writeFileSync(file, 'not gzip at all');
  for (const f of [file, '/nonexistent/x.gz']) {
    const rd = new GzReader(f);
    assert.equal(await rd.read(), null);
    assert.ok(rd.error, f);
    rd.close();
  }
});

test('gz: an error before the first read does not crash the process', async () => {
  const rd = new GzReader('/nonexistent/x.gz');
  await sleep(50); // the stream fails before anyone iterates it
  assert.equal(await rd.read(), null);
  assert.equal(rd.error?.code, 'ENOENT');
  rd.close();
});

test('gz: closing half way through is clean', async (t) => {
  const file = path.join(tmp(t), 'a.gz');
  fs.writeFileSync(file, zlib.gzipSync(Buffer.alloc(8 << 20, 'line\n')));
  const rd = new GzReader(file);
  assert.ok((await rd.read()).length > 0);
  rd.close();
  await sleep(20);
  assert.equal(await rd.read(), null);
});
