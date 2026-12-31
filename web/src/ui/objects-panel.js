// Objects dock panel: unified searchable list of symbols, feeds with age,
// indicators/studies with status reasons, and drawings — with show/hide, lock, rename, and delete.
import { icon } from '../icons.js';
import {
  escapeHTML,
  fmtPriceComma,
  isDhanSymbol,
  store,
  tfLabel,
} from '../util.js';
import { STUDY, studyTitle } from '../chart/studies.js';
import { indicatorStatus } from '../chart/indicator-status.js';
import { resolveFeedStatus } from '../data/feed-status.js';
import { isNseFutures } from '../data/nse-hours.js';

export const OBJECT_SECTIONS = Object.freeze(['symbols', 'feeds', 'indicators', 'drawings']);

const SECTION_LABELS = Object.freeze({
  symbols: 'Symbols',
  feeds: 'Feeds',
  indicators: 'Indicators',
  drawings: 'Drawings',
});

const DEFAULT_PREFS = Object.freeze({ section: 'all', collapsed: {} });

function loadPrefs() {
  const raw = store.get('objects.prefs', DEFAULT_PREFS);
  if (!raw || typeof raw !== 'object') return { section: 'all', collapsed: {} };
  const section = raw.section === 'all' || OBJECT_SECTIONS.includes(raw.section) ? raw.section : 'all';
  const collapsed = raw.collapsed && typeof raw.collapsed === 'object' ? { ...raw.collapsed } : {};
  return { section, collapsed };
}

function savePrefs(prefs) {
  store.set('objects.prefs', { section: prefs.section, collapsed: prefs.collapsed });
}

function loadLockedMap() {
  const raw = store.get('objects.locked', {});
  return raw && typeof raw === 'object' ? { ...raw } : {};
}

function saveLockedMap(map) {
  store.set('objects.locked', map);
}

/** Format an elapsed age in milliseconds concisely and monotonically. */
export function formatAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) return sec ? `${totalMin}m ${sec}s` : `${totalMin}m`;
  const totalHr = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  if (totalHr < 24) return min ? `${totalHr}h ${min}m` : `${totalHr}h`;
  const days = Math.floor(totalHr / 24);
  const hr = totalHr % 24;
  return hr ? `${days}d ${hr}h` : `${days}d`;
}

function elapsed(receivedAt, monoNow) {
  return Number.isFinite(receivedAt) ? Math.max(0, monoNow - receivedAt) : Infinity;
}

function aged(ageMs, receiptAgeMs) {
  return Number.isFinite(ageMs) && ageMs >= 0 && Number.isFinite(receiptAgeMs) ? ageMs + receiptAgeMs : Infinity;
}

function symbolDisplayName(root, meta) {
  if (root === 'NIFTY_SPOT') return 'Nifty Index';
  if (meta?.kind === 'EQ') return meta.underlying || root.replace(/^EQ:/, '');
  return root;
}

function symbolDataTier(root, meta) {
  if (meta?.kind === 'INDEX' || meta?.volumeAvailable === false) return 'Index · price only';
  if (meta?.provider === 'Dhan' || isDhanSymbol(root)) return 'MBP · estimate';
  return 'MBO · exact';
}

function statusToneOf(status) {
  if (!status) return 'ok';
  if (status.kind === 'error') return 'danger';
  if (status.kind === 'needs-trades' || status.kind === 'needs-orders' || status.kind === 'needs-book' || status.kind === 'history' || status.kind === 'interval' || status.kind === 'unavailable') return 'warn';
  return 'muted';
}

function resolveIndicatorStatus(ch, ind) {
  if (typeof ch.inds?.status === 'function') return ch.inds.status(ind);
  if (ind.error) return { kind: 'error', text: 'Could not be calculated', detail: String(ind.error), blocking: true };
  if (ind.visible === false) return { kind: 'hidden', text: 'Hidden', detail: '', blocking: true };
  if (typeof ch.inds?.facts === 'function') return indicatorStatus(ind, ch.inds.facts());
  if (ind.result?.status) return { kind: 'note', text: String(ind.result.status), detail: '', blocking: false };
  return null;
}

function statusInstrumentList(hub) {
  const syms = hub?.status?.symbols;
  if (!syms) return [];
  return Array.isArray(syms) ? syms : Object.entries(syms).map(([k, v]) => ({ root: v.root || k, ...v }));
}

/**
 * Pure view-model builder for the unified Objects panel.
 * Collects symbols, feeds (with monotonic ages), indicators/studies (with status reasons), and drawings.
 */
