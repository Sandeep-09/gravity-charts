// Presentation only: quote arrival and trade time are different facts. Receipt
// times use the browser's monotonic clock so cached snapshots cannot stay fresh.
import { isDhanSymbol, tzOffset } from '../util.js';
import { hhmm, isNseFutures, nseClose } from './nse-hours.js';

const STALE_MS = 15000;
const elapsed = (receivedAt, monoNow) => Number.isFinite(receivedAt) ? Math.max(0, monoNow - receivedAt) : Infinity;
const aged = (age, receiptAge) => Number.isFinite(age) && age >= 0 ? age + receiptAge : Infinity;
const seconds = ms => Math.round(ms / 1000) + 's';
const duration = ms => ms < 120000 ? seconds(ms) : ms < 3600000 ? Math.round(ms / 60000) + 'm' : Math.round(ms / 3600000) + 'h';
const state = (cls, text, detail) => ({ cls, text, detail });

function marketSession(provider, now, market, futures, cme) {
  if (provider === 'Dhan') {
    const local = new Date(now + 19800000), date = local.toISOString().slice(0, 10);
    const minute = local.getUTCHours() * 60 + local.getUTCMinutes(), day = local.getUTCDay();
    const current = market?.date === date;
    const holiday = current && market.holiday === true;
    // The server knows holidays and special hours for today; older servers send only the cash state.
    const today = current ? (futures && market.fo) || market : null, special = today?.kind === 'special';
    const openMinute = today?.openMinute ?? 555, closeMinute = today?.closeMinute ?? nseClose(date, futures);
    const scheduled = (special || day > 0 && day < 6) && minute >= openMinute && minute < closeMinute;
    const known = today?.closeMinute != null || futures;
    return { open: scheduled && !holiday && (known || !current || market.open !== false), holiday, date, minute, openMinute, closeMinute };
  }
  const local = new Date(now + tzOffset('America/New_York', now));
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes(), day = local.getUTCDay();
  const weekend = day === 6 || (day === 0 && minute < 1080) || (day === 5 && minute >= 1020);
  const holiday = cme?.holiday === true;
  return { open: !weekend && !(minute >= 1020 && minute < 1080) && !holiday, holiday, name: holiday ? cme.name : null, minute };
}

function sessionFor({ provider, status, statusReceivedAt, now, monoNow, futures = false, metals = false }) {
  const statusAge = elapsed(statusReceivedAt, monoNow);
  // Feed timestamps and the NSE market calendar come from the same server clock.
  const marketNow = provider === 'Dhan' && Number.isFinite(status?.serverTime) && Number.isFinite(statusAge)
    ? status.serverTime + statusAge : now;
  // An old status must not keep a CME holiday on screen after the market reopens.
  const cme = statusAge <= STALE_MS ? status?.cmeMarket?.[metals ? 'metals' : 'equity'] : null;
  return marketSession(provider, marketNow, status?.dhan?.market, futures, cme);
}

