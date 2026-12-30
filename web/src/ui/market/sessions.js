// Exchange session schedules and contract details for the Symbol page.
// Never hard-codes NSE closing times: always delegates to nseClose / isNseFutures / hhmm
// in web/src/data/nse-hours.js and server status overrides when present.
import { isNseSymbol, tzOffset, pad2 } from '../../util.js';
import { nseClose, isNseFutures, hhmm } from '../../data/nse-hours.js';
import { nyOffset } from '../../indicators/lib/session.js';
import { holidayBadge, upcomingRows, exchangeDate, longDate, typeLabel } from '../../data/holidays.js';
import { kindLabel } from './model.js';

const IST_OFFSET_MS = 19800000;
const parseHM = str => {
  if (typeof str !== 'string') return null;
  const m = str.match(/^(\d{1,2}):(\d{2})$/);
  return m ? (+m[1]) * 60 + (+m[2]) : null;
};

function fmtDuration(minutes) {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60), rem = m % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24), rh = h % 24;
    return rh ? `${d}d ${rh}h` : `${d}d`;
  }
  return h > 0 ? (rem ? `${h}h ${rem}m` : `${h}h`) : `${m}m`;
}

/**
 * Compute live exchange session schedule and status for any NSE or CME/COMEX symbol.
 */
