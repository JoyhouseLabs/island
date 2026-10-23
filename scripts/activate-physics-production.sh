#!/usr/bin/env bash
# Run only from a verified immutable release; never restore an old API over the new schema.
set -euo pipefail
release_id="${1:?release-id}" expected_api="${2:?previous-api}" expected_web="${3:?previous-web}" expected_admin="${4:?previous-admin}"
[[ "$release_id" =~ ^[A-Za-z0-9_-]+$ ]] || exit 2
release="/opt/island/releases/$release_id"
node=/opt/island/runtime/node-v22.23.3-linux-x64/bin/node
exec 9>/var/lock/island-deploy.lock
flock -n 9
test "$(readlink -f /opt/island/current)" = "$expected_api"
test "$(readlink -f /var/www/island-web/current)" = "$expected_web"
test "$(readlink -f /var/www/island-admin/current)" = "$expected_admin"
for file in apps/api/dist/main.js apps/api/dist/physics/worker.js web/index.html admin/index.html RELEASE.json packages/database/migrations/0038_exploration_forage.sql; do test -s "$release/$file"; done
for file in "$expected_api"/packages/database/migrations/*.sql; do cmp "$file" "$release/packages/database/migrations/$(basename "$file")"; done
for env in /etc/island/island.env /etc/island/island-admin.env; do
  "$node" --env-file="$env" -e 'if(process.env.NODE_ENV!=="production"||process.env.DEV_AUTH_ENABLED==="true")process.exit(1)'
done
backup="/var/backups/island/pre-$release_id-$(date -u +%Y%m%dT%H%M%SZ)"
umask 077
mkdir -m 700 "$backup"
runuser -u postgres -- pg_dump -Fc island_prod > "$backup/database.dump"
runuser -u postgres -- pg_restore --list < "$backup/database.dump" > "$backup/database.list"
cp -p /etc/island/island.env /etc/island/island-admin.env /etc/systemd/system/island-admin-api.service "$backup/"
cp -a /etc/nginx/conf.d "$backup/nginx-conf.d"
printf '%s\n' "$expected_api" > "$backup/previous-release"
printf '%s\n' "$expected_web" > "$backup/previous-web"
printf '%s\n' "$expected_admin" > "$backup/previous-admin"
umask 022
cp -an "$expected_web/assets/." "$release/web/assets/"
cp -an "$expected_admin/assets/." "$release/admin/assets/"
ln -s /var/lib/island "$release/data"
switch_link() { ln -s "$1" "$2.next-$release_id"; mv -Tf "$2.next-$release_id" "$2"; }
timer_active=false
if systemctl is-active --quiet island-credit-reconcile.timer; then timer_active=true; fi
migrated=false
on_error() {
  trap - ERR
  if [ "$migrated" = false ]; then systemctl start island-api island-admin-api || true; fi
  if [ "$timer_active" = true ]; then systemctl start island-credit-reconcile.timer || true; fi
  echo "Release interrupted. After migration retain the compatible new API; use physics maintenance and repair forward. Backup: $backup" >&2
  exit 1
}
trap on_error ERR
systemctl stop island-credit-reconcile.timer island-credit-reconcile.service
systemctl stop island-api island-admin-api
# Capture the final stopped state as well, so the recovery point excludes no in-flight payments.
runuser -u postgres -- pg_dump -Fc island_prod > "$backup/stopped-database.dump"
runuser -u postgres -- pg_restore --list < "$backup/stopped-database.dump" > "$backup/stopped-database.list"
cd "$release"
"$node" --env-file=/etc/island/island.env scripts/migrate.mjs
migrated=true
python3 scripts/configure-physics-production.py
"$node" --env-file=/etc/island/island.env scripts/retire-legacy-worlds.mjs --database island_prod --apply > "$backup/retirement.json"
python3 - "$release" <<'PY'
from pathlib import Path
import sys
p=Path('/etc/systemd/system/island-admin-api.service')
p.write_text('\n'.join('WorkingDirectory='+sys.argv[1] if line.startswith('WorkingDirectory=') else line for line in p.read_text().splitlines())+'\n')
PY
switch_link "$release" /opt/island/current
systemctl daemon-reload
systemctl start island-api island-admin-api
for port in 3001 3002; do
  curl --fail --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 "http://127.0.0.1:$port/api/health"
done
switch_link "$release/web" /var/www/island-web/current
switch_link "$release/admin" /var/www/island-admin/current
if [ "$timer_active" = true ]; then systemctl start island-credit-reconcile.timer; fi
systemctl is-active --quiet island-api island-admin-api
trap - ERR
printf '\nActivated %s\nBackup: %s\n' "$release_id" "$backup"
