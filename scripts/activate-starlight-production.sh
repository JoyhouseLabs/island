#!/usr/bin/env bash
# Starlight play: one additive migration and two new synthetic voices. Credentials preserved.
set -euo pipefail
release_id=20261111-starlight-play-v1
release=/opt/island/releases/$release_id
previous=/opt/island/releases/20261108-ecology-collaboration-v1
exec 9>/var/lock/island-deploy.lock
flock -n 9
[[ $(readlink -f /opt/island/current) == "$previous" ]]
[[ $(readlink -f /var/www/island-web/current) == "$previous/web" ]]
[[ $(readlink -f /var/www/island-admin/current) == "$previous/admin" ]]
for file in apps/api/dist/main.js web/index.html admin/index.html RELEASE.json web/source/island-open-20261021.tar.gz; do test -s "$release/$file"; done
python3 - "$previous" "$release" <<'PYCOMPARE'
from pathlib import Path
import sys
old=Path(sys.argv[1])/'packages/database/migrations'
new=Path(sys.argv[2])/'packages/database/migrations'
a={p.name:p.read_bytes() for p in old.glob('*.sql') if not p.name.startswith('._')}
b={p.name:p.read_bytes() for p in new.glob('*.sql') if not p.name.startswith('._')}
assert len(a)==26 and len(b)==27
assert b.pop('0026_starlight_play.sql')
assert a==b
import json,hashlib
for root in [Path(sys.argv[1]),Path(sys.argv[2])]:
 manifest=json.loads((root/'RELEASE.json').read_text())
 for name,digest in manifest['files'].items():
  assert hashlib.sha256((root/name).read_bytes()).hexdigest()==digest,name
old=json.loads((Path(sys.argv[1])/'core-assets/manifest.json').read_text())['assets']
new=json.loads((Path(sys.argv[2])/'core-assets/manifest.json').read_text())['assets']
assert all(x in new for x in old)
assert len(new)==len(old)+2 and {'voice-umbreon','voice-pikachu'} <= {x['id'] for x in new}
PYCOMPARE
[[ $(runuser -u postgres -- psql -d island_prod -Atc 'SELECT count(*) FROM schema_migrations') == 41 ]]
diff -qr -x '._*' "$previous/core-assets" /var/lib/island/core-assets
[[ $(runuser -u postgres -- psql -d island_prod -Atc "SELECT count(*) FROM collaboration_tasks WHERE status='running'") == 0 ]]
backup=/var/backups/island/pre-$release_id-$(date -u +%Y%m%dT%H%M%SZ)
mkdir -m 700 "$backup"
umask 077
runuser -u postgres -- pg_dump -Fc island_prod > "$backup/database.dump"
runuser -u postgres -- pg_restore --list < "$backup/database.dump" > "$backup/database.list"
cp -p /etc/island/island.env /etc/island/island-admin.env "$backup/"
cp -p /etc/systemd/system/island-admin-api.service "$backup/"
cp -a /etc/nginx/conf.d "$backup/nginx-conf.d"
cp -a /var/lib/island/core-assets "$backup/core-assets"
readlink -f /opt/island/current > "$backup/previous-release"
readlink -f /var/www/island-web/current > "$backup/previous-web"
readlink -f /var/www/island-admin/current > "$backup/previous-admin"
umask 022
cp -an "$(cat "$backup/previous-web")/assets/." "$release/web/assets/"
cp -an "$(cat "$backup/previous-admin")/assets/." "$release/admin/assets/"
test ! -e "$release/data"
ln -s /var/lib/island "$release/data"
switch_link() { ln -s "$1" "$2.next-$release_id"; mv -Tf "$2.next-$release_id" "$2"; }
on_error() {
 trap - ERR
 # Once gameplay writes exist, retain the compatible API and require forward repair.
 local saved
 saved=$(runuser -u postgres -- psql -d island_prod -Atc 'SELECT count(*) FROM starlight_play' 2>/dev/null || echo 0)
 if [[ "$saved" != 0 ]]; then
  echo "Activation check failed after gameplay writes; new API retained. Forward repair required. Backup: $backup" >&2
  exit 1
 fi
 systemctl stop island-api island-admin-api || true
 cp -a "$backup/core-assets/." /var/lib/island/core-assets/
 cp -p "$backup/island-admin-api.service" /etc/systemd/system/island-admin-api.service
 switch_link "$(cat "$backup/previous-release")" /opt/island/current
 switch_link "$(cat "$backup/previous-web")" /var/www/island-web/current
 switch_link "$(cat "$backup/previous-admin")" /var/www/island-admin/current
 systemctl daemon-reload
 systemctl start island-api island-admin-api
 echo "Activation failed; previous code restored; any committed additive starlight schema is retained. No database restore was performed. Backup: $backup" >&2
 exit 1
}
trap on_error ERR
systemctl stop island-api island-admin-api
[[ $(runuser -u postgres -- psql -d island_prod -Atc 'SELECT count(*) FROM schema_migrations') == 41 ]]
(
 cd "$release"
 /opt/island/runtime/node-v22.23.3-linux-x64/bin/node --env-file=/etc/island/island.env scripts/migrate.mjs
)
[[ $(runuser -u postgres -- psql -d island_prod -Atc 'SELECT count(*) FROM schema_migrations') == 42 ]]
[[ $(runuser -u postgres -- psql -d island_prod -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('starlight_play','starlight_actions')") == 2 ]]
python3 - "$release" <<'PY'
from pathlib import Path
import sys
p=Path('/etc/systemd/system/island-admin-api.service')
p.write_text('\n'.join('WorkingDirectory='+sys.argv[1] if line.startswith('WorkingDirectory=') else line for line in p.read_text().splitlines())+'\n')
PY
# Existing assets must remain byte-identical. Publish new file before the manifest.
cp -p "$release/core-assets/voice-umbreon.wav" "$release/core-assets/voice-pikachu.wav" /var/lib/island/core-assets/
cp "$release/core-assets/manifest.json" /var/lib/island/core-assets/manifest.json.next
chmod 644 /var/lib/island/core-assets/voice-umbreon.wav /var/lib/island/core-assets/voice-pikachu.wav /var/lib/island/core-assets/manifest.json.next
mv -f /var/lib/island/core-assets/manifest.json.next /var/lib/island/core-assets/manifest.json
switch_link "$release" /opt/island/current
systemctl daemon-reload
systemctl start island-api island-admin-api
for port in 3001 3002; do curl --fail --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 "http://127.0.0.1:$port/api/health"; done
/opt/island/runtime/node-v22.23.3-linux-x64/bin/node --input-type=module -e '
for (const port of [3001,3002]) {
 const r=await fetch(`http://127.0.0.1:${port}/api/residents/chain`);
 const s=await r.json();
 if(r.status!==200||s.verification!=="verified"||s.deployment.chainId!==56||s.integration!=="contracts_only")throw Error("Chain verification failed");
 console.log(JSON.stringify({port,verification:s.verification,block:s.block}));
}'
switch_link "$release/web" /var/www/island-web/current
switch_link "$release/admin" /var/www/island-admin/current
cmp /etc/island/island.env "$backup/island.env"
cmp /etc/island/island-admin.env "$backup/island-admin.env"
curl --fail --silent --show-error --resolve island.joyhouse.chat:443:127.0.0.1 https://island.joyhouse.chat/island | cmp - "$release/web/index.html"
curl --fail --silent --show-error --resolve joy-admin.joyhouse.chat:443:127.0.0.1 https://joy-admin.joyhouse.chat/ | cmp - "$release/admin/index.html"
echo "Activated $release_id. Backup: $backup"
