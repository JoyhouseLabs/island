# JoyHouse 生产应用与统一授权

更新：2026-10-22。

当前 API 为 `20261021-building-v1`，最新前端为 `20261021T143951Z-double-place-v4`，见 [自由建造上线记录](11-building-production-release.md)。下文首次发布与默认角色修复部分保留为历史记录；新版开启写入后不能直接回退不认识扩展字段的旧 API。

管理后台已于 2026-10-22 单独切换为 Island，服务端口 3002；下文 2026-10-21 的授权与发布过程保留为历史记录。

## 已部署与域名职责

| 域名 | 职责 | 状态 |
| --- | --- | --- |
| `joyhouse.chat` / `www.joyhouse.chat` | 品牌官网 | 已上线，按钮直接进入 app |
| `app.joyhouse.chat` | Island 网站与应用入口 | 已部署 React 客户端、API、独立生产 PostgreSQL |
| `auth.joyhouse.chat` | 统一授权网关 | 复用原有 Cloud OAuth + Smart Study 微信网关，新增精确 Island 回调登记 |
| `joy-admin.joyhouse.chat` | Island 管理后台 | 已切换；独立统一登录回调、管理员角色校验，见[切换记录](12-admin-production-release.md) |
| `auth.dorylus.chat` | 微信平台已登记的历史回调 | 新旧网关共四个回调路径兼容转到 auth.joyhouse.chat，其他路径 404 |

app 是产品入口，auth 是授权中转；不将 auth 当作产品首页。

## 登录流程

扫码：

```
app /api/auth/joyhouse/start?mode=scan
  → auth.joyhouse.chat/oauth/authorize （PKCE）
  → auth.joyhouse.chat/api/v1/wechat/gw/scan
  → 微信扫码确认
  → 历史微信回调兼容地址
  → auth.joyhouse.chat/api/v1/wechat/open/callback
  → auth.joyhouse.chat/login （网关签名断言兑换一次性授权码）
  → app /api/auth/joyhouse/callback
  → Island 服务端交换授权码、建立会话
  → app /island
```

微信内授权使用 `?mode=h5`，经同一中央 PKCE 授权事务转入 `/api/v1/wechat/gw/h5`，微信回调为 `/inner/callback`。未指定 mode 时按 MicroMessenger UA 自动选择；明确选择扫码时不受 UA 覆盖。

原中央 `/oauth/authorize` 固定返回扫码网关，因此 H5 路径仅在 Island 服务端解析这一跳，严格验证返回的网关 origin、路径、origin 参数和 state，然后使用同一事务进入现有 H5 网关。没有修改 Cloud OAuth 源码、共享微信密钥或绕过中央授权码验证。

- 注册客户端：`joyhouse-island-web`。
- 精确回调：`https://app.joyhouse.chat/api/auth/joyhouse/callback`。
- state、浏览器 cookie 哈希和短期 PKCE verifier 存入独立尝试表，10 分钟过期。state 必须与浏览器匹配，原子消费后不能重放。
- 授权码由服务端向受信任网关交换，拒绝 token endpoint 重定向。中央 token 不进入页面、URL、本地存储或 Island 数据库。
- 仅凭中央不可变 `user_id` 映射本地身份，使用 `provider=joyhouse + issuer origin + subject`；忽略前端身份、邮箱及上游角色，不自动授予管理员。拒绝非 active 中央账号。
- Island cookie 为 Secure、HttpOnly、SameSite=Lax、host-only。登出撤销当前 Island 会话；不是中央所有应用的全局登出。
- 正式账号数据从空生产库开始，没有上传本地开发账号或个人存档。
- 只有中央微信应用能提供同一可信 UnionID 时，扫码和公众号 H5 身份才能在原网关合并；不会自行按昵称匹配。

## 历史回调域名问题与修复

### 多业务域名回跳核对（2026-10-21）

现有微信网关支持多域名：`/api/v1/wechat/gw/scan` 和 `/gw/h5` 接收 `origin`，经白名单校验后将 `{o: origin, s: caller_state}` 编码进微信 `state`。微信回调解码后再次校验 origin，回跳 `${origin}/login?scan_token=...&state=...`。微信平台登记的 `open_callback` / `inner_callback` 是网关接收微信结果的地址，与业务站 origin 分开配置。

