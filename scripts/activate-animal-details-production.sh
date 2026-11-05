#!/usr/bin/env bash
# No-schema-change release: preserve production credentials and user data.
set -euo pipefail
release_id=20261105-animal-details-v1
release=/opt/island/releases/$release_id
previous=/opt/island/releases/20261030-geometric-cat-v1
exec 9>/var/lock/island-deploy.lock
flock -n 9
[[ $(readlink -f /opt/island/current) == "$previous" ]]
[[ $(readlink -f /var/www/island-web/current) == /var/www/island-web/releases/20261105-vaporeon-v2/web ]]
[[ $(readlink -f /var/www/island-admin/current) == "$previous/admin" ]]
for file in apps/api/dist/main.js web/index.html admin/index.html RELEASE.json web/source/island-open-20261021.tar.gz; do test -s "$release/$file"; done
diff -qr -x '._*' "$previous/packages/database/migrations" "$release/packages/database/migrations"
diff -qr -x '._*' "$previous/core-assets" "$release/core-assets"
backup=/var/backups/island/pre-$release_id-$(date -u +%Y%m%dT%H%M%SZ)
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
cp -an "$(cat "$backup/previous-web")/assets/." "$release/web/assets/"
cp -an "$(cat "$backup/previous-admin")/assets/." "$release/admin/assets/"
ln -s /var/lib/island "$release/data"
switch_link() { ln -s "$1" "$2.next-$release_id"; mv -Tf "$2.next-$release_id" "$2"; }
on_error() {
 trap - ERR
 systemctl stop island-api island-admin-api || true
 cp -p "$backup/island-admin-api.service" /etc/systemd/system/island-admin-api.service
 switch_link "$(cat "$backup/previous-release")" /opt/island/current
 switch_link "$(cat "$backup/previous-web")" /var/www/island-web/current
 switch_link "$(cat "$backup/previous-admin")" /var/www/island-admin/current
 systemctl daemon-reload
 systemctl start island-api island-admin-api
 echo "Activation failed; previous code restored. Backup: $backup" >&2
 exit 1
}
trap on_error ERR
systemctl stop island-api island-admin-api
python3 - "$release" <<'PY'
from pathlib import Path
import sys
p=Path('/etc/systemd/system/island-admin-api.service')
p.write_text('\n'.join('WorkingDirectory='+sys.argv[1] if line.startswith('WorkingDirectory=') else line for line in p.read_text().splitlines())+'\n')
PY
switch_link "$release" /opt/island/current
systemctl daemon-reload
systemctl start island-api island-admin-api
for port in 3001 3002; do curl --fail --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 "http://127.0.0.1:$port/api/health"; done
switch_link "$release/web" /var/www/island-web/current
switch_link "$release/admin" /var/www/island-admin/current
cmp /etc/island/island.env "$backup/island.env"
cmp /etc/island/island-admin.env "$backup/island-admin.env"
curl --fail --silent --show-error --resolve island.joyhouse.chat:443:127.0.0.1 https://island.joyhouse.chat/island | cmp - "$release/web/index.html"
curl --fail --silent --show-error --resolve joy-admin.joyhouse.chat:443:127.0.0.1 https://joy-admin.joyhouse.chat/ | cmp - "$release/admin/index.html"
echo "Activated $release_id. Backup: $backup"
