# Island 管理后台域名切换

2026-10-22 00:03（北京时间），按用户“切换管理后台”的要求，将 [joy-admin.joyhouse.chat](https://joy-admin.joyhouse.chat) 从 Smart Study 教师端切换为 Island 内容管理台。

## 部署与登录

- 前端：`/var/www/island-admin/current` → `/var/www/island-admin/releases/20261021T155902Z-admin-v1`，源码 `apps/admin`。
- 后台 API：`island-admin-api.service`，监听 `127.0.0.1:3002`，复用已上线的 `/opt/island/releases/20261021-building-v1` API 与 Island 数据库。版本固定，不跟随游戏 API 的 current 链接静默升级。
- 后台独立配置：`/etc/island/island-admin.env`，权限 0600；PUBLIC_ORIGIN 与 ADMIN_ORIGINS 均为 `https://joy-admin.joyhouse.chat`。关闭开发登录，保持管理员角色校验。
- 统一授权客户端：`joyhouse-island-admin`；精确回调：`https://joy-admin.joyhouse.chat/api/auth/joyhouse/callback`。扫码和微信内授权都经 `auth.joyhouse.chat`，使用 PKCE 与后台域名的 host-only HttpOnly/Secure 状态 cookie。既有 app/cloud 客户端登记保留。
- API 的现有成功跳转为 `/island`，后台前端将其转到总览。未授权账号进入“还没有管理员权限”页面，不展示管理功能。
- 原游戏 Web/API 发布版本保持不变。原 Smart Study 文件与 8100/8110 服务保留；微信网关仍使用原 8100 服务，不应为清理旧后台而停掉它。

Nginx 配置见 `infra/nginx/joy-admin.joyhouse.chat.conf`。浏览器同源 GET 默认没有 Origin；仅在 `Sec-Fetch-Site: same-origin` 且 GET/HEAD 时补充固定后台 Origin。其他来源与写请求保留原 Origin，再由服务端执行来源与管理员校验。`/assets` 是素材库页面，使用精确 SPA 路由；实际静态资源缺失继续返回 404。旧 `/uploads` 和 `/ws` 路径不再映射到 Smart Study。

## 验证

- `pnpm --filter @island/admin build` 通过。
- `node --env-file-if-exists=.env scripts/check-admin-browser.mjs` 使用显式 `_test` 数据库：管理员总览及五个管理页面、同源 GET、回调落地、退出、普通账号 403、生产登录按钮与 390px 登录页面通过。补充场景 schema 默认值解析，避免旧记录省略 props 时页面报错。
- 线上检查所有 SPA 路由、HTML 与构建包一致、扫码 OAuth 客户端和回调正确、中央接受新回调、微信 H5 网关入口正常、开发登录关闭、匿名 401 和不受信任来源 403。
- 线上 Chrome 桌面/390px 登录页面正常，无页面异常；未伪造生产账号或管理员会话，未修改线上内容。实际微信扫码确认仍由用户操作。
- 游戏站原有健康、路由、权限、素材哈希和 WebSocket 检查通过。

2026-10-22，用户明确确认后，已使用 `scripts/grant-admin.mjs` 按精确 user id 为“大眼老韩”授予 admin 角色，并核对 users.role 与 admin_audit 授权记录。没有更改其他账号权限；中央返回的角色仍不能自动提权。

## 回退与维护

原 Nginx 配置及授权配置备份：`/var/backups/island/admin-cutover-20261021T155902Z`。新增 OAuth 登记的另一个配置备份为 `/var/backups/island/joyhouse-cloud.env.1792598455`（均为受保护文件）。

回退域名时恢复备份的 `joy-admin.joyhouse.chat.conf` 到 `/etc/nginx/conf.d/`，执行 `nginx -t && nginx -s reload`。当前 Nginx master 不由 nginx.service 管理，不能使用 `systemctl reload nginx`。无需恢复数据库、修改游戏站或删除新增 OAuth 客户端。原教师端目录为 `/opt/smart-study/apps/web-teacher/dist`。

后续更新后台前端使用新的发行目录并原子切换 `current`；更新后台 API 时显式更新独立 systemd 版本和配置，不能只切游戏 API 链接。中央客户端新增脚本为 `scripts/register-island-oauth.py --admin`，保留其他客户端，禁止覆盖未知登记。