Island 使用中央 OAuth，因此传给 `/oauth/authorize` 的最终 `redirect_uri` 是 `https://app.joyhouse.chat/api/auth/joyhouse/callback`；中央服务保存该地址及客户端 state，再向微信网关传 `origin=https://auth.joyhouse.chat`。这是先返回中央服务验签并签发一次性授权码，随后按保存的 redirect_uri 返回 app，不能只将内层 origin 改成 app 而跳过授权码兑换。

已在线检查 app、joy-admin、cloud 三个业务域名，扫码及 H5 共六个入口均返回 307，微信 state 中的业务 origin 与调用方 state 保持一致；非受信任域名两个入口均返回 400。Island 实际请求带正确 app redirect_uri，中央返回网关时带 auth origin 和独立事务 state。检查未交换微信 code、未创建测试账号，也未改写既有网关白名单。

进一步检查原网关 `/api/v1/admin/qrcode/wechat-auth`、`wechat-h5-auth`：仍由 8000 端口服务处理，origin 与一次性 state 存储在 Redis，回调后返回 origin/login。两条入口均返回 307，微信登记的回调分别为 auth.dorylus.chat 下的 `/api/v1/admin/qrcode/wechat-callback` 和 `wechat-h5-callback`。补齐这两个精确路径的兼容转发，原服务继续处理回调，不修改其 origin/state 或凭证。Nginx 配置备份：`/var/backups/island/auth-compat-20261021T091755Z`。已通过 nginx -t 并 reload；四个回调的正常 TLS、原始 query 保留、no-store、canonical 路由均验证通过，非回调路径继续 404。

首次真实扫码后，浏览器因 `auth.dorylus.chat` 未启用正确 vhost 而报证书域名不匹配。服务器已有有效的专属证书，因此增加 `infra/nginx/auth.dorylus.chat-compat.conf`：只对 `/api/v1/wechat/open/callback` 和 `/api/v1/wechat/inner/callback` 返回 302 到同路径的 `auth.joyhouse.chat`，保留 code/state，禁止缓存并关闭 access log。证书校验始终开启。

直接把扫码 `redirect_uri` 换成 auth.joyhouse.chat 已做实测，微信返回 `redirect_uri 参数错误`，所以没有修改全站网关的数据库回调设置，避免破坏原有产品。完全移除历史域名，需要先在微信开放平台网站应用登记 auth.joyhouse.chat 的回调域名，并在公众平台登记相应网页授权域名，再更新网关的 `open_callback`、`inner_callback`。变更后重新验收扫码和微信真机 H5；已有授权事务过期后才移除历史兼容。

## 服务器布局

服务器 `116.62.105.150`：

- API：`island-api.service`，非 root 用户 island，监听 `127.0.0.1:3001`，已开启开机启动和失败重启。
- 当前代码：`/opt/island/current` → `/opt/island/releases/20261021-building-v1`。
- Web：`/var/www/island-web/current` → `/var/www/island-web/releases/20261021T143951Z-double-place-v4/web`（包含此前默认角色修复、三维装置预览、地面选点修复与双击放置）。
- Node：`/opt/island/runtime/node-v22.23.3-linux-x64`，官方 tar 包 SHA-256 校验通过。
- 数据库：`island_prod`，独立数据库角色 `island_app`；没有复用其他产品业务表。
- 配置：`/etc/island/island.env`，0600；provider 配置从该项目现有配置安全传入，未打印或发布密钥。
- 文件：`/var/lib/island/{core-assets,assets,tmp}`；release 的 data 软链接指向该持久目录。
- Nginx：`/etc/nginx/conf.d/app.joyhouse.chat.conf`。复用现有有效域名证书，SPA 回退、404 资源、SSE/WS 代理，API/登录入口限流，访问日志省略 query。
- 应用只信任 loopback 反代 IP，Nginx 覆盖转发 IP；保留来源与账号权限校验。
- 中央 OAuth 配置备份：`/var/backups/island/joyhouse-cloud.env.1792571922`，仅增加客户端登记，保留 joyhouse-web、happyhouse-cloud-web。
- 初始数据库备份：`/var/backups/island/island_prod-initial-20261021.dump`，已验证 pg_restore 可读取清单；尚未做完整恢复演练。
- 本版本对应客户端源码：`https://app.joyhouse.chat/source/island-open-20261021.tar.gz`，应用“关于这座岛”提供链接。源码不含服务端、环境文件、开发数据或依赖缓存。

