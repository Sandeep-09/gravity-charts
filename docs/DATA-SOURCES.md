# Connect another API

Rithmic and Dhan are built in. To use any other API (for example Databento, or another broker), write a small adapter: a separate program that reads your API and writes events to a folder. The chart server follows that folder. It never needs your API key.

Check that your data licence allows recording and display before you connect a source.

## 1. Write the events

Create one folder per contract, then append one JSON object per line:

```
<GC_PROBE_DIR>/events/NQH7-a1/2027-01-04-<session UUID>-000001.jsonl
```

- The folder is the contract code, a dash, and a lowercase hexadecimal ID. Use a new ID and session UUID each time the adapter restarts.
- `seq` rises by one per line. Times are UTC in milliseconds.
- Start every file with a `checkpoint` holding the full book, or an empty one if your source has no depth.

```json
{"seq":1,"session":"<uuid>","received_at_ms":1799000000000,"type":"checkpoint","data":{"book":{"bid:0":{"is_ask":false,"price":21000,"size":5,"order_count_reported":1,"orders":[{"exchange_order_id":"11","quantity":5}]},"ask:0":{"is_ask":true,"price":21000.25,"size":3,"order_count_reported":1,"orders":[{"exchange_order_id":"12","quantity":3}]}}}}
{"seq":2,"session":"<uuid>","received_at_ms":1799000000100,"type":"trade","data":{"source_at_ms":1799000000090,"price":21000.25,"volume_float":2,"bid_price":21000,"ask_price":21000.25,"is_ask_tick":true,"exchange_order_id":"12","aggregate_exchange_order_id":"90"}}
```

Book changes use `depth_pdiff` or `depth_diff`. [CONTRACT.md](../CONTRACT.md) describes every field.

| Your API sends | You get |
|---|---|
| Trades with the aggressor side | Candles, volume, footprint, delta, big trades |
| Price levels (depth) | Order book and heatmap |
| Individual order IDs | Level 3 tools: icebergs, queue, large orders |

Leave out what your source does not have. Do not make up sides, sizes or order IDs.

## 2. Tell the server about it

```sh
GC_PROBE_DIR=/path/to/recordings GC_CONTRACTS_FILE=/path/to/contracts.json npm start
```

`contracts.json` names the contract to show: `{"active":{"NQ":"NQH7"}}`.

## 3. Add a new symbol, if needed

NQ and GC are known already. For another futures symbol, add its name, exchange, tick size, point value and session hours to `META` in `server/src/config.js`. Contract codes follow the futures style: symbol, month letter, year. Cash stocks and other symbols without such a code need code changes in the server.

`server/test/data-source.test.js` runs these steps with sample data.
