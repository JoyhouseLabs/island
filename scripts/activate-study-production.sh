#!/usr/bin/env bash
set -Eeuo pipefail
release_id=20261130-study-v1
release=/opt/island/releases/$release_id
previous=/opt/island/releases/20261126-birds-v1
node=/opt/island/runtime/node-v22.23.3-linux-x64/bin/node
api_path=/opt/island/current
web_path=/var/www/island-web/current
admin_path=/var/www/island-admin/current
game_env=/etc/island/island.env
admin_env=/etc/island/island-admin.env
admin_unit=/etc/systemd/system/island-admin-api.service
exec 9>/var/lock/island-deploy.lock
flock -n 9

[[ $(readlink -f "$api_path") == "$previous" ]]
[[ $(readlink -f "$web_path") == "$previous/web" ]]
[[ $(readlink -f "$admin_path") == "$previous/admin" ]]
grep -qxF "WorkingDirectory=$previous" "$admin_unit"
diff -qr -x '._*' "$previous/core-assets" /var/lib/island/core-assets
diff -qr "$previous/core-assets" "$release/core-assets"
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
a, b = ({p.name: p.read_bytes() for p in (r / 'packages/database/migrations').glob('*.sql')}
        for r in (previous, release))
assert set(b) - set(a) == {'0031_study.sql'} and all(b.get(k) == v for k, v in a.items())
print(f"Verified {len(manifest['files'])} release files.")
PY

db_scalar() { runuser -u postgres -- psql -X -d island_prod -Atqc "$1"; }
[[ $(db_scalar 'SELECT count(*) FROM schema_migrations') == 46 ]]
backup=/var/backups/island/pre-$release_id-$(date -u +%Y%m%dT%H%M%SZ)
umask 077
mkdir "$backup"
runuser -u postgres -- pg_dump -Fc island_prod > "$backup/database.dump"
runuser -u postgres -- pg_restore --list < "$backup/database.dump" > "$backup/database.list"
test -s "$backup/database.list"
cp -p "$game_env" "$admin_env" "$admin_unit" "$backup/"
cp -a /etc/nginx/conf.d "$backup/nginx-conf.d"
cp -a /var/lib/island/core-assets "$backup/core-assets"
readlink -f "$api_path" > "$backup/previous-release"
readlink -f "$web_path" > "$backup/previous-web"
readlink -f "$admin_path" > "$backup/previous-admin"
umask 022
echo "Verified production backup at $backup"

cp -an "$previous/web/assets/." "$release/web/assets/"
cp -an "$previous/admin/assets/." "$release/admin/assets/"
ln -s /var/lib/island "$release/data"
(
  cd "$release"
  "$node" --env-file="$game_env" scripts/migrate.mjs
  "$node" --env-file="$game_env" scripts/publish-starter-study.mjs
)
[[ $(db_scalar 'SELECT count(*) FROM schema_migrations') == 47 ]]
[[ $(db_scalar "SELECT count(*) FROM study_themes WHERE status='published'") == 3 ]]
[[ $(db_scalar "SELECT sum(jsonb_array_length(definition->'questions')) FROM study_versions") == 18 ]]
[[ $(db_scalar "SELECT count(*) FROM collaboration_tasks WHERE status='running'") == 0 ]]

switch_link() { ln -s "$1" "$2.next-$release_id"; mv -Tf "$2.next-$release_id" "$2"; }
published=0
restore() {
  trap - ERR
  if (( published )); then
    echo "A public check failed. The new API is still running. Backup: $backup" >&2
    exit 1
  fi
  systemctl stop island-api island-admin-api || true
  cp -p "$backup/island.env" "$game_env"
  cp -p "$backup/island-admin.env" "$admin_env"
  cp -p "$backup/island-admin-api.service" "$admin_unit"
  switch_link "$previous" "$api_path"
  systemctl daemon-reload
  systemctl start island-api island-admin-api
  echo "Restored the previous release and configuration. Additive study data retained. Backup: $backup" >&2
  exit 1
}
trap restore ERR
systemctl stop island-api island-admin-api
python3 - "$game_env" "$admin_env" "$admin_unit" "$previous" "$release" <<'PY'
from pathlib import Path
import os
import stat
import sys

game, admin, unit = map(Path, sys.argv[1:4])
previous, release = map(os.fsencode, sys.argv[4:])

def replace(path, value):
    metadata = path.stat()
    tmp = path.with_suffix(path.suffix + '.study-next')
    with open(tmp, 'xb', opener=lambda name, flags: os.open(name, flags, 0o600)) as out:
        out.write(value)
    os.chown(tmp, metadata.st_uid, metadata.st_gid)
    tmp.chmod(stat.S_IMODE(metadata.st_mode))
    tmp.replace(path)

for path in (game, admin):
    data = path.read_bytes()
    assert data.endswith(b'\n') and not any(line.lstrip().startswith(b'STUDY_ENABLED=') for line in data.splitlines())
    replace(path, data + b'STUDY_ENABLED=true\n')
working_dir = b'WorkingDirectory=' + previous + b'\n'
data = unit.read_bytes()
assert data.count(working_dir) == 1
replace(unit, data.replace(working_dir, b'WorkingDirectory=' + release + b'\n'))
PY
switch_link "$release" "$api_path"
systemctl daemon-reload
systemctl start island-api island-admin-api
for port in 3001 3002; do
  curl -fsS --retry 10 --retry-connrefused --retry-delay 1 "http://127.0.0.1:$port/api/health"
  echo
done
"$node" --input-type=module <<'JS'
import assert from "node:assert/strict";
for (const port of [3001, 3002]) {
  const base = `http://127.0.0.1:${port}/api`;
  const health = await (await fetch(base + "/health")).json();
  const auth = await (await fetch(base + "/auth/config")).json();
  const { features } = await (await fetch(base + "/capabilities")).json();
  assert.equal(health.status, "ok");
  assert.equal(health.migrations, 47);
  assert.equal(auth.development, false);
  assert.equal(auth.joyhouse, true);
  assert.equal(features.study, true);
  if (port === 3001) {
    assert.equal(features.birds, true);
    assert.equal(features.society, true);
  }
}
JS
switch_link "$release/web" "$web_path"
published=1
switch_link "$release/admin" "$admin_path"
curl -fsS --resolve island.joyhouse.chat:443:127.0.0.1 https://island.joyhouse.chat/island | cmp - "$release/web/index.html"
curl -fsS --resolve joy-admin.joyhouse.chat:443:127.0.0.1 https://joy-admin.joyhouse.chat/ | cmp - "$release/admin/index.html"
echo "Activated $release_id. Backup: $backup"
