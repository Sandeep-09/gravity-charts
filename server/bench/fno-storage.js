// Run against a snapshot/isolated DB. This reads actual prints, never broker candles.
import {DatabaseSync} from 'node:sqlite';
const [file,date]=process.argv.slice(2);if(!file||!/^\d{4}-\d{2}-\d{2}$/.test(date||''))throw new Error('Usage: node bench/fno-storage.js SNAPSHOT_DB YYYY-MM-DD');
const db=new DatabaseSync(file,{readOnly:true}),start=Date.parse(date+'T09:15:00+05:30'),end=Date.parse(date+'T15:30:00+05:30');
const symbols=db.prepare("SELECT DISTINCT sym FROM min WHERE sym GLOB 'EQ:*' OR sym GLOB 'FUT:*'").all().map(r=>r.sym);
const query=db.prepare('SELECT count(*) AS prints, sum(size) AS quantity, min(ts) AS first, max(ts) AS last FROM trades WHERE sym=? AND ts>=? AND ts<?');
const rows=symbols.map(symbol=>({symbol,...query.get(symbol,start,end)}));
console.log(JSON.stringify({date,rows,planningBytesPerPrint:220,observedPrints:rows.reduce((n,r)=>n+r.prints,0),note:'Extrapolate cash and futures separately from an actual NSE session; zero prints do not measure capacity. Broker/heat storage is additional.'},null,2));db.close();
