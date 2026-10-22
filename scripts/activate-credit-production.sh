#!/usr/bin/env bash
# Activate a verified game/API/admin bundle. Keep compatible code after migrations.
set -euo pipefail
release_id="${1:?Usage: activate-credit-production.sh release-id}"
[[ "$release_id" =~ ^[A-Za-z0-9_-]+$ ]] || exit 2
release="/opt/island/releases/$release_id"
node=/opt/island/runtime/node-v22.23.3-linux-x64/bin/node
backup="/var/backups/island/pre-$release_id-$(date -u +%Y%m%dT%H%M%SZ)"
for file in apps/api/dist/main.js web/index.html admin/index.html; do test -s "$release/$file"; done
test -L /opt/island/current
test -L /var/www/island-web/current
test -L /var/www/island-admin/current
mkdir -m 700 "$backup"
umask 077
runuser -u postgres -- pg_dump -Fc island_prod > "$backup/database.dump"
runuser -u postgres -- pg_restore --list < "$backup/database.dump" > "$backup/database.list"
cp -p /etc/island/island.env /etc/island/island-admin.env "$backup/"
cp -p /etc/systemd/system/island-admin-api.service "$backup/"
cp -a /etc/nginx/conf.d "$backup/nginx-conf.d"
readlink -f /opt/island/current > "$backup/previous-release"
readlink -f /var/www/island-web/current > "$backup/previous-web"
readlink -f /var/www/island-admin/current > "$backup/previous-admin"
umask 022
# Keep old lazy assets available to pages already open during the switch.
cp -an "$(cat "$backup/previous-web")/assets/." "$release/web/assets/"
cp -an "$(cat "$backup/previous-admin")/assets/." "$release/admin/assets/"
ln -s /var/lib/island "$release/data"
cp -a "$release/core-assets/." /var/lib/island/core-assets/
chown -R island:island /var/lib/island/core-assets
switch_link() { ln -s "$1" "$2.next-$release_id"; mv -Tf "$2.next-$release_id" "$2"; }
migrated=false
on_error() {
  trap - ERR
  if [ "$migrated" = false ]; then
    systemctl start island-api island-admin-api || true
    echo "Pre-activation failure: old services restarted; backup $backup" >&2
  else
    echo "Activation needs repair. Retain Credit/furniture-compatible API; disable recharge if necessary. Backup: $backup" >&2
  fi
  exit 1
}
trap on_error ERR
systemctl stop island-api island-admin-api
cd "$release"
"$node" --env-file=/etc/island/island.env scripts/migrate.mjs
migrated=true
python3 scripts/configure-credit-payment.py --apply
python3 - "$release" <<'PY'
from pathlib import Path
import os, sys
p=Path('/etc/systemd/system/island-admin-api.service')
p.write_text('\n'.join('WorkingDirectory='+sys.argv[1] if line.startswith('WorkingDirectory=') else line for line in p.read_text().splitlines())+'\n')
PY
switch_link "$release" /opt/island/current
install -m 644 "$release/infra/systemd/island-credit-reconcile.service" /etc/systemd/system/
install -m 644 "$release/infra/systemd/island-credit-reconcile.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl start island-api island-admin-api
for port in 3001 3002; do
 curl --fail --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 "http://127.0.0.1:$port/api/health"
done
switch_link "$release/web" /var/www/island-web/current
switch_link "$release/admin" /var/www/island-admin/current
# Nginx roots are unchanged; atomic symlinks require no configuration reload.
systemctl enable --now island-credit-reconcile.timer
echo "Activated $release_id. Backup: $backup"