export function buildSessionInfo(item, { now = Date.now(), status = null, holidays = null } = {}) {
  const meta = item?.rawMeta || item || {};
  const nse = isNseSymbol(meta) || item?.exchange === 'NSE' || item?.provider === 'Dhan';

  if (nse) {
    const futures = isNseFutures({ ...meta, kind: item?.kind, root: item?.root });
    const local = new Date(now + IST_OFFSET_MS);
    const date = local.toISOString().slice(0, 10);
    const dow = local.getUTCDay();
    const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
    const market = status?.dhan?.market;
    const current = market?.date === date;
    const today = current ? (futures && market.fo) || market : null;
    const holidayFromStatus = current && market.holiday === true;
    const special = today?.kind === 'special';
    const openMinute = today?.openMinute ?? 555; // 09:15 IST
    const closeMinute = today?.closeMinute ?? nseClose(date, futures);

    const exchangeCal = holidays?.exchanges?.NSE || null;
    const badge = exchangeCal ? holidayBadge(exchangeCal, now) : null;
    const upcoming = exchangeCal ? upcomingRows(exchangeCal, exchangeDate(now, exchangeCal.timezone), 4) : [];
    const holiday = holidayFromStatus || (badge?.tone === 'off' && badge.text.startsWith('Closed today'));
    const weekend = !special && (dow === 0 || dow === 6);
    const open = !holiday && !weekend && minute >= openMinute && minute < closeMinute && (!current || market.open !== false || today?.closeMinute != null || futures);

    let state = 'closed', stateLabel = 'Closed', detail = '';
    if (holiday) {
      state = 'holiday';
      stateLabel = 'Market holiday';
      detail = badge?.text || 'NSE is closed for a trading holiday.';
    } else if (weekend) {
      state = 'closed';
      stateLabel = 'Closed · Weekend';
      detail = `Next regular open 09:15 IST on Monday.`;
    } else if (open) {
      state = 'open';
      stateLabel = special ? 'Open · Special session' : 'Open · Regular session';
      detail = `Closes in ${fmtDuration(closeMinute - minute)} (${hhmm(closeMinute)} IST)`;
    } else if (minute < openMinute) {
      state = 'pre';
      stateLabel = 'Pre-open';
      detail = `Opens in ${fmtDuration(openMinute - minute)} (${hhmm(openMinute)} IST)`;
    } else {
      state = 'closed';
      stateLabel = 'Closed · After hours';
      detail = `Regular session ended at ${hhmm(closeMinute)} IST.`;
    }

    const totalLen = Math.max(1, closeMinute - openMinute);
    const progress = open ? Math.max(0, Math.min(1, (minute - openMinute) / totalLen)) : (minute >= closeMinute && !weekend ? 1 : 0);

    return {
      exchange: 'NSE',
      timezone: 'Asia/Kolkata',
      tzShort: 'IST (UTC+5:30)',
      localTime: `${pad2(local.getUTCHours())}:${pad2(local.getUTCMinutes())} IST`,
      localDate: date,
      open,
      holiday,
      weekend,
      special,
      state,
      stateLabel,
      detail,
      progress,
      segments: [
        {
          id: 'regular',
          label: futures ? 'NSE F&O Regular' : 'NSE Cash / Index Regular',
          hours: `${hhmm(openMinute)}–${hhmm(closeMinute)} IST`,
          openMinute,
          closeMinute,
          active: open,
          note: futures
            ? `Closing time (${hhmm(closeMinute)} IST) resolved for ${date} via NSE F&O schedule.`
            : 'Regular cash & index trading window.',
        },
      ],
      holidayBadge: badge,
      upcomingHolidays: upcoming.map(r => ({
        date: r.date,
        formattedDate: longDate(r.date),
        name: r.name,
        type: typeLabel(r),
        hours: r.hours.join(' · '),
      })),
    };
  }

  // CME / COMEX Globex session (America/New_York)
  const tz = item?.session?.tz || 'America/New_York';
  const offMs = tz === 'America/New_York' ? nyOffset(now) : tzOffset(tz, now);
  const local = new Date(now + offMs);
  const date = local.toISOString().slice(0, 10);
  const dow = local.getUTCDay();
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const tzShort = offMs === -4 * 3600000 ? 'EDT (UTC-4)' : offMs === -5 * 3600000 ? 'EST (UTC-5)' : tz;

  const ethOpen = parseHM(item?.session?.open) ?? 18 * 60;
  const ethClose = parseHM(item?.session?.close) ?? 17 * 60;
  const rthOpen = parseHM(item?.session?.rthOpen) ?? (item?.root === 'GC' ? 8 * 60 + 20 : 9 * 60 + 30);
  const rthClose = parseHM(item?.session?.rthClose) ?? (item?.root === 'GC' ? 13 * 60 + 30 : 16 * 60);

  const isMetals = item?.root === 'GC' || item?.root === 'MGC' || item?.exchange === 'COMEX';
  const cmeStatus = status?.cmeMarket?.[isMetals ? 'metals' : 'equity'] || null;
  const exchangeCal = holidays?.exchanges?.CME || null;
  const badge = exchangeCal ? holidayBadge(exchangeCal, now) : null;
  const upcoming = exchangeCal ? upcomingRows(exchangeCal, exchangeDate(now, exchangeCal.timezone), 4) : [];

  const holiday = cmeStatus?.holiday === true || (cmeStatus == null && badge?.tone === 'off' && badge.text.startsWith('Closed today'));
  const weekend = dow === 6 || (dow === 0 && minute < ethOpen) || (dow === 5 && minute >= ethClose);
  const maintenance = !weekend && !holiday && minute >= ethClose && minute < ethOpen;
  const open = !weekend && !maintenance && !holiday;
  const inRth = open && dow >= 1 && dow <= 5 && minute >= rthOpen && minute < rthClose;

  let state = 'closed', stateLabel = 'Closed', detail = '';
  if (holiday) {
    state = 'holiday';
    stateLabel = 'Market holiday';
    detail = cmeStatus?.name ? `CME closed: ${cmeStatus.name}` : 'CME Globex holiday.';
  } else if (weekend) {
    state = 'closed';
    stateLabel = 'Closed · Weekend';
    detail = `Reopens Sunday ${hhmm(ethOpen)} ET.`;
  } else if (maintenance) {
    state = 'break';
    stateLabel = 'Daily maintenance';
    detail = `Reopens in ${fmtDuration(ethOpen - minute)} (${hhmm(ethOpen)} ET).`;
  } else if (inRth) {
    state = 'open';
    stateLabel = 'Open · RTH';
    detail = `RTH closes in ${fmtDuration(rthClose - minute)} (${hhmm(rthClose)} ET).`;
  } else {
    state = 'open';
    stateLabel = 'Open · Globex (ETH)';
    const toClose = minute < ethClose ? (ethClose - minute) : (ethClose + 1440 - minute);
    detail = `Globex closes in ${fmtDuration(toClose)} (${hhmm(ethClose)} ET).`;
  }

  // Position within the 23h Globex trading day (18:00 -> 17:00 = 1380 min).
  const globexMinutes = ((minute - ethOpen) + 1440) % 1440;
  const progress = open ? Math.max(0, Math.min(1, globexMinutes / (23 * 60))) : 0;
  const rthStartFrac = (((rthOpen - ethOpen) + 1440) % 1440) / (23 * 60);
  const rthEndFrac = (((rthClose - ethOpen) + 1440) % 1440) / (23 * 60);

  return {
    exchange: item?.exchange || 'CME',
    timezone: tz,
    tzShort,
    localTime: `${pad2(local.getUTCHours())}:${pad2(local.getUTCMinutes())} ET`,
    localDate: date,
    open,
    inRth,
    holiday,
    weekend,
    maintenance,
    state,
    stateLabel,
    detail,
    progress,
    rthSpan: [rthStartFrac, rthEndFrac],
    segments: [
      {
        id: 'eth',
        label: 'Globex (ETH)',
        hours: `Sun–Fri ${hhmm(ethOpen)}–${hhmm(ethClose)} ET`,
        openMinute: ethOpen,
        closeMinute: ethClose,
        active: open && !inRth,
        note: '23-hour electronic trading session.',
      },
      {
        id: 'rth',
        label: 'Regular Trading Hours (RTH)',
        hours: `Mon–Fri ${hhmm(rthOpen)}–${hhmm(rthClose)} ET`,
        openMinute: rthOpen,
        closeMinute: rthClose,
        active: inRth,
        note: 'Primary cash-overlap liquidity window.',
      },
      {
        id: 'break',
        label: 'Daily Maintenance Break',
        hours: `${hhmm(ethClose)}–${hhmm(ethOpen)} ET`,
        openMinute: ethClose,
        closeMinute: ethOpen,
        active: maintenance,
        note: 'Exchange settlement and daily reset.',
      },
    ],
    holidayBadge: badge,
    upcomingHolidays: upcoming.map(r => ({
      date: r.date,
      formattedDate: longDate(r.date),
      name: r.name,
      type: typeLabel(r),
      hours: r.hours.join(' · '),
    })),
  };
}

