#!/usr/bin/env bash
# Upload immutable release directory, back up the active configuration, then switch.
set -euo pipefail
project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
deploy_host="${1:?Usage: scripts/deploy-website.sh user@host}"
release_id="$(date -u +%Y%m%dT%H%M%SZ)-${RANDOM}"
release_dir="/var/www/joyhouse-website/releases/$release_id"
node --check "$project_root/apps/website/site.js"
for asset in index.html styles.css site.js 404.html assets/island.png assets/garden.png assets/library.png assets/beach.png; do
  test -s "$project_root/apps/website/$asset"
done
ssh -o BatchMode=yes "$deploy_host" "mkdir -p '$release_dir'"
rsync -a --exclude README.md "$project_root/apps/website/" "$deploy_host:$release_dir/"
scp "$project_root/infra/nginx/joyhouse.chat.conf" "$deploy_host:$release_dir/nginx.conf.staged"
ssh -o BatchMode=yes "$deploy_host" bash -s -- "$release_id" <<'REMOTE'
set -euo pipefail
release_id="$1"
base=/var/www/joyhouse-website
config=/etc/nginx/conf.d/joyhouse.chat.conf
backup="/var/backups/joyhouse-website/$release_id"
mkdir -p "$backup"
cp -a "$config" "$backup/joyhouse.chat.conf"
readlink "$base/current" > "$backup/previous-release" || true
rollback() {
  cp -a "$backup/joyhouse.chat.conf" "$config"
  if [ -s "$backup/previous-release" ]; then
    ln -s "$(cat "$backup/previous-release")" "$base/rollback-$release_id"
    mv -Tf "$base/rollback-$release_id" "$base/current"
  fi
  nginx -t && nginx -s reload
}
trap 'rollback' ERR
# Keep infrastructure config outside the public document root.
mv "$base/releases/$release_id/nginx.conf.staged" "$backup/new.conf"
cp "$backup/new.conf" "$config"
ln -s "$base/releases/$release_id" "$base/next-$release_id"
mv -Tf "$base/next-$release_id" "$base/current"
nginx -t
nginx -s reload
curl --fail --silent --show-error --resolve joyhouse.chat:443:127.0.0.1 https://joyhouse.chat/ -o "$backup/served-index.html"
cmp "$base/current/index.html" "$backup/served-index.html"
trap - ERR
printf 'Published release: %s\nBackup: %s\n' "$base/releases/$release_id" "$backup"
REMOTE
