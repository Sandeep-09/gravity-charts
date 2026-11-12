#!/bin/bash
# Deploy Gravity Chart to trading:/home/hermes/projects/gravity-chart/
#   ./deploy.sh            server + web, npm ci when package-lock changed, (re)install unit, restart
#   ./deploy.sh --web      web/ only (no restart)
set -euo pipefail
HOST=${GC_DEPLOY_HOST:-trading}
DEST=/home/hermes/projects/gravity-chart
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(dirname "$HERE")
WEB_ONLY=0
[ "${1:-}" = "--web" ] || [ "${1:-}" = "--web-only" ] && WEB_ONLY=1

ssh "$HOST" "mkdir -p $DEST/server $DEST/web && chown hermes:hermes $DEST $DEST/server $DEST/web"

if [ -d "$REPO/web" ]; then
  rsync -az --delete --exclude .DS_Store --exclude node_modules/ "$REPO/web/" "$HOST:$DEST/web/"
  ssh "$HOST" "chown -R hermes:hermes $DEST/web"
  echo "web deployed"
fi
[ $WEB_ONLY = 1 ] && exit 0

if [ -f "$REPO/CONTRACT.md" ]; then
  rsync -az "$REPO/CONTRACT.md" "$HOST:$DEST/CONTRACT.md"
  ssh "$HOST" "chown hermes:hermes $DEST/CONTRACT.md"
fi

OLD_LOCK=$(ssh "$HOST" "sha256sum $DEST/server/package-lock.json 2>/dev/null | cut -d' ' -f1" || true)
rsync -az --delete --exclude data/ --exclude node_modules/ --exclude .DS_Store "$HERE/" "$HOST:$DEST/server/"
# The maintained holiday calendar is source-controlled metadata, even though data/ is excluded.
rsync -az "$HERE/data/nse-holidays.json" "$HOST:$DEST/server/data/nse-holidays.json"
NEW_LOCK=$(ssh "$HOST" "sha256sum $DEST/server/package-lock.json | cut -d' ' -f1")
ssh "$HOST" "mkdir -p $DEST/server/data && chown -R hermes:hermes $DEST/server"
if [ "$OLD_LOCK" != "$NEW_LOCK" ] || ! ssh "$HOST" "test -d $DEST/server/node_modules/ws"; then
  echo "package-lock changed: npm ci"
  ssh "$HOST" "cd $DEST/server && sudo -u hermes env PATH=/usr/local/bin:/usr/bin:/bin HOME=/home/hermes npm ci --omit=dev --no-audit --no-fund"
fi
if ! ssh "$HOST" "cmp -s $DEST/server/gravity-chart.service /etc/systemd/system/gravity-chart.service"; then
  ssh "$HOST" "install -m 0644 $DEST/server/gravity-chart.service /etc/systemd/system/gravity-chart.service && systemctl daemon-reload && systemctl enable gravity-chart.service"
  echo "unit installed"
fi
ssh "$HOST" "systemctl restart gravity-chart.service && sleep 3 && systemctl --no-pager --lines=0 status gravity-chart.service | head -5 && curl -s -m 3 -o /dev/null -w 'status %{http_code}\n' http://127.0.0.1:8791/api/status"
