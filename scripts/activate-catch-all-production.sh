#!/usr/bin/env bash
# Activates the release that lets every resident of the main island be caught
# with a ball (five at most, and let go again), and that lets a child go
# straight on from one study question to the next. No migration, no
# environment change, no nginx change: the two APIs and the two sites move,
# and nothing else does. Before anything moves, every stored catch record is
# read with the new code: the new API upgrades records in place to a shape the
# previous API cannot read, so once it has served a page the API is not rolled
# back on its own.
set -Eeuo pipefail
release_id=20261203-catch-all-v1
release=/opt/island/releases/$release_id
previous=/opt/island/releases/20261202-email-login-v1
node=/opt/island/runtime/node-v22.23.3-linux-x64/bin/node
api_path=/opt/island/current
web_path=/var/www/island-web/current
admin_path=/var/www/island-admin/current
admin_unit=/etc/systemd/system/island-admin-api.service
game_env=/etc/island/island.env
admin_env=/etc/island/island-admin.env
exec 9>/var/lock/island-deploy.lock
flock -n 9

[[ $(readlink -f "$api_path") == "$previous" ]]
[[ $(readlink -f "$web_path") == "$previous/web" ]]
[[ $(readlink -f "$admin_path") == "$previous/admin" ]]
grep -qxF "WorkingDirectory=$previous" "$admin_unit"
# No migration in this release: the folder is as the running release has it.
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

# This release leaves the email sign-up switch as the two environment files
# have it; each API must answer exactly that. One of SMTP_URL and EMAIL_FROM
# without the other would keep an API from starting, so it is refused first.
switched_on() { if grep -qxE 'EMAIL_AUTH_ENABLED=true' "$1"; then echo true; else echo false; fi; }
mail_configured() { if grep -qE '^SMTP_URL=.+' "$1"; then echo true; else echo false; fi; }
for file in "$game_env" "$admin_env"; do
  [[ $(grep -cE '^(SMTP_URL|EMAIL_FROM)=' "$file") != 1 ]]
done
export EMAIL_GAME=$(switched_on "$game_env") EMAIL_ADMIN=$(switched_on "$admin_env")
export MAIL_GAME=$(mail_configured "$game_env") MAIL_ADMIN=$(mail_configured "$admin_env")

db_scalar() { runuser -u postgres -- psql -X -d island_prod -Atqc "$1"; }
[[ $(db_scalar 'SELECT count(*) FROM schema_migrations') == 48 ]]
[[ $(db_scalar "SELECT count(*) FROM schema_migrations WHERE name IN ('0031_study.sql','0032_email_auth.sql')") == 2 ]]
[[ $(db_scalar "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('email_accounts','email_tokens')") == 2 ]]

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

# Every catch record must be readable by the new API, and every one must come
# out in the new shape. Read-only; the records themselves go into the backup.
runuser -u postgres -- psql -X -d island_prod -Atqc "SELECT coalesce(json_agg(state), '[]') FROM bird_play" > "$backup/bird-play-records.json"
"$node" --input-type=module - "$release" "$backup/bird-play-records.json" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const [release, file] = process.argv.slice(2);
const { readBirdPlay } = await import(pathToFileURL(resolve(release, "apps/api/node_modules/@island/world-core/dist/index.js")).href);
const records = JSON.parse(readFileSync(file, "utf8"));
const writtenAs = {};
let caught = 0;
for (const record of records) {
  const before = String(record?.version);
  const state = readBirdPlay(record);
  assert.equal(state.version, 2);
  writtenAs[before] = (writtenAs[before] ?? 0) + 1;
  caught += state.caught.length;
}
console.log(`Catch records read with the new code: ${records.length} (written as ${JSON.stringify(writtenAs)}), ${caught} animals caught among them.`);
JS

cp -an "$previous/web/assets/." "$release/web/assets/"
cp -an "$previous/admin/assets/." "$release/admin/assets/"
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
next_unit = unit.with_suffix('.service.catch-next')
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
// file says; what it says about study must be on; and the study routes must
// take nobody who is not signed in — a question asked for is for owners.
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
  // The change of this release is in what /study/offer answers somebody
  // signed in, which only the owner's own account can show. What can be told
  // without an account: the route is there, and refuses nobody's session.
  for (const body of [
    { animalId: "island-giraffe", species: "giraffe", intent: "practice" },
    { animalId: "island-giraffe", species: "giraffe" },
  ]) {
    const asked = await fetch(base + "/study/offer", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify(body),
    });
    assert.equal(asked.status, 401, "an anonymous ask for a question is refused");
    assert.match(asked.headers.get("cache-control") ?? "", /no-store/);
  }
  // An address nobody has registered: refused where it is on, not found where it is off.
  const probe = await fetch(base + "/auth/email/login", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email: `nobody-${Date.now()}@example.invalid`, password: "not a password anyone set" }),
  });
  assert.equal(probe.status, on === "true" ? 401 : 404);
  if (port === 3001) {
    for (const flag of ["birds", "society", "learning"]) assert.equal(features[flag], true);
    // Catching is on in the game alone, and its record is for the owner: an
    // island nobody may read is "not here", and nothing of it is ever cached.
    const birds = await fetch(base + "/birds/0f1e2d3c-4b5a-4968-8777-66554433aabb");
    assert.equal(birds.status, 404);
    assert.match(birds.headers.get("cache-control") ?? "", /no-store/);
  } else {
    // The console's API does not carry the game's catching switch.
    assert.equal(features.birds, false);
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
