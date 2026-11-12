#!/usr/bin/env python3
"""Read-only completion audit. Never sends messages or changes the chart database."""
import argparse
import datetime
import json
import os
from pathlib import Path
import sqlite3
import urllib.request


def assess(status):
    backfill = status.get('backfill') or {}
    archive = backfill.get('zst') or {}
    errors = {name: part['error'] for name in ('tradesDb', 'extracted', 'heat', 'zst')
              if (part := backfill.get(name) or {}).get('error')}
    storage = status.get('storage') or {}
    count, done = archive.get('archives', 0), archive.get('done', 0)
    complete = (backfill.get('phase') == 'idle' and count > 0 and done == count
                and not errors and not storage.get('backgroundQueued', 0))
    return {'state': 'error' if errors else 'ready_for_audit' if complete else 'running',
            'phase': backfill.get('phase'), 'archives': count, 'done': done,
            'current': archive.get('current'), 'errors': errors,
            'scope': 'Configured archive/retention window; does not certify original feed completeness.'}


def inspect_db(file):
    with sqlite3.connect(file.resolve().as_uri() + '?mode=ro', uri=True, timeout=10) as db:
        db.execute('PRAGMA query_only=ON')
        check = [r[0] for r in db.execute('PRAGMA quick_check')]
        if check != ['ok']:
            raise RuntimeError('SQLite quick_check: ' + '; '.join(check))
        coverage = {}
        for table, time in [('trades', 'ts'), ('heat', 'm')]:
            coverage[table] = [dict(zip(('symbol', 'rows', 'first_ms', 'last_ms'), row))
                               for row in db.execute(f'SELECT sym,count(*),min({time}),max({time}) FROM {table} GROUP BY sym')]
        return {'sqlite': 'ok', 'coverage': coverage}


def run(args):
    with urllib.request.urlopen(args.url.rstrip('/') + '/api/status', timeout=20) as response:
        status = json.load(response)
    result = assess(status)
    now = datetime.datetime.now(datetime.timezone.utc).isoformat()
    result['checked_at'] = now
    # The immutable audit result is reused only for the identical completed pass.
    key = (status.get('backfill') or {}).get('startedAt'), result['archives']
    previous = {}
    try:
        previous = json.loads(args.output.read_text())
    except (OSError, ValueError):
        pass
    if result['state'] == 'ready_for_audit':
        if previous.get('state') == 'complete' and previous.get('pass_key') == list(key):
            result = {**previous, 'checked_at': now}
        else:
            result.update(inspect_db(args.db))
            result.update(state='complete', completed_at=now, pass_key=list(key))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.output.with_suffix('.tmp')
    tmp.write_text(json.dumps(result, indent=2) + '\n')
    os.replace(tmp, args.output)
    print(json.dumps(result))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', default='http://127.0.0.1:8791')
    parser.add_argument('--db', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    try:
        run(args)
    except Exception as error:
        # Do not report complete if the API or database cannot be checked.
        result = {'state': 'audit_failed', 'error': str(error),
                  'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat()}
        args.output.parent.mkdir(parents=True, exist_ok=True)
        tmp = args.output.with_suffix('.tmp')
        tmp.write_text(json.dumps(result, indent=2) + '\n')
        os.replace(tmp, args.output)
        print(json.dumps(result))
        raise SystemExit(1)
