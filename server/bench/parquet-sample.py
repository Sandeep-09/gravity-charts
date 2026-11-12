"""Offline trade sample comparison. Requires duckdb==1.5.4 in an isolated venv.
Usage: python bench/parquet-sample.py SNAPSHOT_DB OUTPUT_DIR
Never opens the production database for writes. This is not an MBO replay benchmark.
"""
import json, pathlib, sqlite3, statistics, sys, time
import duckdb
source, output = pathlib.Path(sys.argv[1]).resolve(), pathlib.Path(sys.argv[2]).resolve()
output.mkdir(parents=True, exist_ok=True)
sample = output / 'sample.db'
if sample.exists():
    raise SystemExit('Choose a new output directory; sample.db already exists')
src = sqlite3.connect(f'file:{source}?mode=ro', uri=True)
rows = src.execute('SELECT sym,ts,price,size,side,agg,oid,session,seq FROM trades WHERE sym=? ORDER BY ts DESC LIMIT 250000', ('NQZ6',)).fetchall()
src.close()
rows.sort(key=lambda r: r[1])
sql = sqlite3.connect(sample)
sql.execute('CREATE TABLE trades(sym TEXT,ts INTEGER,price REAL,size REAL,side INTEGER,agg TEXT,oid TEXT,session TEXT,seq INTEGER,PRIMARY KEY(session,seq))')
sql.executemany('INSERT INTO trades VALUES(?,?,?,?,?,?,?,?,?)', rows)
sql.execute('CREATE INDEX trades_sym_ts ON trades(sym,ts)')
sql.commit()
duck = duckdb.connect()
duck.execute("SET threads=1; SET memory_limit='256MB'")
duck.execute('CREATE TABLE trades(sym VARCHAR,ts BIGINT,price DOUBLE,size DOUBLE,side INTEGER,agg VARCHAR,oid VARCHAR,session VARCHAR,seq BIGINT)')
# Feed through CSV instead of slow per-row Python inserts. Explicit schema keeps order IDs exact.
import csv
csv_file = output / 'sample.csv'
with csv_file.open('w', newline='') as f:
    writer = csv.writer(f)
    writer.writerows([v if v is not None else '\\N' for v in r] for r in rows)
duck.execute("COPY trades FROM ? (FORMAT CSV, NULL '\\N')", [str(csv_file)])
parquet = output / 'sample.parquet'
duck.execute("COPY (SELECT * FROM trades ORDER BY sym,ts) TO ? (FORMAT PARQUET, COMPRESSION ZSTD)", [str(parquet)])
duck.execute('DROP TABLE trades')
duck.read_parquet(str(parquet)).create_view('trades')
csv_file.unlink()
hi = rows[-1][1]
queries = {
 'recent_60s': ("SELECT ts,price,size,side,agg,oid FROM trades WHERE sym='NQZ6' AND ts BETWEEN ? AND ? ORDER BY ts,session,seq LIMIT 2000", [hi - 60000, hi]),
 'whole_sample_volume_by_price': ('SELECT price,sum(size),sum(size*side),count(*) FROM trades GROUP BY price ORDER BY price', []),
}
results = {}
for name,(query,args) in queries.items():
    expected = sql.execute(query,args).fetchall()
    actual = duck.execute(query,args).fetchall()
    assert actual == expected, (name, 'result mismatch')
    timing = {}
    for label,conn in [('sqlite',sql),('parquet_duckdb',duck)]:
        samples=[]
        for i in range(8):
            start=time.perf_counter(); conn.execute(query,args).fetchall()
            samples.append((time.perf_counter()-start)*1000)
        timing[label+'_median_ms']=round(statistics.median(samples),3)
    results[name] = {**timing,'equal':True,'result_rows':len(expected)}
report = {'duckdb':duckdb.__version__,'rows':len(rows),'from':rows[0][1],'to':hi,'sqlite_bytes':sample.stat().st_size,'parquet_bytes':parquet.stat().st_size,'queries':results,'scope':'Warm reads of 250k NQ trade rows on one VPS, one DuckDB thread. No MBO depth replay, cold-cache, or peak-load claim.'}
print(json.dumps(report,indent=2))
sql.close();duck.close()
