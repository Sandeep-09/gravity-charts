// Browser-only bridge: forwards the shared hub's live order-book channels into the parity
// indicator cache. Loaded by indicators/index.js only when `window` exists, so Node tests and the
// pure library never touch the DOM or a WebSocket.
import { hub } from '../data/hub.js';
import { pushBook, pushHeat, clearLiveBooks } from './parity-live.js';

let started = false;

export function startLiveBridge() {
  if (started) return;
  started = true;
  // Feed frames carry the concrete contract (NQZ6); the chart passes the same id to compute().
  hub.feed.on('book', m => pushBook(m));
  hub.feed.on('heat', m => pushHeat(m));
  hub.feed.on('state', state => { if (state !== 'open') clearLiveBooks(); });
}

startLiveBridge();
