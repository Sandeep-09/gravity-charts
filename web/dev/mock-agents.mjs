// Offline handler for /api/agents/* matching web/src/ui/agents.js and
// web/src/ui/test/agent-connection.test.mjs.

export const AGENTS_OFFLINE_MESSAGE = 'The agent service is not responding. Your charts are still available.';

const GET_ROUTES = new Map([
  ['providers', { providers: [] }],
  ['jobs', { jobs: [] }],
  ['extensions', { extensions: [] }],
]);

const POST_PATTERNS = [
  /^jobs$/,
  /^jobs\/[^/]+\/(cancel|retry|activate)$/,
  /^extensions\/[^/]+\/rollback$/,
];

/**
 * Returns `{ status, body }` for a subpath after `/api/agents/`, using the
 * proxy's offline 503 contract for known routes.
 */
export function handleAgentsRequest(subpath, method = 'GET') {
  const m = String(method || 'GET').toUpperCase();
  const isGetRoute = GET_ROUTES.has(subpath);
  const isPostRoute = POST_PATTERNS.some(re => re.test(subpath));

  if (!isGetRoute && !isPostRoute) {
    return { status: 404, body: { error: 'not found' } };
  }
  if (isGetRoute && m === 'GET') {
    return { status: 503, body: { error: AGENTS_OFFLINE_MESSAGE, offline: true, ...GET_ROUTES.get(subpath) } };
  }
  if (isPostRoute && m === 'POST') {
    return { status: 503, body: { error: AGENTS_OFFLINE_MESSAGE, offline: true } };
  }
  return { status: 405, body: { error: 'method not allowed' } };
}