export function buildObjectsModel({
  charts = [],
  activeChart = null,
  hub = null,
  lockedMap = {},
  now = Date.now(),
  monoNow = typeof performance !== 'undefined' ? performance.now() : 0,
} = {}) {
  const ch = activeChart || charts[0] || null;
  const openCharts = charts.length ? charts : (ch ? [ch] : []);

  // 1. Symbols
  const symbols = openCharts.map((c, idx) => {
    const root = c.s?.root || c.sym?.root || '—';
    const meta = hub?.meta?.(root) || c.sym?.meta || {};
    const symState = hub?.states?.get?.(root) || c.sym || null;
    const lastPrice = symState?.lastPrice ?? meta.lastPrice ?? null;
    const prevClose = meta.prevClose ?? null;
    const pctChange = lastPrice != null && prevClose ? ((lastPrice - prevClose) / prevClose) * 100 : null;
    const decimals = meta.decimals ?? c.decimals ?? 2;
    const tf = c.s?.tf;
    const contract = meta.symbol && meta.symbol !== root ? meta.symbol : '';
    const exchange = meta.exchange || (isDhanSymbol(root) ? 'NSE' : 'CME');
    const dataTier = symbolDataTier(root, meta);
    const label = symbolDisplayName(root, meta);
    const priceText = lastPrice != null && Number.isFinite(lastPrice) ? fmtPriceComma(lastPrice, decimals) : '—';
    const pctText = pctChange != null && Number.isFinite(pctChange)
      ? `${pctChange >= 0 ? '+' : ''}${pctChange.toFixed(2)}%`
      : '';
    return {
      kind: 'symbol',
      key: `sym:${idx}:${root}`,
      chartIndex: idx,
      chart: c,
      active: c === ch,
      root,
      label,
      contract,
      name: meta.name || label,
      exchange,
      tf,
      tfText: tf ? tfLabel(tf) : '',
      priceText,
      pctText,
      pctUp: pctChange != null ? pctChange >= 0 : null,
      dataTier,
      multiChart: openCharts.length > 1,
      searchText: `${root} ${label} ${contract} ${meta.name || ''} ${exchange} ${dataTier} ${tf ? tfLabel(tf) : ''}`.toLowerCase(),
    };
  });

  // 2. Feeds with age
  const feeds = [];
  if (hub) {
    const transport = hub.feed?.state || 'down';
    const msgAgeMs = hub.feed?.lastMsgAt > 0 ? Math.max(0, monoNow - hub.feed.lastMsgAt) : Infinity;
    const statusAgeMs = elapsed(hub.statusReceivedAt, monoNow);
    const bestTransportAge = Number.isFinite(msgAgeMs) ? msgAgeMs : statusAgeMs;
    const latency = hub.latency;
    const tTone = transport === 'open'
      ? (Number.isFinite(bestTransportAge) && bestTransportAge > 15000 ? 'warn' : 'on')
      : transport === 'connecting' ? 'warn' : 'bad';
    const tStatus = transport === 'open' ? 'Connected' : transport === 'connecting' ? 'Connecting' : 'Reconnecting';
    const tDetail = [
      `WebSocket ${tStatus.toLowerCase()}`,
      Number.isFinite(latency) ? `RTT ${latency}ms` : 'RTT —',
      Number.isFinite(bestTransportAge) ? `last frame ${formatAge(bestTransportAge)} ago` : 'no frames yet',
    ].join(' · ');

    feeds.push({
      kind: 'feed',
      key: 'feed:transport',
      id: 'transport',
      title: 'Gravity feed',
      subtitle: Number.isFinite(latency) ? `WS · ${latency}ms RTT` : 'WS transport',
      statusText: tStatus,
      tone: tTone,
      ageMs: Number.isFinite(bestTransportAge) ? bestTransportAge : null,
      ageText: formatAge(bestTransportAge),
      detail: tDetail,
      searchText: `gravity feed ws transport ${tStatus} ${tDetail}`.toLowerCase(),
    });

    const instruments = statusInstrumentList(hub);
    const seenRoots = new Set();
    const feedSubjects = [];

    for (const c of openCharts) {
      const root = c.s?.root;
      if (!root || seenRoots.has(root)) continue;
      seenRoots.add(root);
      const meta = hub.meta?.(root) || c.sym?.meta || {};
      const inst = instruments.find(s => s.symbol === meta.symbol || s.root === root) || null;
      feedSubjects.push({ root, meta, symState: c.sym || hub.states?.get?.(root) || null, inst });
    }
    for (const inst of instruments) {
      const root = inst.root || inst.symbol;
      if (!root || seenRoots.has(root)) continue;
      seenRoots.add(root);
      const meta = hub.meta?.(root) || { root, symbol: inst.symbol || root };
      feedSubjects.push({ root, meta, symState: hub.states?.get?.(root) || null, inst });
    }

    for (const { root, meta, symState, inst } of feedSubjects) {
      const provider = meta.provider === 'Dhan' || isDhanSymbol(root) ? 'Dhan' : 'CME';
      const watch = hub.watchlist?.get?.(root) || null;
      const watchReceivedAt = hub.watchReceivedAt?.get?.(root);
      const lastTradeTs = symState?.lastTs ?? meta.lastTs ?? null;
      const depthExpected = root === 'NIFTY' || (inst?.depthLevels ?? meta.depthLevels ?? 0) > 5;
      const resolved = resolveFeedStatus({
        provider,
        transport,
        status: hub.status,
        statusReceivedAt: hub.statusReceivedAt,
        instrument: inst,
        watch,
        watchReceivedAt,
        lastTradeTs,
        futures: isNseFutures({ ...meta, root }),
        metals: root === 'GC' || root === 'MGC',
        depthExpected,
        now,
        monoNow,
      });

      const quoteAgeMs = Math.min(
        aged(inst?.lastQuoteAgeMs ?? inst?.lastEventAgeMs, statusAgeMs),
        aged(watch?.lastQuoteAgeMs, elapsed(watchReceivedAt, monoNow)),
      );
      const serverNow = provider === 'Dhan' && Number.isFinite(hub.status?.serverTime) && Number.isFinite(statusAgeMs)
        ? hub.status.serverTime + statusAgeMs : now;
      const tradeAgeMs = Number.isFinite(lastTradeTs) ? Math.max(0, serverNow - lastTradeTs) : Infinity;
      const depthAgeMs = depthExpected ? aged(inst?.lastDepthAgeMs, statusAgeMs) : Infinity;
      const primaryAgeMs = provider === 'Dhan'
        ? (Number.isFinite(quoteAgeMs) ? quoteAgeMs : tradeAgeMs)
        : (Number.isFinite(quoteAgeMs) && Number.isFinite(tradeAgeMs) ? Math.min(quoteAgeMs, tradeAgeMs) : Number.isFinite(tradeAgeMs) ? tradeAgeMs : quoteAgeMs);

      const tone = resolved.cls === 'on'
        ? 'on'
        : resolved.cls === 'stale'
          ? 'warn'
          : /^Market /.test(resolved.text) ? 'idle' : 'bad';

      const ageParts = [];
      if (Number.isFinite(quoteAgeMs)) ageParts.push(`${provider === 'Dhan' ? 'Quote' : 'Event'} ${formatAge(quoteAgeMs)}`);
      if (Number.isFinite(tradeAgeMs)) ageParts.push(`Trade ${formatAge(tradeAgeMs)}`);
      if (Number.isFinite(depthAgeMs)) ageParts.push(`Depth ${formatAge(depthAgeMs)}`);
      if (inst?.bookLevels != null) ageParts.push(`${inst.bookLevels} levels`);
      if (inst?.probeDroppedCallbacks > 0) ageParts.push(`${inst.probeDroppedCallbacks} dropped`);
      if (Array.isArray(inst?.errors) && inst.errors.length) ageParts.push(`${inst.errors.length} err`);

      const title = symbolDisplayName(root, meta);
      const providerLabel = provider === 'Dhan' ? 'Dhan · NSE' : 'Rithmic · CME';
      const detail = [resolved.detail, ...ageParts].filter(Boolean).join(' · ');

      feeds.push({
        kind: 'feed',
        key: `feed:${root}`,
        id: root,
        root,
        title,
        subtitle: providerLabel,
        statusText: resolved.text,
        tone,
        ageMs: Number.isFinite(primaryAgeMs) ? primaryAgeMs : null,
        ageText: formatAge(primaryAgeMs),
        detail,
        searchText: `${root} ${meta.symbol || ''} ${title} ${providerLabel} ${resolved.text} ${detail}`.toLowerCase(),
      });
    }
  }

  // 3. Indicators (built-in studies + library indicators) with their status reason
  const indicators = [];
  const rootKey = ch?.s?.root || 'default';
  if (ch) {
    const studyIds = typeof ch.activeStudies === 'function' ? ch.activeStudies() : [];
    for (const sid of studyIds) {
      const st = STUDY[sid];
      if (!st) continue;
      const title = studyTitle(st, rootKey);
      const visible = !(ch.s?.studyHidden && ch.s.studyHidden[sid]);
      const status = typeof ch.studyStatus === 'function' ? ch.studyStatus(sid) : (!visible ? { kind: 'hidden', text: 'Hidden', detail: '', blocking: true } : null);
      const lockKey = `${rootKey}|study:${sid}`;
      const locked = !!lockedMap[lockKey];
      indicators.push({
        kind: 'study',
        key: `study:${sid}`,
        id: sid,
        lockKey,
        title,
        group: 'Order Flow',
        position: st.position || 'overlay',
        visible,
        locked,
        status,
        statusKind: status?.kind || 'ok',
        statusText: status?.text || '',
        statusDetail: status?.detail || '',
        blocking: !!status?.blocking,
        statusTone: statusToneOf(status),
        searchText: `${sid} ${title} order flow built-in ${st.position} ${status?.text || ''} ${status?.detail || ''} ${locked ? 'locked' : ''} ${!visible ? 'hidden' : ''}`.toLowerCase(),
      });
    }

    const countsById = new Map();
    for (const ind of ch.inds?.list || []) {
      const ord = countsById.get(ind.id) || 0;
      countsById.set(ind.id, ord + 1);
      const lockKey = `${rootKey}|ind:${ind.id}:${ord}`;
      const status = resolveIndicatorStatus(ch, ind);
      const title = ind.def?.title || ind.id;
      const group = ind.def?.group || '';
      const position = ind.def?.position || 'overlay';
      const locked = !!lockedMap[lockKey] || !!ind.locked;
      indicators.push({
        kind: 'ind',
        key: `ind:${ind.uid}`,
        uid: String(ind.uid),
        id: ind.id,
        lockKey,
        title,
        group,
        position,
        visible: ind.visible !== false,
        locked,
        status,
        statusKind: status?.kind || 'ok',
        statusText: status?.text || '',
        statusDetail: status?.detail || '',
        blocking: !!status?.blocking,
        statusTone: statusToneOf(status),
        searchText: `${ind.id} ${title} ${group} ${position} ${status?.text || ''} ${status?.detail || ''} ${locked ? 'locked' : ''} ${ind.visible === false ? 'hidden' : ''}`.toLowerCase(),
      });
    }
  }

  // 4. Drawings
  const drawings = [];
  if (ch?.drawings) {
    const d = ch.drawings;
    const tf = ch.s?.tf;
    for (const item of d.items || []) {
      const tfHidden = !!(item.tfs && item.tfs.length && tf != null && !item.tfs.includes(tf));
      const hidden = !!item.hidden;
      const effectiveHidden = hidden || tfHidden;
      const name = typeof d.label === 'function' ? d.label(item) : (item.name || item.type || 'Drawing');
      const ic = typeof d.iconForType === 'function' ? d.iconForType(item) : 'square';
      const reason = hidden ? 'Hidden' : tfHidden ? `Hidden on ${tfLabel(tf)}` : item.locked ? 'Locked' : '';
      drawings.push({
        kind: 'draw',
        key: `draw:${item.id}`,
        id: String(item.id),
        item,
        name,
        type: item.type || '',
        icon: ic,
        selected: item === d.sel,
        hidden,
        tfHidden,
        effectiveHidden,
        locked: !!item.locked,
        readonly: !!item.readonly,
        reason,
        searchText: `${name} ${item.type || ''} ${item.text || ''} ${reason} ${item.locked ? 'locked' : ''} ${effectiveHidden ? 'hidden' : ''}`.toLowerCase(),
      });
    }
  }

  return { symbols, feeds, indicators, drawings };
}

