import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionView, requestErrorText, OFFLINE_RETRY_MS } from '../agent-connection.js';

// The panel imports the shared data hub, which opens its feed socket on load.
globalThis.location ??= { protocol: 'http:', host: 'localhost', search: '', hash: '' };
globalThis.WebSocket = class { addEventListener() {} send() {} close() {} };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
// Its background timers must not keep this test process alive.
const timers = { setInterval, setTimeout };
for (const name of Object.keys(timers)) globalThis[name] = (...args) => { const timer = timers[name](...args); timer.unref(); return timer; };
const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => [] });
const { Agents } = await import('../agents.js');
Object.assign(globalThis, timers, { fetch: realFetch });

const OFFLINE = 'The agent service is not responding. Your charts are still available.';
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
const service = path => reply(200, path.endsWith('providers') ? { providers: [{ id: 'codex', available: true }] } : path.endsWith('jobs') ? { jobs: [] } : { extensions: [] });

function setup(t, fetchImpl) {
  const saved = { fetch: globalThis.fetch, document: globalThis.document, localStorage: globalThis.localStorage };
  const state = new Map();
  globalThis.localStorage = { getItem: k => state.get(k) ?? null, setItem: (k, v) => state.set(k, String(v)), removeItem: k => state.delete(k) };
  globalThis.document = { hidden: false, querySelectorAll: () => [], addEventListener() {} };
  globalThis.fetch = fetchImpl;
  t.after(() => Object.assign(globalThis, saved));
  return new Agents({ charts: [], renderDrawbar() {} });
}

test('the strip says connecting, offline with retry, checking, then clears', () => {
  assert.deepEqual(connectionView({ offline: '', loaded: false }), { text: 'Connecting to the agent service…', retry: false, busy: true });
  assert.deepEqual(connectionView({ offline: OFFLINE, loaded: true }), { text: `${OFFLINE} Retrying automatically.`, retry: true, busy: false });
  assert.deepEqual(connectionView({ offline: OFFLINE, loaded: false, refreshing: true, manual: true }), { text: `${OFFLINE} Checking again…`, retry: true, busy: true });
  assert.deepEqual(connectionView({ offline: '', loaded: true, refreshing: true }), { text: '', retry: false, busy: false });
  assert.equal(connectionView({ offline: '', loaded: true, notes: 'Extension failed' }).text, 'Extension failed');
});
test('timeouts and network failures read as plain language', () => {
  const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  assert.equal(requestErrorText(timeout), OFFLINE);
  assert.match(requestErrorText(timeout, true), /did not confirm.*Build history/);
  assert.match(requestErrorText(new TypeError('Failed to fetch')), /Could not reach the chart server/);
});
test('a proxy offline reply ends the refresh and schedules a retry; a manual retry recovers', async t => {
  let up = false;
  const agents = setup(t, async path => up ? service(path) : reply(503, { error: OFFLINE, offline: true }));
  const before = Date.now();
  await agents.refresh();
  assert.equal(agents.offline, OFFLINE); assert.equal(agents.refreshing, false);
  assert.ok(agents.retryAt >= before + OFFLINE_RETRY_MS);
  up = true; await agents.refresh({ manual: true });
  assert.equal(agents.offline, ''); assert.equal(agents.loaded, true); assert.equal(agents.manual, false);
  assert.equal(agents.providers.length, 1);
});
test('a request that never answers is aborted and leaves the panel usable', async t => {
  const saved = AbortSignal.timeout; AbortSignal.timeout = () => saved.call(AbortSignal, 30);
  t.after(() => { AbortSignal.timeout = saved; });
  const agents = setup(t, (_path, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
  const keepAlive = setTimeout(() => {}, 2000); t.after(() => clearTimeout(keepAlive));
  await agents.refresh();
  assert.equal(agents.offline, OFFLINE); assert.equal(agents.refreshing, false);
});
