#!/usr/bin/env bash
set -Eeuo pipefail
release_id=20261202-email-login-v1
release=/opt/island/releases/$release_id
previous=/opt/island/releases/20261201-experience-v1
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
# One migration more than the running release, and nothing else changed under it.
[[ $(diff -rq "$previous/packages/database/migrations" "$release/packages/database/migrations") == "Only in $release/packages/database/migrations: 0032_email_auth.sql" ]]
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

# Email sign-up comes on with the environment, not with this release: whatever
# the two files say at this moment is what the two APIs will answer. One of
# SMTP_URL and EMAIL_FROM without the other would keep an API from starting,
# so it is refused before anything is touched.
switched_on() { if grep -qxE 'EMAIL_AUTH_ENABLED=true' "$1"; then echo true; else echo false; fi; }
mail_configured() { if grep -qE '^SMTP_URL=.+' "$1"; then echo true; else echo false; fi; }
for file in "$game_env" "$admin_env"; do
  [[ $(grep -cE '^(SMTP_URL|EMAIL_FROM)=' "$file") != 1 ]]
done
export EMAIL_GAME=$(switched_on "$game_env") EMAIL_ADMIN=$(switched_on "$admin_env")
export MAIL_GAME=$(mail_configured "$game_env") MAIL_ADMIN=$(mail_configured "$admin_env")

db_scalar() { runuser -u postgres -- psql -X -d island_prod -Atqc "$1"; }
[[ $(db_scalar 'SELECT count(*) FROM schema_migrations') == 47 ]]
[[ $(db_scalar "SELECT count(*) FROM schema_migrations WHERE name='0031_study.sql'") == 1 ]]
[[ $(db_scalar "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('email_accounts','email_tokens')") == 0 ]]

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
if [[ -L "$release/data" ]]; then
  [[ $(readlink -f "$release/data") == /var/lib/island ]]
else
  ln -s /var/lib/island "$release/data"
fi
# Two new tables for accounts nobody has yet: the running APIs do not know
# they exist, so this is run before they are stopped rather than after.
(
  cd "$release"
  "$node" --env-file="$game_env" scripts/migrate.mjs
)
[[ $(db_scalar 'SELECT count(*) FROM schema_migrations') == 48 ]]
[[ $(db_scalar "SELECT count(*) FROM schema_migrations WHERE name='0032_email_auth.sql'") == 1 ]]
[[ $(db_scalar "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('email_accounts','email_tokens')") == 2 ]]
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
  echo "Restored the previous API and unit. The two new tables stay; the previous release does not read them. Backup: $backup" >&2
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
next_unit = unit.with_suffix('.service.email-next')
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
// What each API says about email sign-up must be exactly what its environment
// file says; and a sign-in that cannot succeed must be refused, and write nothing.
const sites = [
  [3001, process.env.EMAIL_GAME, process.env.MAIL_GAME, "https://island.joyhouse.chat"],
  [3002, process.env.EMAIL_ADMIN, process.env.MAIL_ADMIN, "https://joy-admin.joyhouse.chat"],
];
for (const [port, on, mail, origin] of sites) {
  const base = `http://127.0.0.1:${port}/api`;
  const health = await (await fetch(base + "/health")).json();
  const auth = await (await fetch(base + "/auth/config")).json();
  const { features } = await (await fetch(base + "/capabilities")).json();
  const { status, headers } = await fetch(base + "/creations");
  assert.equal(health.status, "ok");
  assert.equal(health.migrations, 48);
  assert.equal(auth.development, false);
  assert.equal(auth.joyhouse, true);
  assert.equal(String(auth.email), on);
  assert.equal(String(auth.emailReset), on === "true" ? mail : "false");
  assert.equal(features.study, true);
  assert.equal(status, 401);
  assert.match(headers.get("cache-control") ?? "", /no-store/);
  // An address nobody has registered: refused where it is on, not found where it is off.
  const probe = await fetch(base + "/auth/email/login", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email: `nobody-${Date.now()}@example.invalid`, password: "not a password anyone set" }),
  });
  assert.equal(probe.status, on === "true" ? 401 : 404);
  if (on === "true") assert.equal((await probe.json()).error.code, "INVALID_CREDENTIALS");
  if (port === 3001) {
    for (const flag of ["birds", "society", "learning"]) assert.equal(features[flag], true);
  }
}
JS
cmp "$game_env" "$backup/island.env"
cmp "$admin_env" "$backup/island-admin.env"
switch_link "$release/web" "$web_path"
published=1
switch_link "$release/admin" "$admin_path"
curl -fsS --resolve island.joyhouse.chat:443:127.0.0.1 https://island.joyhouse.chat/island | cmp - "$release/web/index.html"
curl -fsS --resolve joy-admin.joyhouse.chat:443:127.0.0.1 https://joy-admin.joyhouse.chat/ | cmp - "$release/admin/index.html"
printf 'Activated %s at %s. Email sign-up: game %s, console %s. Backup: %s\n' "$release_id" "$(date -u +%FT%TZ)" "$EMAIL_GAME" "$EMAIL_ADMIN" "$backup"