/**
 * Build structured contract & instrument specification rows for the Symbol page.
 * Displays only verifiable fields — never fabricates expiry, sector, or contract specs.
 */
export function buildContractDetails(item) {
  const rows = [
    { label: 'Instrument ID', value: item.id },
    { label: 'Contract / Symbol', value: item.symbol },
    { label: 'Exchange', value: item.exchange },
    { label: 'Instrument Type', value: kindLabel(item.kind) },
    { label: 'Feed Provider', value: item.providerLabel },
    { label: 'Tick Size', value: item.tick != null ? String(item.tick) : '—' },
    { label: 'Price Decimals', value: String(item.decimals) },
  ];

  if (item.sector) {
    rows.push({ label: 'Sector', value: item.sector, note: 'From supplied sector map' });
  }
  if (item.pointValue != null) {
    const tickVal = item.tick != null ? item.pointValue * item.tick : null;
    const prefix = item.exchange === 'NSE' ? '₹' : '$';
    rows.push({
      label: 'Point Value',
      value: `${prefix}${item.pointValue}/pt${tickVal != null ? ` (${prefix}${tickVal.toFixed(2)}/tick)` : ''}`,
    });
  }
  if (item.lotSize != null) {
    rows.push({ label: 'Lot Size', value: `${item.lotSize.toLocaleString('en-US')} units` });
  }
  if (item.quantityUnit) {
    const unitNote = item.displayVolumeDivisor ? `Scaled by lot size ÷ ${item.displayVolumeDivisor}` : null;
    rows.push({ label: 'Quantity Unit', value: item.quantityUnit, note: unitNote });
  } else if (item.isIndex) {
    rows.push({ label: 'Quantity Unit', value: 'Unavailable', note: 'Index symbols carry price only' });
  }
  if (item.expiry) {
    rows.push({ label: 'Contract Expiry', value: String(item.expiry) });
  }
  rows.push({ label: 'Order Book', value: item.bookLabel });
  rows.push({ label: 'Order Flow / Trade Side', value: item.flowLabel, estimate: item.flowEstimate });

  if (item.mbo && typeof item.mbo === 'object') {
    for (const [toolName, info] of Object.entries(item.mbo)) {
      if (!info || typeof info !== 'object') continue;
      rows.push({
        label: `MBO · ${toolName}`,
        value: info.mode || 'unknown',
        note: info.reason || null,
        estimate: info.mode === 'estimate',
      });
    }
  }

  return rows;
}
