# 邮箱注册与登录：不依赖微信的账号

2026-12-02。用户要求新的开源版本能直接用邮箱注册登录，避免非要微信服务；并确认：线上（游戏站与管理台）一起开放，发信服务可选，基于 `refactor/admin-api-layout` 做。

**状态：代码与迁移已随 `20261202-email-login-v1` 上线（2026-12-02 13:24），邮箱登录的开关未开，线上暂无可见变化；两个仓库的 `main` 已推送（私有 `9708a9a`，开源 `ec38ae0`）。** 发布经过、怎么打开开关和回退见 [docs/75](75-email-login-production-release.md)。本文记录的是实现本身。

## 为什么

之前只有微信和家园统一授权两种登录。一个不配这两样的部署没有任何持久登录：小岛说「微信登录等待开放平台配置」，学习中心说「当前登录入口尚未配置」，管理台登录页一个按钮都没有；production 模式下开发登录被禁用，访客不能当管理员，连管理台都进不去。早期设计（`docs/00`、`docs/03`、`docs/07`）提过「普通浏览器没法用微信授权，可考虑补邮箱登录」，一直没做。

## 它是什么

- **邮箱 + 密码**。注册即登录，14 天会话，和微信登录是同一种 `island_session`。账号还没有岛时，屏幕上的本地小岛归到账号名下。
- **发信可选**。配置了 SMTP 就有邮箱确认和「忘记密码」；没配置照常注册登录，只是地址一直是「未确认」，忘记密码由管理员用 `scripts/set-password.mjs` 重置。
- **三处界面**：小岛登录窗口（有微信时排在微信之后，「或用邮箱」；没有微信时取代「等待开放平台配置」）、学习中心登录门、管理台登录页（只登录和找回密码，不注册）。
- **退出登录**。「账号与存档」里新增；此前客户端没有任何退出入口。
- 管理员账号先在游戏站注册，再 `scripts/grant-admin.mjs <邮箱>` 授权（脚本现在认邮箱）。

## 边界

- 不把邮箱绑定到已有微信账号：老用户用邮箱注册会得到一座新岛。
- 没有登录后改密码、改昵称。
- 只迁当前浏览器里的本地小岛；访客在服务器上的岛不会迁到新账号。
- 参观分享链接的访客门没有变（仍是留名字进岛）。
- 重置密码后该账号的 HTTP 会话全部失效；已经连着的实时长连接要等它自己断开才停。

## 怎么运作

### 服务端（`apps/api/src/auth/`）

- `email-auth.ts`：`EmailAuthService` 和 `EmailAuthController`（`/api/auth/email/*`）。注册时在同一个事务里建用户、写 `auth_identities`（`provider='email'`、`app_id='local'`、`subject=小写邮箱`）和 `email_accounts`，和微信登录共用 `AuthService` 里的身份锁，所以同一个邮箱并发注册只有一个成功。账号是第 5 种 `provider`，岛、成长记录、权限都按内部用户 id 绑定，不受影响。
- `password.ts`：Node 自带的 scrypt（N=2^15，随机盐），存成 `scrypt$N$r$p$盐$哈希`，恒定时间比较。没有引入密码库。
- `mailer.ts`：唯一的新依赖 `nodemailer`（MIT-0），只在配置了 SMTP 时创建；没有任何连接发生在启动时。
- `email-pages.ts`：确认结果页、重置密码页、重置完成页，由 API 直接返回，自带样式，没有一行脚本，用严格的 CSP 锁住，所以游戏站和管理台发出去的链接各回各的站，管理台不用另做页面。
- `auth.ts`：`current()` 多查一行邮箱账号，只给本人会话加上 `email: { address, verified }`；`/api/auth/config` 多两个布尔值 `email`、`emailReset`；新增 `insertIdentity` 给注册用，`resolve` 行为不变。
- `core/config.ts`：`EMAIL_AUTH_ENABLED`、`SMTP_URL`、`EMAIL_FROM`，启动时校验（缺项就拒绝启动，沿用微信支付配置的做法）。
- `core/llm.ts` 的 `SlidingWindow` 加了 `peek` 和 `record`，让「只数失败次数」的限流成为可能；`allow` 行为不变。
- 迁移 `0032_email_auth.sql`：`email_accounts`（每个用户一行，邮箱唯一）和 `email_tokens`（只存令牌的哈希，带种类和期限）。纯新增，关掉开关即可回退。

| 接口 | 作用 | 谁能调用 |
|---|---|---|
| `POST /api/auth/email/register` | 注册并登录 | 公开 |
| `POST /api/auth/email/login` | 登录 | 公开 |
| `POST /api/auth/email/forgot` | 发重置邮件；无论邮箱是否注册都回同一句 | 公开，需发信服务 |
| `GET /api/auth/email/reset?token=` | 重置密码页 | 公开，令牌一次性、30 分钟 |
| `POST /api/auth/email/reset` | 提交新密码（JSON 或页面表单） | 公开 |
| `GET /api/auth/email/verify?token=` | 确认邮箱 | 公开，一次性、24 小时 |
| `POST /api/auth/email/verify/resend` | 重发确认邮件 | 已登录 |

开关关闭时以上全部 404，`config.email` 为 `false`，和开发登录被禁用时一致。

### 安全

