#!/usr/bin/env bash
# Activate an immutable Web-only release; preserve the running API and database.
set -euo pipefail
release_id="${1:?Usage: activate-web-production.sh release-id expected-current-web}"
expected_web="${2:?Expected active Web path required}"
[[ "$release_id" =~ ^[A-Za-z0-9_-]+$ ]] || exit 2
base=/var/www/island-web
release="$base/releases/$release_id"
test -s "$release/web/index.html"
test -s "$release/web/source/island-open-20261021.tar.gz"
test -s "$release/RELEASE.json"
exec 9>/var/lock/island-deploy.lock
flock -n 9
test "$(readlink -f "$base/current")" = "$expected_web"
backup="/var/backups/island/pre-web-$release_id-$(date -u +%Y%m%dT%H%M%SZ)"
umask 077
mkdir -m 700 "$backup"
readlink -f "$base/current" > "$backup/previous-web"
readlink -f /opt/island/current > "$backup/previous-api"
readlink -f /var/www/island-admin/current > "$backup/previous-admin"
runuser -u postgres -- pg_dump -Fc island_prod > "$backup/database.dump"
runuser -u postgres -- pg_restore --list < "$backup/database.dump" > "$backup/database.list"
cp -p /etc/island/island.env /etc/island/island-admin.env "$backup/"
cp -p /etc/nginx/conf.d/island.joyhouse.chat.conf "$backup/"
umask 022
# Already-open pages can still load lazy chunks from the preceding version.
cp -an "$expected_web/assets/." "$release/web/assets/"
switched=false
rollback() {
  trap - ERR
  if [ "$switched" = true ]; then
    ln -s "$expected_web" "$base/rollback-$release_id"
    mv -Tf "$base/rollback-$release_id" "$base/current"
  fi
  echo "Web activation failed; previous Web retained. Backup: $backup" >&2
  exit 1
}
trap rollback ERR
ln -s "$release/web" "$base/next-$release_id"
mv -Tf "$base/next-$release_id" "$base/current"
switched=true
curl --fail --silent --show-error --resolve island.joyhouse.chat:443:127.0.0.1 \
  https://island.joyhouse.chat/island -o "$backup/served-index.html"
cmp "$release/web/index.html" "$backup/served-index.html"
test "$(readlink -f /opt/island/current)" = "$(cat "$backup/previous-api")"
test "$(readlink -f /var/www/island-admin/current)" = "$(cat "$backup/previous-admin")"
systemctl is-active --quiet island-api island-admin-api
cmp /etc/island/island.env "$backup/island.env"
cmp /etc/island/island-admin.env "$backup/island-admin.env"
curl --fail --silent --show-error --resolve island.joyhouse.chat:443:127.0.0.1 \
  https://island.joyhouse.chat/api/health -o "$backup/served-health.json"
trap - ERR
printf 'Published Web: %s\nBackup: %s\n' "$release/web" "$backup"
