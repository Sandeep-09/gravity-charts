#!/usr/bin/python3
"""Forced SSH command: receive renewed Dhan credentials without exposing them."""
import base64
import json
import os
import pathlib
import pwd
import shlex
import sys
import time

DEST = pathlib.Path('/var/lib/gravity-charts/credentials/dhan.env')


def main():
    if os.environ.get('SSH_ORIGINAL_COMMAND') != 'receive-dhan-token':
        raise ValueError('unsupported command')
    raw = sys.stdin.buffer.read(16385)
    if len(raw) > 16384:
        raise ValueError('payload too large')
    data = json.loads(raw)
    if set(data) != {'DHAN_CLIENT_ID', 'DHAN_ACCESS_TOKEN'}:
        raise ValueError('invalid credential fields')
    if not all(isinstance(v, str) and v and '\n' not in v and '\r' not in v for v in data.values()):
        raise ValueError('invalid credential values')
    claims = json.loads(base64.urlsafe_b64decode(data['DHAN_ACCESS_TOKEN'].split('.')[1] + '=='))
    if float(claims['exp']) <= time.time() + 300:
        raise ValueError('credentials expire too soon')
    body = ''.join(f'{key}={shlex.quote(data[key])}\n' for key in ['DHAN_CLIENT_ID', 'DHAN_ACCESS_TOKEN'])
    if DEST.exists() and DEST.read_text() == body:
        print('unchanged')
        return
    account = pwd.getpwnam('gravity')
    temp = DEST.with_name(DEST.name + f'.{os.getpid()}.tmp')
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'w') as stream:
            stream.write(body)
            stream.flush()
            os.fsync(stream.fileno())
        os.chown(temp, account.pw_uid, account.pw_gid)
        temp.replace(DEST)
    finally:
        temp.unlink(missing_ok=True)
    print('updated')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('credential delivery rejected', file=sys.stderr)
        sys.exit(1)
