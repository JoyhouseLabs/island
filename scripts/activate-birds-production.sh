#!/usr/bin/env bash
# Wild birds and balls, the WeChat desktop quick-login page and the Leafeon
# fix: two additive tables, the birds switch switched on, and two new core
# voices. The API goes first and must prove that both login entries answer
# before any page that points at them is published.
set -euo pipefail
release_id=20261126-birds-v1
release=/opt/island/releases/$release_id
previous=/opt/island/releases/20261125-society-v1
node=/opt/island/runtime/node-v22.23.3-linux-x64/bin/node
exec 9>/var/lock/island-deploy.lock
flock -n 9
[[ $(readlink -f /opt/island/current) == "$previous" ]]
[[ $(readlink -f /var/www/island-web/current) == "$previous/web" ]]
[[ $(readlink -f /var/www/island-admin/current) == "$previous/admin" ]]
[[ $(grep -E '^WorkingDirectory=' /etc/systemd/system/island-admin-api.service) == "WorkingDirectory=$previous" ]]
for file in apps/api/dist/main.js apps/api/dist/bird-play.js apps/api/dist/joyhouse-auth.js apps/api/dist/wechat-login-page.js web/index.html admin/index.html RELEASE.json web/source/island-open-20261021.tar.gz scripts/migrate.mjs core-assets/voice-zapdos.wav core-assets/voice-zapfist.wav core-assets/manifest.json packages/database/migrations/0030_bird_play.sql; do test -s "$release/$file"; done
python3 - "$previous" "$release" <<'PYCOMPARE'
from pathlib import Path
import sys
old=Path(sys.argv[1])/'packages/database/migrations'
new=Path(sys.argv[2])/'packages/database/migrations'
a={p.name:p.read_bytes() for p in old.glob('*.sql') if not p.name.startswith('._')}
b={p.name:p.read_bytes() for p in new.glob('*.sql') if not p.name.startswith('._')}
assert len(a)==30 and len(b)==31 and all(b.get(k)==v for k,v in a.items())
assert set(b)-set(a)=={'0030_bird_play.sql'}
import json,hashlib
for root in [Path(sys.argv[1]),Path(sys.argv[2])]:
 manifest=json.loads((root/'RELEASE.json').read_text())
 for name,digest in manifest['files'].items():
  assert hashlib.sha256((root/name).read_bytes()).hexdigest()==digest,name