- 「邮箱不存在」和「密码错误」回同一句 `INVALID_CREDENTIALS`；邮箱不存在时也对一个固定的假哈希跑一次 scrypt，响应时间看不出谁注册过。
- 重置邮件对没注册的邮箱照常回「如果这个邮箱注册过……」，不发信，也不报错。
- 限流（按进程）：注册 5 次/IP/小时；登录 20 次/IP/15 分钟，且每个邮箱 15 分钟内 **失败** 10 次后即使密码对也暂拒（只数失败，正常登录不受影响）；忘记密码 5 次/IP/小时、3 次/邮箱/小时；重置密码的提交 20 次/IP/15 分钟；重发确认邮件每个账号 3 次/小时。nginx 两个站点给注册、登录、忘记密码、重置这几条路径加了现有的 `island_auth_rate`。
- 令牌只存哈希，用的时候靠 `DELETE … RETURNING` 一次性消费；发新令牌时旧的同类令牌作废，过期的顺手清掉。
- 重置成功后删掉该账号所有重置令牌和所有会话。
- 邮箱只出现在本人的 `/auth/me` 和登录响应里，不进世界、参观、分享等任何载荷。
- `scripts/check-auth.mjs` 的公开清单登记了 6 个公开接口；`resend` 走 `auth.current`。
- 注册请求里的 `role` 等多余字段被共享校验规则丢掉；开发登录的「名单内名字自动当管理员」只存在于开发登录。

### 配置

- `EMAIL_AUTH_ENABLED=true`：打开。默认关。
- `SMTP_URL`：必须写明端口。`smtps://` 一开始就走 TLS；`smtp://` 连到别的机器时要求 STARTTLS，发信失败而不是降级；只有本机（`localhost`、`127.0.0.1`）允许明文。
- `EMAIL_FROM`：设了 `SMTP_URL` 时必填，要以尖括号里的地址结尾；没设 `SMTP_URL` 却设了它，启动报错。

### 客户端（开源仓库）

- `packages/contracts/src/auth.ts`：`User`、`AuthConfig` 搬到这里，加上邮箱、密码、昵称的校验规则，前后端共用一份。
- `apps/web/src/auth/EmailLoginForm.tsx`：登录 / 注册页签、忘记密码的内联流程、表单内报错（`role="alert"`）。
- `pages/IslandPage.tsx`：弹窗接入表单；键盘焦点圈把输入框算进去；账号标记加「邮箱账号」；未确认且有发信服务时提示并可重发确认邮件；「退出登录」。
- `useWorld.ts`：原 `login()` 里「登录后把本地小岛搬进账号」的部分抽成共用的 `adopt`；新增 `signInWithEmail`、`resendConfirmation`、`logout`。退出请求带一个空对象——页面所有请求都声明是 JSON，空请求体会被服务器拒绝，这个退出接口此前客户端从未调用过。
- `learning/LearningLayout.tsx`：登录门加同一个表单；标题「登录后，继续你的探索」不变。

客户端只在 `config.email` 为真时显示表单，可以先于服务端发布，线上在开关打开前界面不变。

## 验证（2026-12-02，本地与隔离的测试库）

- `pnpm typecheck`、`pnpm test`（304 项，42 个文件，含共享规则 6 项）、`pnpm test:integration`（164 项全过，含新增 12 项）、`pnpm build`。
- `apps/api/test/email-auth.test.mjs`：测试里起一个最小的 SMTP 收信端（`scripts/mail-sink.mjs`），邮件走真实的 SMTP 对话。覆盖注册与登录、地址大小写与首尾空格、重复注册 409、校验错误、来源校验、密码错误与邮箱不存在回应相同、两个会话各不相同、别人的岛读不到、确认链接生效且只能用一次、重置链接（页面、错误令牌、弱密码、旧密码与会话失效、令牌只能用一次）、页面表单提交、已确认的地址不再重发、各类限流、无发信服务时的行为、开关关闭时全部 404、环境变量的每条校验、`grant-admin.mjs` 按邮箱、`set-password.mjs`。
- `pnpm test:agents`（24）、`pnpm test:starlight`（7）、`scripts/check-auth.mjs`。
- `pnpm test:e2e:email-login`（新增，无头 Chrome，隔离实例）：桌面与 390px 下注册、账号面板、退出、密码错误就地提示、忘记密码、再登录；学习中心登录门注册后进入。3 项通过。`pnpm test:e2e:learning` 7 项继续通过。
- `scripts/check-admin-browser.mjs` 加了邮箱登录一段：密码错误就地提示；邮箱账号被授权后能进管理台，`/api/admin/overview` 200；退出后会话失效。
- 截图在 `.local/email-login-shots/` 和 `.local/admin-login-email-*.png`。

**没有验证的**：真实邮件服务商的投递（测试用的是本机收信端）、手机真机、线上。发布后由用户用自己的邮箱走一遍，才写成已上线。

## 未做

- 邮箱绑定到已有微信账号。
- 登录后修改密码、修改昵称。
- 访客在服务器上的岛迁到新账号。
- 服务端源码的公开整理（清理运维信息、密钥扫描）。

## 开关打开前要准备的（已于 2026-12-02 随 `20261202-email-login-v1` 上线代码，见 docs/75）

- 一个能发信的 SMTP 账号（服务器地址、端口、用户名、密码或授权码）和发件人地址；发件域名的 SPF/DKIM 在邮件服务商处配置。没有也可以先上线，只是没有确认邮件和找回密码。
- 发布步骤按 `docs/08`、`docs/11`、`docs/12`、`docs/33`：合并两个分支并推送；打包上传、备份；跑迁移（纯新增）；两个服务进程的环境文件各加三个变量；nginx 配置更新（`nginx -t` 后 reload）；两个进程都换到新版本。回退是关掉开关，两张新表留着不影响任何现有功能。
