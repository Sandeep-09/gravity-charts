import { createPaperApi } from './paper/index.js';
import { createOptionsApi } from './options/index.js';
import { rootOf, isDhan } from './registry.js';
import { EventsFeed } from './feeds/events.js';
import { NewsFeed } from './feeds/news.js';

function json(res, status, body, head = false) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(head ? undefined : JSON.stringify(body));
}

// Dispatch exact paths before the main API's GET-only check. Paper handles its own lease and origin checks.
export function createPanelRoutes({ dataDir, dhanOptions, tickOf, log = () => {}, env = process.env,
  events = new EventsFeed(), news = new NewsFeed() }) {
  const paper = createPaperApi({ dataDir });
  const options = createOptionsApi({ dataDir, rootOf, tickOf, isDhan, log,
    dhanChain: root => dhanOptions.get(root), fetchEnabled: env.GC_OPT_FETCH === '1' });
  async function feeds(req, res, url) {
    if (!['GET', 'HEAD'].includes(req.method)) return json(res, 405, { error: 'method not allowed' });
    const feed = url.pathname === '/api/feeds/news' ? news : events;
    const { source, ...data } = await feed.get(); // keep configured URLs on the server
    json(res, 200, data, req.method === 'HEAD');
  }
  const routes = new Map([
    ['/api/paper', paper], ['/api/paper/agent/orders', paper],
    ['/api/opt/view', options], ['/api/opt/history', options], ['/api/opt/chain', options],
    ['/api/feeds/events', feeds], ['/api/feeds/news', feeds],
  ]);
  return (req, res, url) => {
    const route = routes.get(url.pathname);
    if (!route) return false;
    route(req, res, url).catch(() => json(res, 500, { error: 'Panel data unavailable' }));
    return true;
  };
}
