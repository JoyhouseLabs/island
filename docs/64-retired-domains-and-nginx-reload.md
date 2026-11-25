# 停用 support.dorylus.chat 与 web.joyhouse.chat

2026-11-25 10:43（Asia/Shanghai），按用户要求把这两个域名下线。它们不属于 Island，但与 Island 同在服务器 `116.62.105.150`、共用同一个 Nginx，因此在此记录。Island 的站点配置、证书、环境文件和两个 API 服务均未改动，线上版本仍为 `20261111-story-workshop-v1`。

## 起因与调查

- 当日 certbot 定时续期整体失败，其中 `support.dorylus.chat`（证书有效期至 2026-12-22）报 `nginx restart failed`，`web.joyhouse.chat`（2026-11-12 已过期）报 `Some challenges have failed`。
- 两个域名的旧站点配置此前已停用，文件在 `/etc/nginx/conf.d/bak/`，Nginx 不加载该子目录：`support.access.log` 自 2026-06-12 起为空，`web.joyhouse.chat.conf` 的修改时间为 2026-08-15。
- 停用前两个域名仍解析到本机，请求落到默认站点 `app.joyhouse.chat`：返回默认证书（证书名不符）和默认站点页面。
- 当前生效配置里没有任何地方引用这两条证书，只有 `bak/` 中的旧文件引用。

## 变更

1. 新增 `/etc/nginx/conf.d/retired-domains.conf`：80 端口 `return 444`（直接断开连接），443 端口 `ssl_reject_handshake on`（拒绝握手，不需要证书）。文件名按字母序排在现有站点之后，不会成为默认站点。
2. 重载 Nginx，新 worker 于 10:43:24 启动；一个旧 worker 在等已有连接结束。
3. `certbot delete --cert-name <域名> -n` 删除两条证书，证书总数由 37 变为 35。

`bak/` 中的旧站点文件、`/var/www/joyhouse-web/app`、相关后端服务（`joyhouse-product-api` 等）均未改动。除上述三项外，对服务器的操作均为只读查询。

Nginx 目前不由 systemd 管理：`nginx.service` 为 failed，master 是 2026-10-21 手工启动的进程，`/run/nginx.pid` 为 0 字节。`nginx -s reload` 需要从该文件读取进程号，本次未使用它，而是在 `nginx -t` 通过后直接向 master 进程发送 HUP（与 `/etc/letsencrypt/renewal-hooks/deploy/factory-nginx-reload` 的做法相同）。docs/33 记录的 `nginx -s reload` 方式在当前状态下不适用，但本次没有实际执行它来确认报错。

## 验证

- 外部直连源站（绕过本机代理）：两个域名 HTTPS 握手被拒（TLS alert 112 `unrecognized name`），HTTP 连接被直接关闭（curl 52 `Empty reply from server`）。
- 其余 9 个在线域名（`app.joyhouse.chat`、`auth.joyhouse.chat`、`auth.dorylus.chat`、`cloud.joyhouse.chat`、`factory.joyhouse.chat`、`island.joyhouse.chat`、`joy-admin.joyhouse.chat`、`joyhouse.chat`、`operator.joyhouse.chat`）变更前后的首页状态码和跳转逐项一致。
- `https://island.joyhouse.chat/api/health` 返回 ok、43 条迁移，`/island`、`/stories` 为 200；`island-api`、`island-admin-api` 未重启，保持 active。
- `nginx -t` 通过；重载后主错误日志没有新记录；生效配置中已无对这两条证书的引用；在线域名「已加载证书」与「磁盘证书」的到期时间一致。
- 未做：真实浏览器访问（只用了 curl 和 openssl）；未运行 `certbot renew --dry-run`。

## 备份与回退

备份目录 `/var/backups/nginx-decommission-20261125T024325Z`（权限 700）：变更前的 `/etc/nginx/conf.d` 整个目录和 `nginx.conf`，以及两条证书的完整材料 `letsencrypt-<域名>.tgz`（含私钥，权限 600）。确认不需要回退后可删除这两个 tgz。

回退步骤（未演练）：

1. 删除 `/etc/nginx/conf.d/retired-domains.conf`，`nginx -t` 通过后向 master 进程发 HUP。
2. 需要证书时执行 `tar -C /etc/letsencrypt -xzf <备份目录>/letsencrypt-<域名>.tgz`。
3. 需要原站点时，把 `/etc/nginx/conf.d/bak/<域名>.conf` 移回 `/etc/nginx/conf.d/` 再重载；`web.joyhouse.chat` 的证书已过期，需先重新签发。

## 遗留事项（需用户决定）

1. **DNS 记录仍在**：两个域名仍解析到 `116.62.105.150`，现在访问会被直接拒绝。要彻底下线需在 DNS 控制台删除记录，本仓库无权限。
2. **其他服务仍引用 `web.joyhouse.chat`**：`/etc/joyhouse-product.env` 把它写成 market-radar、personal-improvement、career-growth、content-studio 四个应用的公开地址和允许来源；`/etc/joyhouse-cloud.env` 的 Market 允许来源和 OAuth 客户端配置、`/etc/joyhousebot/config.json` 的 CORS 来源也包含它。本次只读取了变量名和 URL 值，未修改这些文件，也未重启对应服务。抽查 `app.joyhouse.chat`、`joyhouse.chat`、`home.joyhouse.chat` 的 `/apps/market-radar/` 均为 404，没有找到这些应用的新入口。
3. **certbot 仍会报失败**：另有四条早已过期、站点同样在 `bak/` 的证书续期失败：`claw.joyhouse.chat`（2026-08-24 过期）、`joyhouselabs.cn`（07-26）、`smartjob.top`（09-24）、`train.dorylus.chat`（07-10）。本次按要求只处理两条，这四条未动。
4. **Island 证书续期后不会自动重载 Nginx**：`island.joyhouse.chat` 和 `joyhouse.chat` 使用 webroot 续期，目前只有 `factory.joyhouse.chat` 配了重载钩子。现有 Island 证书 2027-01-26 到期，约 2026-12-27 起会被续期，新证书要等 Nginx 重载后才生效。建议补一个与 factory 相同的部署钩子。
5. **Nginx 未纳入 systemd 管理**：即 docs/33 的遗留问题。恢复需要停掉手工进程再用 systemd 启动，同机所有站点会短暂中断，本次未做。
