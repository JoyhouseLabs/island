#!/usr/bin/env bash
set -Eeuo pipefail
release_id=20261201-experience-v1
release=/opt/island/releases/$release_id
previous=/opt/island/releases/20261130-study-v1
node=/opt/island/runtime/node-v22.23.3-linux-x64/bin/node
api_path=/opt/island/current
web_path=/var/www/island-web/current
admin_path=/var/www/island-admin/current
admin_unit=/etc/systemd/system/island-admin-api.service
config=/etc/island
exec 9>/var/lock/island-deploy.lock
flock -n 9

[[ $(readlink -f "$api_path") == "$previous" ]]
[[ $(readlink -f "$web_path") == "$previous/web" ]]
[[ $(readlink -f "$admin_path") == "$previous/admin" ]]
grep -qxF "WorkingDirectory=$previous" "$admin_unit"
diff -qr "$previous/packages/database/migrations" "$release/packages/database/migrations"
diff -qr "$previous/core-assets" "$release/core-assets"
diff -qr -x '._*' "$previous/core-assets" /var/lib/island/core-assets
python3 - "$release" "$previous" <<'PY'
import hashlib
import json
import sys
from pathlib import Path

release, previous = map(Path, sys.argv[1:])
manifest = json.loads((release / 'RELEASE.json').read_text())
assert manifest['release'] == release.name and manifest['baseline'] == previous.name
for name, expected in manifest['files'].items():
    assert hashlib.sha256((release / name).read_bytes()).hexdigest() == expected, name
print(f"Verified {len(manifest['files'])} release files.")
PY

db_scalar() { runuser -u postgres -- psql -X -d island_prod -Atqc "$1"; }
[[ $(db_scalar 'SELECT count(*) FROM schema_migrations') == 47 ]]
[[ $(db_scalar "SELECT count(*) FROM schema_migrations WHERE name IN ('0023_creations.sql','0031_study.sql')") == 2 ]]
[[ $(db_scalar "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('creation_definitions','creation_versions','creation_save_requests')") == 3 ]]

backup=/var/backups/island/pre-$release_id-$(date -u +%Y%m%dT%H%M%SZ)
umask 077
mkdir "$backup"
runuser -u postgres -- pg_dump -Fc island_prod > "$backup/database.dump"
runuser -u postgres -- pg_restore --list < "$backup/database.dump" > "$backup/database.list"
test -s "$backup/database.list"
cp -p "$config/island.env" "$config/island-admin.env" "$admin_unit" "$backup/"
cp -a /etc/nginx/conf.d "$backup/nginx-conf.d"
cp -a /var/lib/island/core-assets "$backup/core-assets"
readlink -f "$api_path" > "$backup/previous-release"
readlink -f "$web_path" > "$backup/previous-web"
readlink -f "$admin_path" > "$backup/previous-admin"
umask 022
echo "Verified production backup at $backup"

cp -a --update=none "$previous/web/assets/." "$release/web/assets/"
cp -a --update=none "$previous/admin/assets/." "$release/admin/assets/"
if [[ -L "$release/data" ]]; then
  [[ $(readlink -f "$release/data") == /var/lib/island ]]
else
  ln -s /var/lib/island "$release/data"
fi
[[ $(db_scalar "SELECT count(*) FROM collaboration_tasks WHERE status='running'") == 0 ]]

switch_link() { ln -s "$1" "$2.next-$release_id"; mv -Tf "$2.next-$release_id" "$2"; }
published=0
restore() {
  trap - ERR
  if (( published )); then
    echo "A web check failed. The new API is still active. Backup: $backup" >&2
    exit 1
  fi
  systemctl stop island-api island-admin-api || true
  cp -p "$backup/island-admin-api.service" "$admin_unit"
  switch_link "$previous" "$api_path"
  systemctl daemon-reload
  systemctl start island-api island-admin-api
  echo "Restored the previous API and unit. Backup: $backup" >&2
  exit 1
}
trap restore ERR
systemctl stop island-api island-admin-api
python3 - "$admin_unit" "$previous" "$release" <<'PY'
import os
import stat
import sys
from pathlib import Path

unit = Path(sys.argv[1])
metadata = unit.stat()
previous, release = map(os.fsencode, sys.argv[2:])
line = b'WorkingDirectory=' + previous + b'\n'
data = unit.read_bytes()
assert data.count(line) == 1
next_unit = unit.with_suffix('.service.experience-next')
with open(next_unit, 'xb', opener=lambda filename, flags: os.open(filename, flags, 0o600)) as out:
    out.write(data.replace(line, b'WorkingDirectory=' + release + b'\n'))
os.chown(next_unit, metadata.st_uid, metadata.st_gid)
next_unit.chmod(stat.S_IMODE(metadata.st_mode))
next_unit.replace(unit)
PY
switch_link "$release" "$api_path"
systemctl daemon-reload
systemctl start island-api island-admin-api
for port in 3001 3002; do
  curl -fsS --retry 10 --retry-connrefused --retry-delay 1 "http://127.0.0.1:$port/api/health"
  echo
done
for service in island-api island-admin-api; do
  pid=$(systemctl show --property MainPID --value "$service")
  [[ $(readlink -f "/proc/$pid/cwd") == "$release" ]]
done
"$node" --input-type=module <<'JS'
import assert from "node:assert/strict";
for (const port of [3001, 3002]) {
  const base = `http://127.0.0.1:${port}/api`;
  const health = await (await fetch(base + "/health")).json();
  const auth = await (await fetch(base + "/auth/config")).json();
  const { features } = await (await fetch(base + "/capabilities")).json();
  const { status, headers } = await fetch(base + "/creations");
  assert.equal(health.status, "ok");
  assert.equal(health.migrations, 47);
  assert.equal(auth.development, false);
  assert.equal(auth.joyhouse, true);
  assert.equal(features.study, true);
  assert.equal(status, 401);
  assert.match(headers.get("cache-control") ?? "", /no-store/);
  if (port === 3001) {
    for (const flag of ["birds", "society", "learning"]) assert.equal(features[flag], true);
  }
}
JS
cmp "$config/island.env" "$backup/island.env"
cmp "$config/island-admin.env" "$backup/island-admin.env"
switch_link "$release/web" "$web_path"
published=1
switch_link "$release/admin" "$admin_path"
curl -fsS --resolve island.joyhouse.chat:443:127.0.0.1 https://island.joyhouse.chat/island | cmp - "$release/web/index.html"
curl -fsS --resolve joy-admin.joyhouse.chat:443:127.0.0.1 https://joy-admin.joyhouse.chat/ | cmp - "$release/admin/index.html"
printf 'Activated %s at %s. Backup: %s\n' "$release_id" "$(date -u +%FT%TZ)" "$backup"
