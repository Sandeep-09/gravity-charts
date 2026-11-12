// Agent work is isolated from the feed process. Only this same-origin proxy knows its token.
import http from 'node:http';

export function createAgentProxy({ port = Number(process.env.GC_AGENT_PORT || 8794), token = process.env.GC_AGENT_TOKEN, maxBody = 65536, allowedHosts = (process.env.GC_AGENT_ALLOWED_HOSTS || '').split(',').filter(Boolean) } = {}) {
  return async function proxyAgents(req, res, url) {
    const fail = (status, error) => { if (!res.headersSent && !res.destroyed) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ error })); } };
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
    const upstream = http.request({ host: '127.0.0.1', port, path: url.pathname + url.search, method: req.method,
      headers: { 'X-Gravity-Agent-Token': token, Accept: req.headers.accept || 'application/json', ...(body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {}) } }, remote => {
      const headers = { 'Content-Type': remote.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (headers['Content-Type'].startsWith('text/event-stream')) headers['X-Accel-Buffering'] = 'no';
      res.writeHead(remote.statusCode || 502, headers);
      remote.on('error', () => res.destroy()); remote.pipe(res);
    });
    upstream.setTimeout(url.pathname.endsWith('/events') ? 0 : 30000, () => upstream.destroy(new Error('timeout')));
    upstream.on('error', () => { if (res.headersSent) res.destroy(); else fail(503, 'The agent service is offline. Your charts are still available.'); });
    res.on('close', () => upstream.destroy());
    upstream.end(body);
  };
}
