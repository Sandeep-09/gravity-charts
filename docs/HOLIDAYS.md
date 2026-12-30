# Trading holidays

Calendars live in `server/data/nse-holidays.json` and `server/data/cme-holidays.json`. The server reads them through `server/src/holidays.js` and re-reads a file within about five seconds of use after it changes, so an update needs no restart. `GC_NSE_HOLIDAYS` and `GC_CME_HOLIDAYS` override the paths.

## Yearly update

1. NSE publishes next year's list in December. Get the "Trading holidays for the calendar year" circulars for the Capital Market and Futures & Options segments from https://www.nseindia.com/resources/exchange-communication-circulars and check that both lists match. CME publishes at https://www.cmegroup.com/trading-hours.html; open it in a normal browser, because it blocks scripts.
2. Add a block for the year. Copy the previous year's shape:

   ```json
   "2028": {
     "status": "published",
     "verifiedAt": "2027-12-20",
     "sources": [{ "title": "NSE circular number", "url": "https://...", "kind": "official" }],
     "days": [
       { "date": "2028-01-26", "name": "Republic Day", "type": "closed" }
     ]
   }
   ```
3. Run `node server/src/holidays.js`. It lists every mistake, or prints OK for each file.
4. Commit, then deploy both files.

Never estimate lunar-calendar dates. Until the exchange publishes a year, leave it out or set `"status": "not-published"`.

## Fields

- `status`: `published`, `provisional` (listed, but the exchange may still change hours) or `not-published`.
- `sources[].kind`: `official`, or `secondary` for a copy of the exchange's list.
- `type`:
  - `closed`: no session. Include holidays that fall on a weekend; the app labels them.
  - `early-close`: needs `close`.
  - `special`: a session with its own `open` and `close`, such as Muhurat Trading. Use `null` for both until the time is announced; the day counts as closed.
- `reopen`: optional, CME only. The evening session opens at this time on the same date.
- `products`: optional, CME only. Limits an entry to `equity` or `metals`. Without it the entry applies to both.
- `note`: optional text shown in the panel.

Times are `HH:MM` in the file's `timezone`. An old `{ "dates": [...] }` file still loads.

## During the year

- Add extra closures and special sessions when the exchange announces them (in 2026: the 15 January election holiday and the 1 February Budget session).
- **Diwali 2027:** NSE has not announced the 29 October 2027 Muhurat time. Fill in `open` and `close` when it does.
- **CME 2027:** marked provisional and taken from secondary copies. Confirm on cmegroup.com about two weeks before each holiday.

## When a year is missing

The day is reported as unknown rather than normal: `nseSession()` returns `calendar: "missing"`, `holiday: null` and a `warning`; `isTradingDay()` returns `null`; `/api/holidays` carries a warning; the panel shows "holidays not loaded". Recording still follows the clock, so data is not lost. A bad edit is logged and the last good calendar stays in use.
