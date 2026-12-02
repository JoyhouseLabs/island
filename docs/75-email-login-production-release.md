# 邮箱注册与登录生产发布

2026-12-02 北京时间 13:24:20，游戏页面、两个 API 和管理台切到 `20261202-email-login-v1`。上一版为 `20261201-experience-v1`。 [游戏](https://island.joyhouse.chat/island) · [管理台](https://joy-admin.joyhouse.chat/)

**这一版带上邮箱注册登录的全部代码和数据库迁移，但开关没有打开**：两个环境文件里还没有 `EMAIL_AUTH_ENABLED`，两个 API 都报 `email: false`，邮箱接口返回 404，登录窗口和管理台登录页和之前一样只有微信登录。对线上用户没有任何可见变化。同一版还带上了服务端源码按领域分目录的重构和管理台的分组导航（`refactor/admin-api-layout`），接口和行为不变。

## 怎么打开

在服务器的 `/etc/island/island.env` 和 `/etc/island/island-admin.env` 里各加三行（两个文件都是 root 所有、权限 0600）：

```
EMAIL_AUTH_ENABLED=true
SMTP_URL=smtps://用户名:密码@发信服务器:465
EMAIL_FROM=心灵家园 <no-reply@发件域名>
```

- `SMTP_URL` 必须写明端口；`smtps://` 一开始就走 TLS，`smtp://` 连到别的机器时要求 STARTTLS。`EMAIL_FROM` 要以尖括号里的地址结尾。只设其中一个，API 会拒绝启动。发件域名的 SPF/DKIM 在邮件服务商处配置。
- 改完后 `systemctl restart island-api island-admin-api`，然后看 `curl -s http://127.0.0.1:3001/api/auth/config`（管理台是 3002）里的 `email` 和 `emailReset` 是否都是 `true`。
- 之后由用户用自己的邮箱在线上走一遍：注册、收到确认邮件、退出、忘记密码、重设后登录。管理员账号先在游戏站注册，再在发布目录里 `node --env-file=/etc/island/island.env scripts/grant-admin.mjs <邮箱>` 授权。
- 也可以只开 `EMAIL_AUTH_ENABLED` 不配发信：能注册登录，没有邮箱确认和找回密码（管理员用 `scripts/set-password.mjs <邮箱>` 重置）。要关掉就去掉这一行并重启。

在开关打开并由用户确认收到邮件之前，邮箱登录不得写成已上线。

## 包与备份

- 私有源码 `9708a9a114379397dda36297dc6d58dc82000fc3`，开源源码 `ec38ae0888eb546ca5dcb77aa708f5e2be1f2cf1`，两个仓库均已推送至 `main`。开源仓库的 `main` 在此之前已被「小岛体验」推进到 `98e0775`，功能分支先与它合并；私有仓库的 `main` 同样先与重构分支合并，对方改动落在被重构挪走的文件里，`scripts/publish-starter-study.mjs` 按新目录手动改了引用。
- 发布包 `island-20261202-email-login-v1.tgz`，SHA-256 `21e1f0bfd264cf7059553bc569ca7f08d60497e927e89729f2d260038f5a00b6`。发布清单含 11063 个文件，没有原生二进制。第三方依赖版本与上一版逐项一致，只多了 `nodemailer@10.6.2`（另有一份按 peer 解析出的 `@opentelemetry/api@1.10.0`）。
- 切换前备份 `/var/backups/island/pre-20261202-email-login-v1-20261202T052415Z`，包括 PostgreSQL 转储及目录清单、两个环境文件、管理 API 单元、Nginx 配置目录、核心素材及发布指针。nginx 改动前另存 `/var/backups/island/nginx-before-email-limit-20261202T052447Z`。
- 迁移 `0032_email_auth.sql` 在生产首次运行：47 → 48，新增 `email_accounts` 和 `email_tokens` 两张空表。管理 API 单元的工作目录更新到新版本，旧版静态哈希资源仍可访问。

## 验证

- 合并后的 `main` 与功能分支逐字节相同，在该树上重新通过类型检查、304 项单元测试、166 项隔离 PostgreSQL 集成测试、Web/API/管理台构建、鉴权静态检查、课程与邮箱登录两组浏览器流程（7 + 3）和管理台浏览器检查。
- 服务器上，切换前：上传包 SHA-256 一致，11063 个文件逐一核对通过；迁移文件只多 `0032`；核心素材与运行版本和实际提供的一致；用发布包内的 Node 22 和自带依赖，在一次性测试库上运行邮箱登录与微信登录两组测试共 18 项全部通过；用生产表结构的副本（只带迁移记录，不含其他数据）演练迁移，47 → 48，重复执行不再变化。预检日志在 `/root/island-email-preflight/last.log`。
- 激活脚本先核对指针、清单和迁移，备份后运行迁移，再切两个 API；健康、迁移数 48、开发登录关闭、微信登录开启、学习/野鸟/动物社会开关、邮箱登录的开关与环境文件一致，全部通过后才切游戏和管理台。日志在 `/tmp/island-email-activation-20261202.log`。
- nginx 两个站点文件给注册、登录、忘记密码、重置四条路径加了现有的登录限流桶，`nginx -t` 通过后向 master 进程发 HUP 重载；同一地址连续请求第 7 次起返回 429，两个站点照常服务。
- 线上从公网校验：两个 API 健康且迁移数为 48；两个站点的 `/api/auth/config` 都是 `email: false`、`emailReset: false`、`development: false`、`joyhouse: true`；五个邮箱接口 404；开发登录 404；匿名读取创作、背包等返回 401 和 `no-store`；游戏页和管理台首页 200，页面引用的全部资源 200；核心素材清单 18 项；上一版的哈希资源仍可访问；微信登录入口照常跳转。
- 线上 Chrome 无头浏览器在未登录状态下打开游戏页（1360px 与 390px 触控模拟）和管理台登录页：登录窗口只有微信登录、没有邮箱表单，管理台只有两个微信入口，页面脚本错误为零，手机宽度无横向溢出。

**没有验证的**：线上的邮箱注册、登录、确认邮件和找回密码（开关未开）；真实邮件服务商的投递；手机真机。

## 回退

游戏页面切换前若 API 预检失败，激活脚本恢复旧 API 指针及管理 API 单元。切换后需要回退时，从备份目录取回 `previous-release`、`previous-web`、`previous-admin` 三个指针和管理 API 单元；两张新表和 nginx 的限流规则可以留着，上一版不读它们。数据库备份用于单独的数据恢复，常规版本回退无需恢复数据库。
