# 微信登录与账号关联 v0.1

日期：2026-10-17。微信官方页面已核对；以下为接入设计，未确认用户现有应用资质，未配置 AppID/AppSecret，未完成真实登录联调。

## 1. 平台能力与范围

PC 使用微信开放平台网站应用微信登录，scope 为 snsapi_login。官方流程支持二维码登录；满足官方桌面微信条件时也可能显示快速登录选项，不应把客户端写死为只能扫码。

微信内 H5 使用服务号网页授权，与网站应用登录是不同应用类型和授权入口。当前官方文档列出已认证服务号及部分特殊主体公众号可具备相应能力，实际以账号后台权限为准。不能把网站 AppID 直接用于服务号网页授权。

普通 Safari/Chrome 手机页面不能假定支持微信内网页授权。产品明确“在微信中打开登录”时，登录会话留在微信内置浏览器；如需普通浏览器直接登录，建议增加邮箱验证码等补充身份入口，不假设同一手机可便捷扫描自己的屏幕，亦不承诺任意 H5 能无条件唤起微信并带回登录态。

本期核心验收为 PC 微信登录与微信内 H5 授权关联同一内部账号。普通手机浏览器补充入口作为 P0 产品范围确认项，游客预览不需要先完成授权。

## 2. 准备条件

| 入口 | 所需配置 |
|---|---|
| PC 网站登录 | 开放平台开发者账号、已审核网站应用、已获批微信登录权限、网站 AppID/AppSecret、授权回调域名 |
| 微信内 H5 | 具备网页授权能力的服务号/适用账号、该账号 AppID/AppSecret、网页授权域名 |
| 跨入口统一身份 | 相关应用绑定同一开放平台账号，实际授权流程能返回可验证的 UnionID |
| 项目服务 | HTTPS 站点、可达回调端点、服务端密钥配置、测试账号与真实设备 |

网页授权域名与 JS 接口安全域名用途不同，不能用配置 JS-SDK 域名代替 OAuth 配置。测试和生产使用明确分离的配置，回调必须匹配平台要求。

密钥由部署环境或密钥服务注入，不进入代码、浏览器 bundle、URL 日志或公开配置，不要求在聊天正文粘贴。公开 AppID 与密钥区分管理。

## 3. PC 授权流程

1. 浏览器请求 `/api/auth/wechat/website/start`。服务端创建一次性 auth_attempt，绑定当前浏览器的预登录随机标识，记录 providerAppId、过期时间和允许的站内返回路径。
2. 服务端生成不可预测的 state，保存其摘要及关联数据，跳转官方登录页。首版优先完整页面跳转，减少内嵌 iframe 与 cookie 兼容问题。
3. 用户扫码并确认，或使用平台支持的快速登录。是否成功以正式授权回调为准，不以“扫描过二维码”判定登录成功。
4. NestJS 回调验证 state、原浏览器绑定、有效期与应用身份，原子认领该尝试，服务端用 code 换取可信身份信息。错误或结果不明时允许重新发起登录，不无限重复使用同一 code。
5. 解析/创建内部账号，轮换应用会话标识，在原浏览器设置会话 cookie；重定向到无 code/state 的站内页面。
6. 客户端调用 `/api/auth/me`，获得内部 userId 和必要的用户摘要，再加载世界清单。

state 在项目中强制使用，即使平台参数说明中标为可选。按入口处理 code 有效期，不把网站与服务号 code 的时限硬编码为同一个数值。拒绝授权、关闭页面或超时均有返回与重试入口，不能假设拒绝一定产生回调。

## 4. 微信内 H5 与 UnionID

用户明确点击登录后进入 `/api/auth/wechat/h5/start`，使用服务号授权地址和单独的回调路由。若只需该应用的 OpenID，可使用 snsapi_base；需要跨应用关联所依赖的 UnionID/相应信息时，按该账号权限使用适当授权范围并实际验证返回值。

当前服务号文档说明 snsapi_base 不能被假定一定返回 UnionID，获取方式与授权范围、开放平台绑定有关。因此不能先依靠静默授权建立新账号，再未经检查就认定与 PC 是同一人。

只保存业务必要的身份字段；昵称和头像可由用户自行设置，缺失不应阻塞家园使用。当前官方公告明确不再返回部分旧用户资料字段，不能照搬页面旧示例中的性别、地区作为必填信息。若返回快照页模式虚拟账号，不用它创建可购买、可持久化的正式账号，应引导完成正常登录。