## 检查结果

- API 编译与 Web 生产构建通过。
- 原有 PostgreSQL API 集成测试 23 项通过。
- 统一授权专项测试 4 组通过：PKCE、正式账号重复映射/存档/隔离/登出、浏览器绑定与重放、过期/取消/失效账号/上游错误、H5 事务与 UA 检测、拒绝非受信网关跳转。
- 线上 TLS、根路径和 island/garden/library 刷新、API health、关闭开发登录、匿名访问存档被拒绝、缺失资源 404、全部核心素材 SHA-256、WebSocket 升级及匿名拒绝通过。
- 真实网关两条路径分别进入微信 `snsapi_login` 和 `snsapi_userinfo`；历史回调 TLS 与 canonical 跳转通过。
- 用户第一次真实扫码发现历史回调错误后已修复；修复后的本人扫码确认正在验收。微信真机 H5 的最终确认仍待验证，不能把跳转成功当成真实登录成功。

检查命令：

```bash
pnpm build:shared
pnpm --filter @island/api build
pnpm --filter @island/web build
node --env-file=.env --test apps/api/test/joyhouse-auth.test.mjs
node --env-file=.env --test apps/api/test/integration.test.mjs
node scripts/check-production.mjs
```

## 后续发布与回滚

在完成检查后：

```bash
node scripts/package-production.mjs /absolute/new-release-directory
# 将整个新目录上传到 /opt/island/releases/<release-id>，然后在服务器执行：
bash /opt/island/activate-production.sh <release-id>
```

`activate-production.sh` 的本地源文件在 scripts/，需同步到服务器。脚本先备份生产数据库，再迁移和切换代码；失败回退前一个代码版本，不自动回滚数据库或删除账号数据。首次部署相关的 bootstrap 和中央注册脚本也在 scripts/，不会覆盖已有数据库密码或客户端注册。

首次部署时没有旧 Island 服务版本可回退。当前建造版本已启用扩展写入，故障时应先关闭建造开关并保留兼容读取服务，不可直接切回首次部署的旧 API，详见最新上线记录。官网发布与回滚保持独立，见 `apps/website/README.md`。

## 默认角色修复（2026-10-21）

自己的家园原先以 avatar=null、walking=false 开始，导致首次访问及刷新后的书屋等场景没有玩家角色。现在 HomeSession 复用 loadAvatar，保留浏览器已选装扮；无保存或保存损坏时提供小狐灵，旧装扮缺少帽子时使用 none。新会话默认开启第三人称行走，用户仍可主动停止。书屋出生点移至木栈道内侧 (0, 8)，并提高书屋默认行走镜头角度，避开入口树干和树冠遮挡。

本次基于已部署客户端源码归档仅加入 HomeSession、avatar loader、library spawn、书屋初始镜头四处修改构建，未发布本地其他进行中的功能；同时同步两个源码工作区。前端发行目录为 `/var/www/island-web/releases/20261021-avatar-default-v2`，原版本保留。线上源码下载已同步，旧哈希素材保留以兼容已打开的页面。没有修改 API 或数据库。

生产构建、独立 island-open 类型检查、现有 walk 测试 3 项通过；Chrome 检查首次直达书屋、花园、刷新、行走开关、旧装扮恢复及手机布局通过，无页面异常；线上冒烟检查通过。截图位于 `.local/avatar-fix/`，不属于用户学习记录。

前端回滚：将 `/var/www/island-web/current` 原子切换回 `/var/backups/island/20261021-avatar-default/previous-web` 中记录的路径。后续完整发布使用 activate-production.sh 时，需在新 API 健康后同步将 Web current 原子指向新 release 的 web 目录；当前独立 Web symlink 不会随 `/opt/island/current` 自动更新。