/**
 * Filter the unified Objects model by search query and active section filter.
 */
export function filterObjectsModel(model, { query = '', section = 'all' } = {}) {
  const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = row => !tokens.length || tokens.every(tok => row.searchText.includes(tok));

  const counts = {
    symbols: model.symbols.length,
    feeds: model.feeds.length,
    indicators: model.indicators.length,
    drawings: model.drawings.length,
  };
  const totalCount = counts.symbols + counts.feeds + counts.indicators + counts.drawings;

  const sections = {};
  let matchCount = 0;
  for (const sec of OBJECT_SECTIONS) {
    const list = (section === 'all' || section === sec) ? model[sec].filter(matches) : [];
    sections[sec] = list;
    matchCount += list.length;
  }

  return { sections, counts, totalCount, matchCount };
}

function renderSymbolRow(row) {
  const meta = [row.contract, row.exchange, row.tfText, row.dataTier].filter(Boolean).join(' · ');
  const pct = row.pctText
    ? `<span class="obj-pct ${row.pctUp ? 'up' : 'down'}">${escapeHTML(row.pctText)}</span>`
    : '';
  return `<div class="obj-row obj-row-sym${row.active ? ' sel' : ''}" data-kind="symbol" data-key="${escapeHTML(row.key)}" data-idx="${row.chartIndex}" role="button" tabindex="0" aria-label="Symbol ${escapeHTML(row.label)}, ${escapeHTML(meta)}">
    <span class="obj-ic">${icon('chart-candlestick', 14, 1.7)}</span>
    <span class="obj-main">
      <span class="obj-line">
        <span class="obj-name">${escapeHTML(row.label)}${row.multiChart ? ` <span class="obj-pane-idx">#${row.chartIndex + 1}</span>` : ''}</span>
        <span class="obj-price tabnum">${escapeHTML(row.priceText)}${pct}</span>
      </span>
      <span class="obj-sub">${escapeHTML(meta)}</span>
    </span>
    <button type="button" class="obj-btn" data-a="switch" data-tip="Change symbol" aria-label="Change symbol for ${escapeHTML(row.label)}">${icon('search', 13, 1.8)}</button>
  </div>`;
}

function renderFeedRow(row) {
  const tip = row.detail || `${row.title} · ${row.statusText}`;
  return `<div class="obj-row obj-row-feed" data-kind="feed" data-key="${escapeHTML(row.key)}" data-id="${escapeHTML(row.id)}" role="button" tabindex="0" data-tip="${escapeHTML(tip)}" aria-label="${escapeHTML(`${row.title} feed: ${row.statusText}, age ${row.ageText}`)}">
    <span class="obj-ic"><i class="obj-dot ${row.tone}" aria-hidden="true"></i></span>
    <span class="obj-main">
      <span class="obj-line">
        <span class="obj-name">${escapeHTML(row.title)}</span>
        <span class="obj-age tabnum" title="Data age">${escapeHTML(row.ageText)}</span>
      </span>
      <span class="obj-sub"><span class="obj-feed-st ${row.tone}">${escapeHTML(row.statusText)}</span> · ${escapeHTML(row.subtitle)}</span>
    </span>
  </div>`;
}

function renderIndicatorRow(row) {
  const isOff = !row.visible || row.blocking;
  const eyeLabel = `${row.visible ? 'Hide' : 'Show'} ${row.title}`;
  const lockLabel = `${row.locked ? 'Unlock' : 'Lock'} ${row.title}`;
  const delTip = row.locked ? 'Unlock to remove' : `Remove ${row.title}`;
  const reasonBadge = row.statusText
    ? `<span class="obj-reason ${row.statusTone}" title="${escapeHTML(row.statusDetail || row.statusText)}">${escapeHTML(row.statusText)}</span>`
    : `<span class="obj-sub-tag">${row.position === 'pane' ? 'Pane' : 'Overlay'}</span>`;
  const dataAttr = row.kind === 'study'
    ? `data-kind="study" data-sid="${escapeHTML(row.id)}"`
    : `data-kind="ind" data-uid="${escapeHTML(row.uid)}"`;
  return `<div class="obj-row obj-row-ind${isOff ? ' off' : ''}" ${dataAttr} data-key="${escapeHTML(row.key)}" data-lock-key="${escapeHTML(row.lockKey)}" role="button" tabindex="0" aria-label="${escapeHTML(`${row.title}${row.statusText ? `, ${row.statusText}` : ''}${row.locked ? ', locked' : ''}`)}">
    <button type="button" class="obj-btn${!row.visible ? ' on' : ''}" data-a="eye" data-tip="${escapeHTML(row.visible ? 'Hide' : 'Show')}" aria-label="${escapeHTML(eyeLabel)}" aria-pressed="${!row.visible}">${icon(row.visible ? 'eye' : 'eye-off', 13, 1.8)}</button>
    <button type="button" class="obj-btn${row.locked ? ' on' : ''}" data-a="lock" data-tip="${escapeHTML(row.locked ? 'Unlock' : 'Lock')}" aria-label="${escapeHTML(lockLabel)}" aria-pressed="${row.locked}">${icon(row.locked ? 'lock' : 'lock-open', 13, 1.8)}</button>
    <span class="obj-ic">${icon(row.position === 'pane' ? 'activity' : 'chart-line', 14, 1.7)}</span>
    <span class="obj-main">
      <span class="obj-line">
        <span class="obj-name" title="${escapeHTML(row.title)}">${escapeHTML(row.title)}</span>
      </span>
      <span class="obj-sub">${reasonBadge}${row.statusDetail ? `<span class="obj-detail" title="${escapeHTML(row.statusDetail)}">${escapeHTML(row.statusDetail)}</span>` : ''}</span>
    </span>
    <button type="button" class="obj-btn del" data-a="del" data-tip="${escapeHTML(delTip)}" aria-label="${escapeHTML(delTip)}"${row.locked ? ' disabled aria-disabled="true"' : ''}>${icon('x', 13, 2)}</button>
  </div>`;
}

function renderDrawingRow(row) {
  const eyeLabel = `${row.effectiveHidden ? 'Show' : 'Hide'} ${row.name}`;
  const lockLabel = `${row.locked ? 'Unlock' : 'Lock'} ${row.name}`;
  const delTip = row.locked ? 'Unlock to delete' : `Delete ${row.name}`;
  return `<div class="obj-row obj-row-draw${row.selected ? ' sel' : ''}${row.effectiveHidden ? ' off' : ''}" data-kind="draw" data-key="${escapeHTML(row.key)}" data-id="${escapeHTML(row.id)}" role="button" tabindex="0" aria-label="${escapeHTML(`${row.name}${row.reason ? `, ${row.reason}` : ''}`)}">
    <button type="button" class="obj-btn${row.effectiveHidden ? ' on' : ''}" data-a="eye" data-tip="${escapeHTML(row.effectiveHidden ? 'Show' : 'Hide')}" aria-label="${escapeHTML(eyeLabel)}" aria-pressed="${row.effectiveHidden}">${icon(row.effectiveHidden ? 'eye-off' : 'eye', 13, 1.8)}</button>
    <button type="button" class="obj-btn${row.locked ? ' on' : ''}" data-a="lock" data-tip="${escapeHTML(row.locked ? 'Unlock' : 'Lock')}" aria-label="${escapeHTML(lockLabel)}" aria-pressed="${row.locked}">${icon(row.locked ? 'lock' : 'lock-open', 13, 1.8)}</button>
    <span class="obj-ic">${icon(row.icon, 14, 1.7)}</span>
    <span class="obj-main">
      <span class="obj-line">
        <span class="obj-name" title="Double-click to rename">${escapeHTML(row.name)}</span>
        ${row.reason ? `<span class="obj-reason muted">${escapeHTML(row.reason)}</span>` : ''}
      </span>
    </span>
    <button type="button" class="obj-btn del" data-a="del" data-tip="${escapeHTML(delTip)}" aria-label="${escapeHTML(delTip)}"${row.locked ? ' disabled aria-disabled="true"' : ''}>${icon('x', 13, 2)}</button>
  </div>`;
}

export function renderObjectsBodyHTML(filtered, { query = '', collapsed = {}, section = 'all' } = {}) {
  const { sections, totalCount, matchCount } = filtered;
  if (!totalCount) {
    return `<div class="obj-empty"><span class="obj-empty-ic">${icon('layers', 30, 1.4)}</span><span>Nothing on this chart yet</span></div>`;
  }
  if (!matchCount) {
    const q = String(query || '').trim();
    return `<div class="obj-empty"><span class="obj-empty-ic">${icon('search', 26, 1.5)}</span><span>${q ? `No objects match “${escapeHTML(q)}”` : 'Nothing in this category'}</span>${q || section !== 'all' ? '<button type="button" class="obj-clear-btn" data-act="clear-filter">Show all objects</button>' : ''}</div>`;
  }

  const renderers = {
    symbols: renderSymbolRow,
    feeds: renderFeedRow,
    indicators: renderIndicatorRow,
    drawings: renderDrawingRow,
  };

  let out = '';
  for (const sec of OBJECT_SECTIONS) {
    const list = sections[sec];
    if (!list.length) continue;
    const isCollapsed = !!collapsed[sec] && !String(query || '').trim();
    out += `<div class="obj-sec">
      <button type="button" class="obj-sec-btn" data-sec-toggle="${sec}" aria-expanded="${!isCollapsed}">
        ${icon(isCollapsed ? 'chevron-right' : 'chevron-down', 12, 2)}
        <span>${SECTION_LABELS[sec]}</span>
      </button>
      <span class="obj-sec-cnt">${list.length}</span>
    </div>`;
    if (!isCollapsed) {
      out += `<div class="obj-list" role="group" aria-label="${SECTION_LABELS[sec]}">${list.map(renderers[sec]).join('')}</div>`;
    }
  }
  return out;
}

export class ObjectsPanel {
  constructor(dock, opts = {}) {
    this.dock = dock;
    this.app = dock.app;
    this.opts = opts;
    this.id = 'objects';
    this.root = null;
    this.query = '';
    this.prefs = loadPrefs();
    this.lockedMap = loadLockedMap();
    this._bodyHtml = '';
    this._filtersHtml = '';
    this._renaming = false;

    this.el = document.createElement('section');
    this.el.className = 'panel panel-objects';
    this.el.setAttribute('aria-label', 'Objects');
    this.el.innerHTML = `<div class="panel-head"><span class="panel-title">Objects</span><span class="obj-count"></span><span class="sp"></span>
      <button type="button" data-act="split" data-tip="Add a panel below" aria-label="Add a panel below">${icon('rows-3', 14, 1.6)}</button>
      <button type="button" data-act="close" data-tip="Close panel" aria-label="Close panel">${icon('x', 14, 1.8)}</button></div>
      <div class="obj-controls">
        <label class="obj-searchbar">
          ${icon('search', 13, 1.8)}
          <input type="search" class="obj-search" placeholder="Search symbols, feeds, indicators, drawings" aria-label="Search objects">
          <button type="button" class="obj-search-clear hidden" data-act="clear-search" aria-label="Clear search">${icon('x', 12, 2)}</button>
        </label>
        <div class="obj-filters" role="tablist" aria-label="Filter objects"></div>
      </div>
      <div class="obj-body" role="region" aria-label="Object list"></div>`;

    this.el.querySelector('[data-act=close]').onclick = () => this.app.togglePanel?.('objects', false);
    this.el.querySelector('[data-act=split]').onclick = e => this.app.openPanelsMenu?.(e.currentTarget);

    this.searchEl = this.el.querySelector('.obj-search');
    this.clearSearchBtn = this.el.querySelector('[data-act=clear-search]');
    this.filtersEl = this.el.querySelector('.obj-filters');
    this.body = this.el.querySelector('.obj-body');

    this.searchEl.addEventListener('input', () => {
      this.query = this.searchEl.value;
      this.clearSearchBtn.classList.toggle('hidden', !this.query);
      this.render();
    });
    this.searchEl.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.query) {
        e.stopPropagation();
        this.clearSearch();
      } else if (e.key === 'ArrowDown') {
        const first = this.body.querySelector('.obj-row');
        if (first) { e.preventDefault(); first.focus(); }
      }
    });
    this.clearSearchBtn.onclick = () => { this.clearSearch(); this.searchEl.focus(); };
    this.filtersEl.addEventListener('click', e => {
      const btn = e.target.closest('button[data-filter]');
      if (!btn) return;
      this.prefs.section = btn.dataset.filter;
      savePrefs(this.prefs);
      this.render();
    });

    this.body.addEventListener('click', e => this.onClick(e));
    this.body.addEventListener('dblclick', e => this.onDblClick(e));
    this.body.addEventListener('keydown', e => this.onKeyDown(e));

    this.offs = [];
    this.raf = 0;
    this.bind();
    this.schedule();
    if (opts.autoTick !== false) {
      this.timer = setInterval(() => this.schedule(), opts.intervalMs || 800);
    }
  }

  get chart() { return this.app.active; }

  getHub() {
    if (this.opts.hub) return this.opts.hub;
    if (this.app.hub) return this.app.hub;
    if (this.chart?.sym?.hub) return this.chart.sym.hub;
    if (this.chart?.series?.hub) return this.chart.series.hub;
    for (const c of this.app.charts || []) {
      if (c?.sym?.hub) return c.sym.hub;
    }
    return null;
  }

  clearSearch() {
    this.query = '';
    if (this.searchEl) this.searchEl.value = '';
    this.clearSearchBtn?.classList.add('hidden');
    this.render();
  }

  setRoot(root) {
    this.root = root;
    this.bind();
    this.schedule();
  }

  bind() {
    for (const f of this.offs) f();
    this.offs = [];
    if (this.app.on) {
      this.offs.push(this.app.on('drawings', ch => { if (!ch || ch === this.chart) this.schedule(); }));
      this.offs.push(this.app.on('active', () => this.schedule()));
    }
    const h = this.getHub();
    if (h?.on) {
      this.offs.push(h.on('status', () => this.schedule()));
      this.offs.push(h.on('symbols', () => this.schedule()));
    }
  }

  schedule() {
    if (this.raf) return;
    if (typeof requestAnimationFrame === 'function') {
      this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); });
    } else {
      this.render();
    }
  }

  destroy() {
    clearInterval(this.timer);
    for (const f of this.offs) f();
    if (this.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.raf);
    this.el.remove();
  }

  renderFilters(counts, totalCount) {
    const chips = [
      ['all', 'All', totalCount],
      ['symbols', 'Symbols', counts.symbols],
      ['feeds', 'Feeds', counts.feeds],
      ['indicators', 'Indicators', counts.indicators],
      ['drawings', 'Drawings', counts.drawings],
    ];
    const html = chips.map(([id, label, count]) => {
      const on = this.prefs.section === id;
      return `<button type="button" class="obj-fbtn${on ? ' active' : ''}" role="tab" aria-selected="${on}" data-filter="${id}">${label}${count ? ` <span>${count}</span>` : ''}</button>`;
    }).join('');
    if (html === this._filtersHtml) return;
    const activeFilter = document.activeElement && this.filtersEl.contains(document.activeElement)
      ? document.activeElement.dataset.filter : null;
    this._filtersHtml = html;
    this.filtersEl.innerHTML = html;
    if (activeFilter) this.filtersEl.querySelector(`[data-filter="${activeFilter}"]`)?.focus();
  }

  render() {
    if (this._renaming) return;
    const ch = this.chart;
    if (!ch && !(this.app.charts && this.app.charts.length)) {
      const empty = '<div class="obj-empty">No chart</div>';
      if (this._bodyHtml !== empty) {
        this._bodyHtml = empty;
        this.body.innerHTML = empty;
      }
      this.el.querySelector('.obj-count').textContent = '';
      return;
    }

    const now = typeof this.opts.now === 'function' ? this.opts.now() : Date.now();
    const monoNow = typeof this.opts.monoNow === 'function'
      ? this.opts.monoNow()
      : (typeof performance !== 'undefined' ? performance.now() : 0);

    const model = buildObjectsModel({
      charts: this.app.charts || (ch ? [ch] : []),
      activeChart: ch,
      hub: this.getHub(),
      lockedMap: this.lockedMap,
      now,
      monoNow,
    });
    const filtered = filterObjectsModel(model, { query: this.query, section: this.prefs.section });

    const countEl = this.el.querySelector('.obj-count');
    const countText = filtered.totalCount
      ? (this.query.trim() || this.prefs.section !== 'all' ? `${filtered.matchCount}/${filtered.totalCount}` : String(filtered.totalCount))
      : '';
    if (countEl.textContent !== countText) countEl.textContent = countText;

    this.renderFilters(filtered.counts, filtered.totalCount);

    const bodyHtml = renderObjectsBodyHTML(filtered, {
      query: this.query,
      collapsed: this.prefs.collapsed,
      section: this.prefs.section,
    });
    if (bodyHtml === this._bodyHtml) return;

    // Preserve keyboard focus across live age/status updates
    const active = document.activeElement;
    let focusRestore = null;
    if (active && this.body.contains(active)) {
      const row = active.closest('.obj-row');
      if (row) focusRestore = { key: row.dataset.key, act: active.dataset.a || null };
      else if (active.dataset.secToggle) focusRestore = { sec: active.dataset.secToggle };
    }

    this._bodyHtml = bodyHtml;
    this.body.innerHTML = bodyHtml;

    if (focusRestore) {
      if (focusRestore.sec) {
        this.body.querySelector(`[data-sec-toggle="${focusRestore.sec}"]`)?.focus();
      } else if (focusRestore.key) {
        const targetRow = [...this.body.querySelectorAll('.obj-row')].find(r => r.dataset.key === focusRestore.key);
        const targetEl = focusRestore.act ? targetRow?.querySelector(`[data-a="${focusRestore.act}"]`) : targetRow;
        targetEl?.focus?.();
      }
    }
  }

  toggleLockKey(lockKey, ind = null) {
    if (!lockKey) return;
    const next = !this.lockedMap[lockKey];
    if (next) this.lockedMap[lockKey] = true;
    else delete this.lockedMap[lockKey];
    if (ind) ind.locked = next;
    saveLockedMap(this.lockedMap);
    this.render();
  }

  onKeyDown(e) {
    if (e.target.closest('input')) return;
    const row = e.target.closest('.obj-row');
    if (!row) return;
    const rows = [...this.body.querySelectorAll('.obj-row')];
    const idx = rows.indexOf(row);

    if (e.key === 'ArrowDown' && idx >= 0) {
      e.preventDefault();
      rows[Math.min(rows.length - 1, idx + 1)]?.focus();
      return;
    }
    if (e.key === 'ArrowUp' && idx >= 0) {
      e.preventDefault();
      if (idx === 0) this.searchEl?.focus();
      else rows[idx - 1]?.focus();
      return;
    }
    if (e.target === row && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      row.click();
      return;
    }
    if (e.target === row && (e.key === 'h' || e.key === 'H')) {
      const btn = row.querySelector('[data-a=eye]');
      if (btn) { e.preventDefault(); btn.click(); }
      return;
    }
    if (e.target === row && (e.key === 'l' || e.key === 'L')) {
      const btn = row.querySelector('[data-a=lock]');
      if (btn) { e.preventDefault(); btn.click(); }
      return;
    }
    if (e.target === row && (e.key === 'Delete' || e.key === 'Backspace')) {
      const btn = row.querySelector('[data-a=del]');
      if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
    }
  }

  onClick(e) {
    const clearBtn = e.target.closest('[data-act="clear-filter"]');
    if (clearBtn) {
      this.prefs.section = 'all';
      savePrefs(this.prefs);
      this.clearSearch();
      return;
    }
    const secBtn = e.target.closest('[data-sec-toggle]');
    if (secBtn) {
      const sec = secBtn.dataset.secToggle;
      this.prefs.collapsed[sec] = !this.prefs.collapsed[sec];
      savePrefs(this.prefs);
      this.render();
      return;
    }

    const ch = this.chart;
    const row = e.target.closest('.obj-row');
    if (!row) return;
    const act = e.target.closest('[data-a]')?.dataset.a;
    const kind = row.dataset.kind;

    if (kind === 'symbol') {
      const charts = this.app.charts || (ch ? [ch] : []);
      const target = charts[+row.dataset.idx];
      if (target && target !== this.app.active) this.app.setActive?.(target);
      if (act === 'switch') this.app.openSymbolDialog?.();
      this.schedule();
      return;
    }

    if (kind === 'feed') {
      this.app.openStatusDialog?.();
      return;
    }

    if (!ch) return;

    if (kind === 'draw') {
      const item = ch.drawings?.items?.find(x => String(x.id) === row.dataset.id);
      if (!item) return;
      if (act === 'eye') { ch.drawings.toggleHidden(item); this.schedule(); return; }
      if (act === 'lock') { ch.drawings.toggleLocked(item); this.schedule(); return; }
      if (act === 'del') {
        if (item.locked) return;
        ch.drawings.removeItem(item);
        this.schedule();
        return;
      }
      ch.drawings.select(item);
      ch.drawings.scrollTo(item);
      this.schedule();
      return;
    }

    if (kind === 'study') {
      const sid = row.dataset.sid;
      const lockKey = row.dataset.lockKey;
      if (act === 'eye') { ch.toggleStudyHidden?.(sid); this.schedule(); return; }
      if (act === 'lock') { this.toggleLockKey(lockKey); return; }
      if (act === 'del') {
        if (this.lockedMap[lockKey]) return;
        ch.setStudy?.(sid, false);
        this.app.renderTicker?.();
        this.schedule();
        return;
      }
      this.app.openStudySettings?.(ch, sid);
      return;
    }

    if (kind === 'ind') {
      const ind = ch.inds?.list?.find(x => String(x.uid) === row.dataset.uid);
      if (!ind) return;
      const lockKey = row.dataset.lockKey;
      if (act === 'eye') {
        ch.inds.toggle(ind.uid);
        this.app.save?.();
        ch.invalidate?.();
        this.schedule();
        return;
      }
      if (act === 'lock') {
        this.toggleLockKey(lockKey, ind);
        return;
      }
      if (act === 'del') {
        if (this.lockedMap[lockKey] || ind.locked) return;
        ch.inds.remove(ind.uid);
        this.app.renderTicker?.();
        this.schedule();
        return;
      }
      this.app.openIndicatorSettings?.(ch, ind);
    }
  }

  onDblClick(e) {
    const ch = this.chart;
    if (!ch) return;
    const symRow = e.target.closest('.obj-row[data-kind=symbol]');
    if (symRow) {
      this.app.openSymbolDialog?.();
      return;
    }
    const row = e.target.closest('.obj-row[data-kind=draw]');
    if (!row) return;
    const item = ch.drawings?.items?.find(x => String(x.id) === row.dataset.id);
    if (!item || item.locked) return;
    const nameEl = row.querySelector('.obj-name');
    if (!nameEl) return;
    const inp = document.createElement('input');
    inp.className = 'obj-rename';
    inp.value = item.name || ch.drawings.label(item);
    inp.setAttribute('aria-label', 'Rename drawing');
    nameEl.replaceWith(inp);
    this._renaming = true;
    inp.focus();
    inp.select();
    let done = false;
    const fin = ok => {
      if (done) return;
      done = true;
      this._renaming = false;
      if (ok && inp.value.trim()) ch.drawings.rename(item, inp.value.trim());
      this._bodyHtml = '';
      this.schedule();
    };
    inp.onkeydown = ev => {
      ev.stopPropagation();
      if (ev.key === 'Enter') fin(true);
      if (ev.key === 'Escape') fin(false);
    };
    inp.onblur = () => fin(true);
  }
}
