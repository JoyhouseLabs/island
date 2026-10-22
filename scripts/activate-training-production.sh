#!/usr/bin/env bash
# Publish a verified training bundle without changing payment, OAuth or AI credentials.
set -euo pipefail
release_id="${1:?Usage: activate-training-production.sh release-id previous-api previous-web previous-admin}"
expected_api="${2:?}" expected_web="${3:?}" expected_admin="${4:?}"
[[ "$release_id" =~ ^[A-Za-z0-9_-]+$ ]] || exit 2
release="/opt/island/releases/$release_id"
node=/opt/island/runtime/node-v22.23.3-linux-x64/bin/node
exec 9>/var/lock/island-deploy.lock
flock -n 9
test "$(readlink -f /opt/island/current)" = "$expected_api"
test "$(readlink -f /var/www/island-web/current)" = "$expected_web"
test "$(readlink -f /var/www/island-admin/current)" = "$expected_admin"
for file in apps/api/dist/main.js web/index.html admin/index.html RELEASE.json packages/database/migrations/0022_training.sql; do
  test -s "$release/$file"
done
# This publication deliberately excludes the independent item-workshop development.
test ! -e "$release/packages/database/migrations/0023_creations.sql"
for file in "$expected_api"/packages/database/migrations/*.sql; do
  cmp "$file" "$release/packages/database/migrations/$(basename "$file")"
done
for env in /etc/island/island.env /etc/island/island-admin.env; do
  "$node" --env-file="$env" -e 'if(process.env.NODE_ENV!=="production"||process.env.DEV_AUTH_ENABLED==="true")process.exit(1)'
done
backup="/var/backups/island/pre-$release_id-$(date -u +%Y%m%dT%H%M%SZ)"
umask 077
mkdir -m 700 "$backup"
runuser -u postgres -- pg_dump -Fc island_prod > "$backup/database.dump"
runuser -u postgres -- pg_restore --list < "$backup/database.dump" > "$backup/database.list"
cp -p /etc/island/island.env /etc/island/island-admin.env "$backup/"
cp -p /etc/systemd/system/island-admin-api.service "$backup/"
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
  if [ "$migrated" = false ]; then
    systemctl start island-api island-admin-api || true
  fi
  if [ "$timer_active" = true ]; then systemctl start island-credit-reconcile.timer || true; fi
  echo "Publication interrupted. Retain compatible API/database and repair before further switches. Backup: $backup" >&2
  exit 1
}
trap on_error ERR
systemctl stop island-credit-reconcile.timer island-credit-reconcile.service
systemctl stop island-api island-admin-api
cd "$release"
"$node" --env-file=/etc/island/island.env scripts/migrate.mjs
migrated=true
python3 - "$release" <<'PY'
from pathlib import Path
import os, sys
for name in ['island.env', 'island-admin.env']:
    p = Path('/etc/island') / name
    updates = {'LEARNING_ENABLED': 'true', 'ADAPTIVE_LEARNING_ENABLED': 'true', 'DEV_AUTH_ENABLED': 'false'}
    lines = [line for line in p.read_text().splitlines() if line.split('=', 1)[0].strip() not in updates]
    tmp = p.with_suffix('.env.training-next')
    with open(tmp, 'x', opener=lambda path, flags: os.open(path, flags, 0o600)) as f:
        f.write('\n'.join(lines + [k+'='+v for k,v in updates.items()])+'\n')
    os.chmod(tmp, 0o600)
    os.replace(tmp, p)
p = Path('/etc/systemd/system/island-admin-api.service')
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
curl --fail --silent --show-error --resolve app.joyhouse.chat:443:127.0.0.1 https://app.joyhouse.chat/learn/programs -o "$backup/served-index.html"
cmp "$release/web/index.html" "$backup/served-index.html"
systemctl is-active --quiet island-api island-admin-api
trap - ERR
printf '\nActivated %s\nBackup: %s\n' "$release_id" "$backup"
