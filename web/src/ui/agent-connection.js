// Connection wording and timing for the Agents panel. Kept free of DOM access so it can be tested.
export const OFFLINE_RETRY_MS = 15000;
// Reads fail fast. A build request may legitimately outlast the proxy's 30 s limit by a little.
export const READ_TIMEOUT_MS = 8000;
export const WRITE_TIMEOUT_MS = 35000;

/** Plain-language text for a failed request, including browser network and timeout errors. */
export function requestErrorText(error, write = false) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return write
    ? 'The agent service did not confirm this request. Check Build history before you try again.'
    : 'The agent service is not responding. Your charts are still available.';
  if (error instanceof TypeError) return 'Could not reach the chart server. Check your connection.';
  return String(error?.message || error || 'The agent service is unavailable.');
}

/** What the panel's connection strip shows: `{ text, retry, busy }`. Empty text hides it. */
export function connectionView({ offline, loaded, refreshing, manual, notes = '' }) {
  if (offline) return { text: `${offline} ${manual && refreshing ? 'Checking again…' : 'Retrying automatically.'}`, retry: true, busy: !!(manual && refreshing) };
  if (!loaded) return { text: 'Connecting to the agent service…', retry: false, busy: true };
  return { text: notes, retry: false, busy: false };
}
