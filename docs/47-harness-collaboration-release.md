# 云端与本地 Harness 协同发布

2026-11-07 北京时间 11:40，完成发布 `20261107-harness-collaboration-v2`。11:30 的 v1 首发后，浏览器检查发现并修复了撤销/删除的请求体问题，最终以 v2 为准。刷新 [小岛](https://island.joyhouse.chat/island)，点击动物 →「协同」，创建讨论并选择云端模型或已连接的本地设备。每轮建议由人采纳或拒绝，再邀请另一位居民继续。

## 发行与备份

- 服务端源提交 `5227f77f85021938c223c7e0f6a03b419f39fef8`；开源客户端/Runner `1cf8629ba72faae898fec1b2fed0b2a0112443ef`。均已推送。使用提交的干净归档构建，排除了桌面微信快捷登录、互动书和开发预览等未完成改动。
- 包 SHA-256：`56fa95d0ae8fd21584a43e2679346a84e07e9aa4b3404f5e084f8258db4f47a3`。上线后核验 10,267 个包内文件、104 个本次公开资源哈希。
- `/opt/island/current`、游戏和管理台静态目录均指向 `/opt/island/releases/20261107-harness-collaboration-v2` 对应位置；管理台 API WorkingDirectory 同步切换，两个服务均 active。保留旧版带哈希资源，支持未刷新的页面。
- 备份：`/var/backups/island/pre-20261107-harness-collaboration-v1-20261107T033035Z`，包含生产数据库完整转储及可读目录、两份环境文件、管理台 service、Nginx 配置和原始指针。补发前再次备份于 `/var/backups/island/pre-20261107-harness-collaboration-v2-20261107T034019Z`。
- 执行 `0025_collaboration_runner.sql`，增加 `collaboration_rooms`、`collaboration_tasks`、`runner_devices`、`collaboration_usage` 四张表；v1 迁移记录从 40 增至 41；v2 仅修改 Web，发布脚本逐文件核对 API、管理台和其余非 Web 产物均与 v1 相同，迁移数维持 41。既有迁移文件和核心素材保持一致；两份生产环境文件逐字节未变。
- API 继续使用 Node 22.23.3；本地 Harness Runner 要求 Node 24.9+。生产发行包未安装常驻 Harness 或沙箱服务。

## 自动验证

1. 干净归档：类型检查、154 项单元测试、24 项居民/模型/链状态专项测试、API/Web/管理台构建与路由鉴权静态检查通过。
2. 隔离 PostgreSQL：复制生产表结构和迁移账本（没有复制用户数据），正常执行 40 → 41 迁移成功。另建空 `_test` 数据库，从干净提交运行全部 91 项集成测试，全部通过。此前实现文档的 93 项包含工作区未发布登录改动，本次以发行源的 91 项为准。
3. 真实模型：现有云端 `LlmService` 使用 `api.deepseek.com` / `deepseek-flash` 返回合成验证回复；独立 Node 24.21.0 中，真实官方 Harness SDK/运行时使用 `deepseek-v4-flash` 调用 DeepSeek 上游成功。仅发送合成验证提示，不读取用户记忆、不写入生产讨论，不记录密钥。
4. 公网：主岛、花园、书屋、池塘、管理台入口和全部发行资源核验通过；健康检查正常，迁移数 41，开发登录关闭。匿名协同/世界请求 401，非法来源写请求 403，匿名设备创建 401，开发登录 404，缺失资源 404。
5. Runner 公网 WSS：无凭据请求返回 HTTP 401；无效 Bearer 凭据经实际 TLS/Nginx Upgrade 后按协议关闭（4001）。有效凭据、任务回传、撤销、幂等与租约检查在隔离环境完成，未伪造正式账号或设备来测试生产。
6. BSC 只读回归：游戏与管理台域名均返回 `verification=verified`、`integration=contracts_only`、chainId 56，v2 首次核验区块 132130276 / 132130279；未广播链上交易。

7. 浏览器：在远端 loopback 隔离 API 与 `_test` 数据库中运行发行包，Chromium 1360×900 和 390×844 检查通过。完成水伊布云端建议、采纳、切换方方、真实 Harness Runner 回传、再次采纳、撤销设备并等待连接结束、删除讨论；页面错误为 0，手机宽度无横向溢出，截图已查看。浏览器使用本地模型响应夹具；真实 DeepSeek 上游另按第 3 项验证。

浏览器首轮揭示了两个 DELETE 操作没有正文、却带 JSON Content-Type，导致 Fastify 拒绝空 JSON。开源提交 `1cf8629` 给撤销设备与删除讨论添加 `{}` 请求体；重新通过 Web 类型检查、154 项单元测试、生产构建与上述完整浏览器流程。没有改动服务端鉴权或关闭解析校验。

浏览器环境没有 GPU，测试启用低画质并将动画帧限至约 4 FPS；动物选择通过测试夹具写入现有 selection store，按钮触发 DOM click，文字使用键盘输入。上述检查验证协同表单与协议闭环，不声称覆盖实际画布点选、手机真机、性能或用户真实微信授权。生产浏览器未注入这些夹具。完整 API 回归与真实模型验证均独立通过。

测试期间未建立生产测试账号、设备或讨论，未向生产存档写入测试内容。两个临时测试数据库已删除，浏览器/API/Runner 测试进程已退出；验证日志和截图留在本机 `.local/harness-release-validation/` 与远端 `/tmp/island-harness-validation-20261107/`。

## 功能边界与恢复

本次上线的是人主持的按轮协同。云端沿用模型服务，本地通过出站 WSS 连接独立 Runner；下一轮只共享最近 8 轮已采纳讨论。未启用工具调用、私人记忆跨端共享、无人值守多 agent 调度、云端 Harness 沙箱池或链上执行。没有发布 npm 包或提交官方插件市场。安装方式见 [Runner README](../open/packages/island-runner/README.md)，协议与实现见 [docs/46](46-harness-collaboration.md)。用户电脑的模型凭据和操作系统仍须在该设备实际连接后确认，服务器验证不等于所有用户设备均已验收。

首发脚本为 `scripts/activate-harness-production.sh`，补发脚本为 `scripts/activate-harness-hotfix-production.sh`，使用部署锁、备份和失败恢复。若需要撤回功能，停止新协同任务，恢复首发前备份中的三个 current 指针和管理台 service，再重启两份 API；上一版 `20261106-resident-chain-v1` 不访问新增协同表。保留新增表与已写入记录，不恢复数据库旧快照，以免丢失上线后其他功能的数据。该恢复方案仅针对本次新增协同结构，不授权跨越其他历史数据格式迁移。