old=json.loads((Path(sys.argv[1])/'core-assets/manifest.json').read_text())['assets']
new=json.loads((Path(sys.argv[2])/'core-assets/manifest.json').read_text())['assets']
assert all(x in new for x in old)
assert len(new)==len(old)+2 and {'voice-zapdos','voice-zapfist'}<={x['id'] for x in new}
PYCOMPARE
[[ $(runuser -u postgres -- psql -d island_prod -Atc 'SELECT count(*) FROM schema_migrations') == 45 ]]
diff -qr -x '._*' "$previous/core-assets" /var/lib/island/core-assets
[[ $(runuser -u postgres -- psql -d island_prod -Atc "SELECT count(*) FROM collaboration_tasks WHERE status='running'") == 0 ]]
# The gateway the scan entry redirects to; read from the environment, never printed.
gateway=$(grep -E '^JOYHOUSE_AUTH_ORIGIN=' /etc/island/island.env | tail -1 | cut -d= -f2-)
gateway=${gateway:-https://auth.joyhouse.chat}
gateway=${gateway%/}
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
[[ $(runuser -u postgres -- psql -d island_prod -Atc 'SELECT count(*) FROM schema_migrations') == 45 ]]
# The birds ship dark: switch them on for the game API only. The admin API
# does not read the switch. Nothing else in the file changes.
python3 - <<'PY'
from pathlib import Path
import os
p=Path('/etc/island/island.env')
lines=p.read_text().splitlines()
keep=[line for line in lines if line.split('=',1)[0].strip()!='BIRDS_ENABLED']
tmp=p.with_name('island.env.next')
with open(tmp,'w',opener=lambda path,flags:os.open(path,flags,0o600)) as f:
 f.write('\n'.join(keep+['BIRDS_ENABLED=true'])+'\n')
os.replace(tmp,p)
PY
(
 cd "$release"
 "$node" --env-file=/etc/island/island.env scripts/migrate.mjs
)
[[ $(runuser -u postgres -- psql -d island_prod -Atc 'SELECT count(*) FROM schema_migrations') == 46 ]]
[[ $(runuser -u postgres -- psql -d island_prod -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('bird_play','bird_actions')") == 2 ]]
python3 - "$release" <<'PY'
from pathlib import Path
import sys
p=Path('/etc/systemd/system/island-admin-api.service')
p.write_text('\n'.join('WorkingDirectory='+sys.argv[1] if line.startswith('WorkingDirectory=') else line for line in p.read_text().splitlines())+'\n')
PY
# Existing assets must remain byte-identical. Publish the new voices before the manifest.
cp -p "$release/core-assets/voice-zapdos.wav" "$release/core-assets/voice-zapfist.wav" /var/lib/island/core-assets/
cp "$release/core-assets/manifest.json" /var/lib/island/core-assets/manifest.json.next
chmod 644 /var/lib/island/core-assets/voice-zapdos.wav /var/lib/island/core-assets/voice-zapfist.wav /var/lib/island/core-assets/manifest.json.next
mv -f /var/lib/island/core-assets/manifest.json.next /var/lib/island/core-assets/manifest.json
switch_link "$release" /opt/island/current
systemctl daemon-reload
systemctl start island-api island-admin-api
for port in 3001 3002; do curl --fail --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 "http://127.0.0.1:$port/api/health"; done
curl --fail --silent --show-error http://127.0.0.1:3001/api/capabilities | grep -q '"birds":true'
curl --fail --silent --show-error http://127.0.0.1:3001/api/capabilities | grep -q '"society":true'
"$node" --input-type=module -e '
for (const port of [3001,3002]) {
 const r=await fetch(`http://127.0.0.1:${port}/api/residents/chain`);
 const s=await r.json();
 if(r.status!==200||s.verification!=="verified"||s.deployment.chainId!==56||s.integration!=="contracts_only")throw Error("Chain verification failed");
 console.log(JSON.stringify({port,verification:s.verification,block:s.block}));
}'
# Login gate. Desktop browsers now land on the island's own page, which embeds
# WeChat's official widget; the full-page scan entry stays as the fallback and
# for pages published before this release. Both APIs serve both entries, and
# every one of them must answer before any page that points at them is live.
# Each attempt only opens a login transaction; nothing is signed in.
for port in 3001 3002; do
 desktop=''
 # A hiccup upstream is worth a few tries; a page that never answers is not.
 for attempt in 1 2 3; do
  if page=$(curl --fail --silent --output /dev/stdout --write-out '%{http_code}' "http://127.0.0.1:$port/api/auth/joyhouse/start?mode=desktop" 2>/dev/null) && [[ "${page: -3}" == "200" ]]; then
   desktop=${page%???}
   break
  fi
  sleep 2
 done
 [[ -n "$desktop" ]]
 grep -qF '<iframe title="微信扫码与桌面快捷登录" src="https://open.weixin.qq.com/connect/qrconnect?' <<<"$desktop"
 grep -qF 'href="https://open.weixin.qq.com/connect/qrconnect?' <<<"$desktop"
 grep -qF '打开微信官方登录页' <<<"$desktop"
 scan=$(curl --silent --show-error --output /dev/null --write-out '%{http_code} %{redirect_url}' "http://127.0.0.1:$port/api/auth/joyhouse/start?mode=scan")
 [[ "$scan" == "302 $gateway/oauth/authorize?"* ]]
done
publication_started=1
switch_link "$release/web" /var/www/island-web/current
switch_link "$release/admin" /var/www/island-admin/current
# The one intended change to the game environment, and nothing else.
grep -qx 'BIRDS_ENABLED=true' /etc/island/island.env
diff <(grep -v '^BIRDS_ENABLED=' /etc/island/island.env) "$backup/island.env"
cmp /etc/island/island-admin.env "$backup/island-admin.env"
curl --fail --silent --show-error --resolve island.joyhouse.chat:443:127.0.0.1 https://island.joyhouse.chat/island | cmp - "$release/web/index.html"
curl --fail --silent --show-error --resolve joy-admin.joyhouse.chat:443:127.0.0.1 https://joy-admin.joyhouse.chat/ | cmp - "$release/admin/index.html"
echo "Activated $release_id. Backup: $backup"
