# 岛屿迁移至 island.joyhouse.chat 记录

2026-10-28（北京时间），按用户要求把游戏入口从 `app.joyhouse.chat` 迁到 `island.joyhouse.chat`，`app.joyhouse.chat` 腾给其它业务。生产版本仍为 `20261027-main-classic-v1`，本次为域名层变更，未发新代码。

## DNS 与 CDN 现状

`island.joyhouse.chat` 公网解析指向阿里云 CDN（本机与 AliDNS 视图略有差异，含 CDN 边缘与源站 IP），CDN 以 SNI/HTTP 透传回源 `116.62.105.150`。迁移前后实测：CDN 路径与直连源站路径的 HTTPS、API、WebSocket 均正常。

## 服务器变更（备份：`/var/backups/island/domain-migration-20261028T154101Z`）

- 新增 `/etc/nginx/conf.d/island.joyhouse.chat.conf`：自包含限流区与 upgrade map（不依赖其他 conf），`/api/` 反代 `127.0.0.1:3001`（含 WebSocket、48 MiB 导入例外），SPA 静态与 SPA 回退，与 app 配置同构。
- Certbot 签发 `island.joyhouse.chat` 证书（webroot 经 CDN 回源验证通过；vhost 保留 acme 路径供续期）。
- `/etc/island/island.env`：`PUBLIC_ORIGIN=https://island.joyhouse.chat`，新增 `EXTRA_ORIGINS=https://app.joyhouse.chat`（过渡期 app 域名上的已打开页面仍可写操作；app 改作他用途时可删除该行）。支付 `notifyUrl` 与 OAuth `redirect_uri` 随 `PUBLIC_ORIGIN` 派生为新域名。
- 中央授权网关（joyhouse-cloud，18810）`JOYHOUSE_OAUTH_CLIENTS_JSON` 的 `joyhouse-island-web` 客户端加入 `https://island.joyhouse.chat/api/auth/joyhouse/callback`，保留 app 回调作过渡；微信平台登记不受影响（业务 origin 与微信回调域名解耦，见 docs/08）。
- 重启 `joyhouse-cloud`、`island-api`（均 active）；`nginx -s reload`。
- app.joyhouse.chat 的 vhost、证书与 CDN 配置未改动，源站直连仍可完整服务。

## 验证

- 直连源站（`--resolve` 指向 116.62.105.150）与 CDN 路径：`/api/health` 200、入口 HTML 与发行包 `index-OwVj-427.js` 一致、`voice-vaporeon` 素材 200。
- Origin 校验：island Origin 写请求 401（放行至登录）、app Origin 401（EXTRA_ORIGINS 生效）、陌生 Origin 403。
- OAuth：`/api/auth/joyhouse/start` 经 island 域名发起 → 网关 `/oauth/authorize` 接受 island `redirect_uri` 并 307 进入扫码流程（未代替用户完成扫码）。
- WebSocket 经 island 域名升级成功，匿名连接按设计 4403 关闭。
- 检查脚本改为 `ISLAND_ORIGIN` 环境变量（默认 island 域名），`check-production`、`check-credit-production`、`check-learning-production` 在新默认下通过；官网 `apps/website/index.html` 三处入口链接改为 island 域名（下次官网发布生效）。

## 遗留事项（需用户处理）

1. **app.joyhouse.chat 经 CDN 访问异常**：公网 DNS（AliDNS 视图）下 app 也指向 CDN，而 CDN 对 app 的回源带 island SNI，TLS 校验失败（直连源站正常）。原因在阿里云 CDN 控制台（app 站点回源配置），本仓库无权限修改；app 改作其它业务时请一并修正或重建该 CDN 站点。
2. **nginx 由手工会话运行**：systemd 的 nginx.service 自 10-02 起 failed，当前 master 是 10-21 从 SSH 会话启动的，`systemctl reload` 不可用（本次用 `nginx -s reload`）。建议恢复 systemd 管理，否则重启服务器后 nginx 不会自动拉起。
3. 官网新链接需按 apps/website 流程发布一次；发布后可移除 `EXTRA_ORIGINS` 中的 app 域名。
