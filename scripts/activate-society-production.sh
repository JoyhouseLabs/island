#!/usr/bin/env bash
# Animal society and the Leafeon companion: two additive tables, the owner's
# pause switch switched on, and one new core voice. API before the feed.
set -euo pipefail
release_id=20261125-society-v1
release=/opt/island/releases/$release_id
previous=/opt/island/releases/20261111-story-workshop-v1
node=/opt/island/runtime/node-v22.23.3-linux-x64/bin/node
exec 9>/var/lock/island-deploy.lock
flock -n 9
[[ $(readlink -f /opt/island/current) == "$previous" ]]
[[ $(readlink -f /var/www/island-web/current) == "$previous/web" ]]
[[ $(readlink -f /var/www/island-admin/current) == "$previous/admin" ]]
[[ $(grep -E '^WorkingDirectory=' /etc/systemd/system/island-admin-api.service) == "WorkingDirectory=$previous" ]]
for file in apps/api/dist/main.js apps/api/dist/society.js web/index.html admin/index.html RELEASE.json web/source/island-open-20261021.tar.gz scripts/migrate.mjs core-assets/voice-leafeon.wav core-assets/manifest.json packages/database/migrations/0028_society_discussions.sql packages/database/migrations/0029_society_settings.sql; do test -s "$release/$file"; done
python3 - "$previous" "$release" <<'PYCOMPARE'
from pathlib import Path
import sys
old=Path(sys.argv[1])/'packages/database/migrations'
new=Path(sys.argv[2])/'packages/database/migrations'
a={p.name:p.read_bytes() for p in old.glob('*.sql') if not p.name.startswith('._')}
b={p.name:p.read_bytes() for p in new.glob('*.sql') if not p.name.startswith('._')}
assert len(a)==28 and len(b)==30 and all(b.get(k)==v for k,v in a.items())
assert set(b)-set(a)=={'0028_society_discussions.sql','0029_society_settings.sql'}
import json,hashlib
for root in [Path(sys.argv[1]),Path(sys.argv[2])]:
 manifest=json.loads((root/'RELEASE.json').read_text())
 for name,digest in manifest['files'].items():
  assert hashlib.sha256((root/name).read_bytes()).hexdigest()==digest,name
old=json.loads((Path(sys.argv[1])/'core-assets/manifest.json').read_text())['assets']
new=json.loads((Path(sys.argv[2])/'core-assets/manifest.json').read_text())['assets']
assert all(x in new for x in old)
assert len(new)==len(old)+1 and any(x['id']=='voice-leafeon' for x in new)
PYCOMPARE
[[ $(runuser -u postgres -- psql -d island_prod -Atc 'SELECT count(*) FROM schema_migrations') == 43 ]]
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
publication_started=0
on_error() {
 trap - ERR
 # Keep the new API if new browser bundles are already published; repair forward.
 if [[ "$publication_started" == 1 ]]; then
  echo "Post-publication check failed; new API retained for forward repair. Backup: $backup" >&2
  exit 1
 fi
 systemctl stop island-api island-admin-api || true
 cp -p "$backup/island.env" /etc/island/island.env
 cp -a "$backup/core-assets/." /var/lib/island/core-assets/
 cp -p "$backup/island-admin-api.service" /etc/systemd/system/island-admin-api.service
 switch_link "$(cat "$backup/previous-release")" /opt/island/current
 switch_link "$(cat "$backup/previous-web")" /var/www/island-web/current
 switch_link "$(cat "$backup/previous-admin")" /var/www/island-admin/current
 systemctl daemon-reload
 systemctl start island-api island-admin-api
 echo "Activation failed; previous code, settings and assets restored; the two new tables are retained. No database restore was performed. Backup: $backup" >&2
 exit 1
}
trap on_error ERR
systemctl stop island-api island-admin-api
[[ $(runuser -u postgres -- psql -d island_prod -Atc 'SELECT count(*) FROM schema_migrations') == 43 ]]
# The society ships dark: switch it on for the game API only. The admin API
# lists discussions without the switch. Nothing else in the file changes.
python3 - <<'PY'
from pathlib import Path
import os
p=Path('/etc/island/island.env')
lines=p.read_text().splitlines()
keep=[line for line in lines if line.split('=',1)[0].strip()!='SOCIETY_ENABLED']
tmp=p.with_name('island.env.next')
with open(tmp,'w',opener=lambda path,flags:os.open(path,flags,0o600)) as f:
 f.write('\n'.join(keep+['SOCIETY_ENABLED=true'])+'\n')
os.replace(tmp,p)
PY
(
 cd "$release"
 "$node" --env-file=/etc/island/island.env scripts/migrate.mjs
)
[[ $(runuser -u postgres -- psql -d island_prod -Atc 'SELECT count(*) FROM schema_migrations') == 45 ]]
[[ $(runuser -u postgres -- psql -d island_prod -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('society_discussions','society_settings')") == 2 ]]
python3 - "$release" <<'PY'
from pathlib import Path
import sys
p=Path('/etc/systemd/system/island-admin-api.service')
p.write_text('\n'.join('WorkingDirectory='+sys.argv[1] if line.startswith('WorkingDirectory=') else line for line in p.read_text().splitlines())+'\n')
PY
# Existing assets must remain byte-identical. Publish the new voice before the manifest.
cp -p "$release/core-assets/voice-leafeon.wav" /var/lib/island/core-assets/
cp "$release/core-assets/manifest.json" /var/lib/island/core-assets/manifest.json.next
chmod 644 /var/lib/island/core-assets/voice-leafeon.wav /var/lib/island/core-assets/manifest.json.next
mv -f /var/lib/island/core-assets/manifest.json.next /var/lib/island/core-assets/manifest.json
switch_link "$release" /opt/island/current
systemctl daemon-reload
systemctl start island-api island-admin-api
for port in 3001 3002; do curl --fail --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 "http://127.0.0.1:$port/api/health"; done
curl --fail --silent --show-error http://127.0.0.1:3001/api/capabilities | grep -q '"society":true'
"$node" --input-type=module -e '
for (const port of [3001,3002]) {
 const r=await fetch(`http://127.0.0.1:${port}/api/residents/chain`);
 const s=await r.json();
 if(r.status!==200||s.verification!=="verified"||s.deployment.chainId!==56||s.integration!=="contracts_only")throw Error("Chain verification failed");
 console.log(JSON.stringify({port,verification:s.verification,block:s.block}));
}'
publication_started=1
switch_link "$release/web" /var/www/island-web/current
switch_link "$release/admin" /var/www/island-admin/current
# The one intended change to the game environment, and nothing else.
grep -qx 'SOCIETY_ENABLED=true' /etc/island/island.env
diff <(grep -v '^SOCIETY_ENABLED=' /etc/island/island.env) "$backup/island.env"
cmp /etc/island/island-admin.env "$backup/island-admin.env"
curl --fail --silent --show-error --resolve island.joyhouse.chat:443:127.0.0.1 https://island.joyhouse.chat/island | cmp - "$release/web/index.html"
curl --fail --silent --show-error --resolve joy-admin.joyhouse.chat:443:127.0.0.1 https://joy-admin.joyhouse.chat/ | cmp - "$release/admin/index.html"
echo "Activated $release_id. Backup: $backup"
