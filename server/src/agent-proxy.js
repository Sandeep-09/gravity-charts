// Agent work is isolated from the feed process. Only this same-origin proxy knows its token.
import http from 'node:http';

// Reads must answer quickly: a dead SSH tunnel still accepts connections but never replies.
const FIRST_BYTE_MS = 4000;
// Starting or activating a build may take longer, and giving up early would hide its outcome.
const WRITE_MS = 30000;

export function createAgentProxy({ port = Number(process.env.GC_AGENT_PORT || 8794), token = process.env.GC_AGENT_TOKEN, maxBody = 65536, allowedHosts = (process.env.GC_AGENT_ALLOWED_HOSTS || '').split(',').filter(Boolean), firstByteMs = FIRST_BYTE_MS, writeMs = WRITE_MS } = {}) {
  return async function proxyAgents(req, res, url) {
    const fail = (status, error, extra = {}) => { if (!res.headersSent && !res.destroyed) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ error, ...extra })); } };
    if (!token) return fail(503, 'The agent service is not configured. Your charts are still available.');
    if (!['GET', 'POST', 'HEAD'].includes(req.method)) return fail(405, 'Method not allowed');
    if (req.headers['sec-fetch-site'] === 'cross-site') return fail(403, 'Use the Agents panel on this chart.');
    const host = req.headers.host;
    if (!host) return fail(400, 'Missing host');
    let hostname;
    try { hostname = new URL('http://' + host).hostname; } catch { return fail(403, 'Invalid host'); }
    if (!['localhost', '127.0.0.1', '[::1]', ...allowedHosts].includes(hostname)) return fail(403, 'Host is not allowed');
    if (req.headers.origin) {
      let origin;
      try { origin = new URL(req.headers.origin); } catch { return fail(403, 'Invalid origin'); }
      if (!['http:', 'https:'].includes(origin.protocol) || origin.host !== host) return fail(403, 'Origin does not match the chart');
    }
    if (req.method === 'POST' && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return fail(415, 'Send application/json');
    let body;
    if (req.method === 'POST') {
      const chunks = []; let size = 0;
      try {
        for await (const chunk of req) {
          size += chunk.length;
          if (size > maxBody) { fail(413, 'Request is too large'); return; }
          chunks.push(chunk);
        }
      } catch { return fail(400, 'Incomplete request'); }
      body = Buffer.concat(chunks);
    }
    const write = req.method === 'POST';
    let timer, timedOut = false;
    const upstream = http.request({ host: '127.0.0.1', port, path: url.pathname + url.search, method: req.method,
      headers: { 'X-Gravity-Agent-Token': token, Accept: req.headers.accept || 'application/json', ...(body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {}) } }, remote => {
      clearTimeout(timer);
      if (!url.pathname.endsWith('/events')) upstream.setTimeout(30000, () => upstream.destroy(new Error('timeout')));
      const headers = { 'Content-Type': remote.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (headers['Content-Type'].startsWith('text/event-stream')) headers['X-Accel-Buffering'] = 'no';
      res.writeHead(remote.statusCode || 502, headers);
      remote.on('error', () => res.destroy()); remote.pipe(res);
    });
    // Covers connecting and waiting for the response headers. An open event stream may then idle.
    timer = setTimeout(() => { timedOut = true; upstream.destroy(new Error('timeout')); }, write ? writeMs : firstByteMs);
    upstream.on('error', () => {
      clearTimeout(timer);
      if (res.headersSent) res.destroy();
      else if (timedOut && write) fail(503, 'The agent service did not confirm this request. Check Build history before you try again.', { offline: true, reason: 'timeout' });
      else if (timedOut) fail(503, 'The agent service is not responding. Your charts are still available.', { offline: true, reason: 'timeout' });
      else fail(503, 'The agent service is offline. Your charts are still available.', { offline: true, reason: 'unreachable' });
    });
    res.on('close', () => { clearTimeout(timer); upstream.destroy(); });
    upstream.end(body);
  };
}