微信授权 access_token 不是项目自己的登录凭证，也不是服务号通用接口 access_token。token 交换与用户信息请求全部由后端执行，浏览器只取得项目会话。

## 5. 内部账号与关联模型

```text
users
  id, displayName, createdAt, status
auth_identities
  userId, provider, providerAppId, openId, createdAt
  UNIQUE(provider, providerAppId, openId)
wechat_union_links
  userId, platformAccountId, unionId
  UNIQUE(platformAccountId, unionId)
auth_attempts
  id, stateHash, browserBindingHash, purpose, providerAppId
  expiresAt, status, allowedReturnPath, linkingUserId?
sessions
  id, tokenHash, userId, createdAt, expiresAt, revokedAt?
```

OpenID 按应用区分，UnionID 按微信开放平台账号范围区分，世界与权益只关联内部 userId。客户端提交的 openId/unionId 不能作为身份认证依据。

关联算法：已知 providerAppId + openId 优先解析身份；可信 UnionID 可找到现有内部账号并挂接新的外部身份。整个流程采用数据库事务和唯一约束，处理并发首次登录。

若现有 OpenID 和 UnionID 分别指向不同内部账号，进入冲突处理，禁止自动拼接付费权益或删除某一座岛。无 UnionID 时可建立应用内身份，但不能宣称已打通 PC/H5；需要用户从已登录账号发起绑定，并验证另一身份，或提供独立的账号合并流程。

绑定与登录使用不同 purpose，绑定尝试绑定当前已登录 userId，并要求近期认证。不能仅凭相同昵称/头像、URL 参数或用户自报 UnionID 合并账号。

## 6. 应用会话与 API

首期使用服务端可撤销的随机不透明会话，数据库保存 token 摘要。浏览器 cookie 设置 HttpOnly、Secure、SameSite=Lax，按实际部署限定 Path/Host；优先前端与 `/api` 同源反向代理。OAuth state/预登录绑定与正式会话分开，成功登录时轮换正式会话。

状态修改 API 做 CSRF 与来源检查，cookie 不被当作完整 CSRF 防护。登出撤销服务器会话；多设备会话列表和主动撤销可随账号设置一起提供。同步编辑租约与登录会话是两个机制，登录不自动取得世界写入权。

回调仅跳转允许的站内路径，错误响应不回显 token、密钥或完整身份资料。微信 callback 中 code/state 及 token 交换请求的敏感查询参数不进入普通访问日志；设置合理的引用来源策略与缓存控制。

建议接口：

| 接口 | 目的 |
|---|---|
| GET `/api/auth/wechat/website/start` | 发起 PC 网站授权 |
| GET `/api/auth/wechat/website/callback` | 网站应用回调 |
| GET `/api/auth/wechat/h5/start` | 发起微信内网页授权 |
| GET `/api/auth/wechat/h5/callback` | 服务号回调 |
| GET `/api/auth/me` | 当前内部身份 |
| POST `/api/auth/logout` | 撤销当前会话 |
| POST `/api/auth/identities/wechat/link/start` | 从已登录账号发起绑定 |

登录尝试与会话可以先保存 PostgreSQL，避免为基础登录强制增加 Redis。后续需要缓存时也不改变账号权威关系。

## 7. 模块与测试

NestJS Identity 模块内分 WebsiteWeChatAdapter、H5WeChatAdapter、AccountResolver、SessionService 与授权控制器。两种适配器输出统一的已验证身份结构，业务层不接触微信 code/token。

开发适配器只能在显式开发/测试配置开启；生产缺少微信配置时拒绝启用该登录入口，禁止回退为按任意 userId 登录。

验收覆盖：扫码成功、快速登录兼容、取消/超时、state 不匹配、回调重放、code 错误、UnionID 缺失、账号关联冲突、并发首次登录、session 轮换、登出撤销、域名错误、微信内快照模式、两端恢复同一世界。

真实验收必须使用已获权限的微信应用和真实 PC/手机环境；模拟响应测试只验证我们自己的逻辑。平台资料变更/撤回事件按接入渠道验证真实性后处理，不把撤回头像授权简单等同于删除全部世界。

## 8. 官方依据

于 2026-10-17 直接读取微信官方页面。旧公众号网页授权地址已跳转到新的服务号文档入口，实施时以新入口及账号后台权限为准。

- [网站应用微信登录开发指南](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html)
- [微信服务号网页授权](https://developers.weixin.qq.com/doc/service/guide/h5/auth.html)

平台能力描述来自以上文档；会话、账号关联、错误处理与模块划分为本项目设计。具体申请资格、权限是否获批与可用域名尚未确认。
