#!/usr/bin/env bash
# Run as root after uploading an already-tested building-capable release.
set -euo pipefail
release_id="${1:?Usage: activate-production.sh release-id}"
[[ "$release_id" =~ ^[A-Za-z0-9_-]+$ ]] || exit 2
base=/opt/island
release="$base/releases/$release_id"
node="$base/runtime/node-v22.23.3-linux-x64/bin/node"
env_file=/etc/island/island.env
nginx_file=/etc/nginx/conf.d/app.joyhouse.chat.conf
web_link=/var/www/island-web/current
test -f "$release/apps/api/dist/main.js"
test -f "$release/web/index.html"
test -f "$release/infra/nginx/app.joyhouse.chat.conf"
test -L "$base/current"
test -L "$web_link"
backup="/var/backups/island/pre-$release_id-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -m 700 "$backup"
umask 077
runuser -u postgres -- pg_dump -Fc island_prod > "$backup/database.dump"
runuser -u postgres -- pg_restore --list < "$backup/database.dump" > "$backup/database.list"
readlink -f "$base/current" > "$backup/previous-release"
readlink -f "$web_link" > "$backup/previous-web"
cp -p "$env_file" "$backup/island.env"
cp -p "$nginx_file" "$backup/app.joyhouse.chat.conf"
umask 022
set_building() {
    python3 - "$env_file" "$1" <<'PY'
from pathlib import Path
import os, sys
p = Path(sys.argv[1])
lines = [line for line in p.read_text().splitlines() if not line.startswith('BUILDING_ENABLED=')]
tmp = p.with_suffix('.env.next')
with open(tmp, 'w', opener=lambda path, flags: os.open(path, flags, 0o600)) as f:
    f.write('\n'.join(lines) + '\nBUILDING_ENABLED=' + sys.argv[2] + '\n')
os.chmod(tmp, 0o600)
os.replace(tmp, p)
PY
}
switch_link() {
    ln -s "$1" "$2.next-$release_id"
    mv -Tf "$2.next-$release_id" "$2"
}
rollback() {
    trap - ERR
    set +e
    cp -p "$backup/island.env" "$env_file"
    cp -p "$backup/app.joyhouse.chat.conf" "$nginx_file"
    switch_link "$(cat "$backup/previous-release")" "$base/current"
    switch_link "$(cat "$backup/previous-web")" "$web_link"
    systemctl restart island-api
    nginx -t && nginx -s reload
    echo "Activation failed before enabling new writes; prior code/config restored. Database preserved: $backup" >&2
    exit 1
}
trap rollback ERR
if [ ! -e "$release/data" ]; then ln -s /var/lib/island "$release/data"; fi
if [ -d "$release/core-assets" ]; then
    cp -a "$release/core-assets/." /var/lib/island/core-assets/
    chown -R island:island /var/lib/island/core-assets
fi
# Preserve lazy chunks still required by already-open pages.
cp -an "$(cat "$backup/previous-web")/assets/." "$release/web/assets/"
cd "$release"
"$node" --env-file="$env_file" scripts/migrate.mjs
set_building false
install -m 644 "$release/infra/nginx/app.joyhouse.chat.conf" "$nginx_file"
nginx -t
switch_link "$release" "$base/current"
systemctl restart island-api
curl --fail --silent --show-error --retry 8 --retry-connrefused --retry-delay 1 http://127.0.0.1:3001/api/health
curl --fail --silent --show-error http://127.0.0.1:3001/api/capabilities > "$backup/capabilities-before-enable.json"
switch_link "$release/web" "$web_link"
nginx -s reload
# After new writes become possible, retain compatible code even on failure.
trap - ERR
set_building true
if ! systemctl restart island-api || ! curl --fail --silent --show-error --retry 8 --retry-connrefused --retry-delay 1 http://127.0.0.1:3001/api/health; then
    set_building false
    systemctl restart island-api
    echo "New writes disabled; compatible code retained. Inspect before enabling again. Backup: $backup" >&2
    exit 1
fi
echo "Activated $release_id with building enabled; backup: $backup"