export function resolveFeedStatus({ provider = 'Dhan', transport, status, statusReceivedAt, instrument, watch, watchReceivedAt,
  lastTradeTs, futures, metals, depthExpected = instrument?.depthLevels > 5, now = Date.now(), monoNow = performance.now() }) {
  if (transport !== 'open') return state('off', transport === 'connecting' ? 'Connecting' : 'Reconnecting', 'The chart connection to the Gravity server is not open.');
  const session = sessionFor({ provider, status, statusReceivedAt, now, monoNow, futures, metals });
  if (!session.open) return state('off', session.holiday ? 'Market holiday' : 'Market closed', provider === 'Dhan' ? `NSE regular session is ${hhmm(session.openMinute)}–${hhmm(session.closeMinute)} IST.` : session.holiday ? `CME Globex is closed: ${session.name || 'holiday'}.` : 'CME Globex is closed for its daily maintenance or weekend break.');
  if (provider !== 'Dhan') {
    const tradeAge = Number.isFinite(lastTradeTs) ? Math.max(0, now - lastTradeTs) : null;
    if (tradeAge > STALE_MS) return state('stale', 'Stale ' + seconds(tradeAge), 'Last recorded CME trade ' + seconds(tradeAge) + ' ago.');
    return state('on', 'Live', 'Live CME data from the Rithmic MBO recorder.');
  }
  if (!status) return state('off', 'Checking feed', 'Waiting for the first server feed status.');
  const statusAge = elapsed(statusReceivedAt, monoNow);
  if (!Number.isFinite(statusAge)) return state('off', 'Checking feed', 'Waiting for a feed status with a known receipt time.');
  if (statusAge > STALE_MS) return state('stale', 'Feed status stale ' + seconds(statusAge), 'No fresh server status has reached this browser; cached socket state is not confirmation of a live feed.');
  if (status.dhan?.auth === 'expired') return state('off', 'Dhan token expired', 'Dhan authentication expired; live NSE data is paused.');
  const quote = status.dhan?.sockets?.find(s => s.kind === 'quote');
  if (!quote) return state('off', 'Checking feed', 'Waiting for the Dhan quote connection status.');
  if (quote.state !== 'open') return state('off', 'Dhan reconnecting', 'The Gravity server is reconnecting its Dhan quote socket.');
  const quoteAge = Math.min(aged(instrument?.lastQuoteAgeMs ?? instrument?.lastEventAgeMs, statusAge), aged(watch?.lastQuoteAgeMs, elapsed(watchReceivedAt, monoNow)));
  if (!Number.isFinite(quoteAge)) return state('off', 'Waiting for quote', 'No quote has been confirmed for this instrument; depth alone does not confirm quote freshness.');
  const serverNow = Number.isFinite(status.serverTime) ? status.serverTime + statusAge : now;
  const tradeAge = Number.isFinite(lastTradeTs) ? Math.max(0, serverNow - lastTradeTs) : null;
  const detail = `Latest quote ${seconds(quoteAge)} ago. Last trade ${tradeAge == null ? 'unavailable' : seconds(tradeAge) + ' ago'}; quote updates need not contain a new trade.`;
  if (quoteAge > STALE_MS) return state('stale', 'Quote stale ' + seconds(quoteAge), detail);
  if (depthExpected) {
    const depthAge = aged(instrument?.lastDepthAgeMs, statusAge);
    if (!Number.isFinite(depthAge)) return state('stale', 'Waiting for depth', detail + ' No fresh deep book is confirmed.');
    if (depthAge > STALE_MS) return state('stale', 'Depth stale', detail + ` Latest deep book ${seconds(depthAge)} ago.`);
  }
  if (tradeAge == null) return state('on', 'Quotes live · awaiting trades', detail + ' Quote freshness does not confirm chart-trade delivery.');
  if (tradeAge > STALE_MS) return state('on', 'Quotes live · trade ' + duration(tradeAge), detail + ' No recent trade has reached this chart; this can be quiet trading or interrupted delivery.');
  return state('on', 'Live', detail);
}

function chartArgs(ch, hub, { now = Date.now(), monoNow = performance.now() } = {}) {
  const root = ch?.s?.root, meta = ch?.sym?.meta;
  const symbols = hub.status?.symbols;
  const rows = Array.isArray(symbols) ? symbols : Object.values(symbols || {});
  const instrument = rows.find(s => s.symbol === meta?.symbol || s.root === root);
  return { provider: meta?.provider === 'Dhan' || isDhanSymbol(root) ? 'Dhan' : 'CME',
    transport: hub.feed?.state, status: hub.status, statusReceivedAt: hub.statusReceivedAt,
    instrument, watch: hub.watchlist?.get(root), watchReceivedAt: hub.watchReceivedAt?.get(root),
    futures: isNseFutures({ ...meta, root }), metals: root === 'GC' || root === 'MGC',
    depthExpected: root === 'NIFTY' || instrument?.depthLevels > 5,
    lastTradeTs: ch?.sym?.lastTs, now, monoNow };
}

export function chartFeedStatus(ch, hub, clocks) { return resolveFeedStatus(chartArgs(ch, hub, clocks)); }
export function chartMarketSession(ch, hub, clocks) { return sessionFor(chartArgs(ch, hub, clocks)); }

export function recordWatchReceipts(receipts, message, receivedAt) {
  if (message.full) receipts.clear();
  for (const id of message.removed || []) receipts.delete(id);
  for (const row of message.rows || []) receipts.set(row.id, receivedAt);
}

export function refreshChartFeedLegends(charts) {
  for (const chart of charts) chart.legend.updateThrottled();
}
