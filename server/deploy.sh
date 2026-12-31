#!/bin/bash
# Deploy the NSE installation to HostBRR; GC_DEPLOY_HOST=kira selects the retained CME installation.
#   ./deploy.sh            server + web, npm ci when package-lock changed, (re)install unit, restart
#   ./deploy.sh --web      web/ only (no restart)
set -euo pipefail
HOST=${GC_DEPLOY_HOST:-traderpro}
if [ "$HOST" = "traderpro" ]; then
  DEST=/srv/gravity-charts
  DEPLOY_USER=gravity
  DEPLOY_HOME=/var/lib/gravity-charts
  DATA_DIR=/var/lib/gravity-charts/data
  UNIT_SOURCE=hostbrr/gravity-chart.service
else
  DEST=${GC_DEPLOY_DIR:-/home/hermes/projects/gravity-chart}
  DEPLOY_USER=${GC_DEPLOY_USER:-hermes}
  DEPLOY_HOME=${GC_DEPLOY_HOME:-/home/hermes}
  DATA_DIR=$DEST/server/data
  UNIT_SOURCE=gravity-chart.service
fi
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(dirname "$HERE")
WEB_ONLY=0
[ "${1:-}" = "--web" ] || [ "${1:-}" = "--web-only" ] && WEB_ONLY=1

ssh "$HOST" "mkdir -p $DEST/server/data $DEST/web && chown $DEPLOY_USER:$DEPLOY_USER $DEST $DEST/server $DEST/server/data $DEST/web"

if [ -d "$REPO/web" ]; then
  rsync -az --delete --exclude '*.bak-*' --exclude .DS_Store --exclude node_modules/ "$REPO/web/" "$HOST:$DEST/web/"
  ssh "$HOST" "chown -R $DEPLOY_USER:$DEPLOY_USER $DEST/web"
  echo "web deployed"
fi
[ $WEB_ONLY = 1 ] && exit 0

if [ -f "$REPO/CONTRACT.md" ]; then
  rsync -az "$REPO/CONTRACT.md" "$HOST:$DEST/CONTRACT.md"
  ssh "$HOST" "chown $DEPLOY_USER:$DEPLOY_USER $DEST/CONTRACT.md"
fi

OLD_LOCK=$(ssh "$HOST" "sha256sum $DEST/server/package-lock.json 2>/dev/null | cut -d' ' -f1" || true)
rsync -az --delete --exclude '*.bak-*' --exclude data/ --exclude node_modules/ --exclude .DS_Store "$HERE/" "$HOST:$DEST/server/"
# The maintained holiday calendar is source-controlled metadata, even though data/ is excluded.
rsync -az "$HERE/data/nse-holidays.json" "$HOST:$DEST/server/data/nse-holidays.json"
rsync -az "$HERE/data/cme-holidays.json" "$HOST:$DEST/server/data/cme-holidays.json"
if [ "$DATA_DIR" != "$DEST/server/data" ]; then
  rsync -az "$HERE/data/nse-holidays.json" "$HOST:$DATA_DIR/nse-holidays.json"
  rsync -az "$HERE/data/cme-holidays.json" "$HOST:$DATA_DIR/cme-holidays.json"
fi
NEW_LOCK=$(ssh "$HOST" "sha256sum $DEST/server/package-lock.json | cut -d' ' -f1")
ssh "$HOST" "mkdir -p $DEST/server/data && chown -R $DEPLOY_USER:$DEPLOY_USER $DEST/server"
if [ "$OLD_LOCK" != "$NEW_LOCK" ] || ! ssh "$HOST" "test -d $DEST/server/node_modules/ws"; then
  echo "package-lock changed: npm ci"
  ssh "$HOST" "cd $DEST/server && sudo -u $DEPLOY_USER env PATH=/usr/local/bin:/usr/bin:/bin HOME=$DEPLOY_HOME npm ci --omit=dev --no-audit --no-fund"
fi
if ! ssh "$HOST" "cmp -s $DEST/server/$UNIT_SOURCE /etc/systemd/system/gravity-chart.service"; then
  ssh "$HOST" "install -m 0644 $DEST/server/$UNIT_SOURCE /etc/systemd/system/gravity-chart.service && systemctl daemon-reload && systemctl enable gravity-chart.service"
  echo "unit installed"
fi
ssh "$HOST" "systemctl restart gravity-chart.service && sleep 3 && systemctl --no-pager --lines=0 status gravity-chart.service | head -5 && curl -s -m 3 -o /dev/null -w 'status %{http_code}\n' http://127.0.0.1:8791/api/status"
