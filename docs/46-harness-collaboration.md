# Island 云端与本地 Harness 协同实验

2026-11-07 实现并发布为 `20261107-harness-collaboration-v2`，实际发布与补充验证见 [docs/47](47-harness-collaboration-release.md)。本版在动物档案增加“协同”页签，支持由人主持、多个居民按轮次参与的讨论；每轮选择 Island 云端模型或指定本地 DeepSeek Harness Runner。

2026-11-08 补充：动态居民名单与服务端一致性、提交错误提示的修复已上线，见 [docs/48](48-ecology-collaboration-fix.md)。

## 已实现的闭环

岛主创建讨论 → 邀请当前动物 → 选择云端/本地 → 获取建议 → 人工采纳或拒绝 → 点选另一位居民继续。下一轮只包含最近 8 轮已采纳的讨论，不自动共享私人聊天记忆；采纳不会修改岛屿、调用 MCP 或执行链上交易。

云端沿用 `LlmService`；本地 Runner 使用官方 TypeScript SDK `0.2.2-rc.1` 启动同版 Harness，加载 `sdk-minimal` 和 Island discussion bundle。通过运行时测试确认该组合发给模型的工具列表为空。Harness SDK 要求 Node 24.9+，独立于现有 Node 22 API；没有把 Harness 塞进 Nest 进程，也没有在生产服务器启动常驻沙箱。

## 存储和执行协议

新增可前向兼容的 `0025_collaboration_runner.sql`：讨论、轮次、设备凭据哈希和独立使用计数。现有角色记忆表保持不变。永久动物实例/NFT UUID 映射仍未实现；讨论轮次引用已由 NpcService 验证的旧角色身份。

`/api/collaboration` 的管理/讨论接口使用登录会话并拒绝访客。只允许岛主本人创建、查看和操作自己的讨论。`/api/collaboration/runner` 是独立 WebSocket 通道，仅接受设备 Bearer token，拒绝浏览器 Origin；每帧重新检查设备所有者、撤销状态、有效期和连接版本。所有 HTTP 结果 no-store。WS 协议为 v1，仅 claim、heartbeat、complete、failed。

一个讨论只能有一个 queued/running/review 轮次，一个设备只能执行一个 running 轮次。租约为 45 秒，心跳每 5 秒，任务最长 5 分钟；Runner 最多等待 4 分钟后关闭 Harness。断线/过期 running 任务转为 unknown，绝不自动重新排队；queued 任务 24 小时后取消。任务 UUID 幂等，完成回执须带相同连接版本与租约，重复相同回执不会再次写入。删除讨论后拒绝旧回执；设备撤销后拒绝任何新领取及回执。

每账号最多 30 个讨论、5 台有效设备、5 个待办、每日 60 轮，每讨论最多 40 轮。使用计数独立于讨论记录，删除讨论不恢复当日额度。设备凭据有效 7 天，仅创建时返回明文；Runner 文件 0600。模型子进程仅收到必要环境与本机 DeepSeek key，不继承 Island token、数据库连接串或其他应用凭据。

## 代码入口与使用

- API：`apps/api/src/residents/agents/collaboration.ts`、`runner-socket.ts`。
- UI：`open/apps/web/src/animals/ResidentCollaboration.tsx`，由动物档案的“协同”页签进入。
- 共享协议：`open/packages/contracts/src/collaboration.ts`。
- Runner、bundle 和安装步骤：[Runner README](../open/packages/island-runner/README.md)。
- 锁文件：根目录维护全部依赖，通过 `node scripts/sync-open-lockfile.mjs` 投影公共依赖闭包到开源仓库，不复制私有 importer。SDK 和运行时固定版本，不能直接使用 npm latest。

发布时先备份，再运行正常数据库迁移并同时发布 API/Web；Nginx `/api/` 须透传 WebSocket Upgrade，现有生产配置已为 presence 配置此项。Runner 安装在用户电脑或单独受控执行节点，不需要替换现有 API Node 版本。实现阶段没有修改生产；随后已按上述流程发布 API/Web、执行迁移，见 docs/47。尚未发布 npm 包或提交官方插件市场。

## 实现阶段验证记录（发布补充见 docs/47）

- 本地：前后端类型检查、154 项 Vitest、24 项居民/模型/链状态测试、API/Web 构建、路由鉴权静态检查通过。
- 隔离 PostgreSQL：新协同 5 组测试通过，覆盖云端两角色讨论、人工采纳、账号隔离、设备撤销、UUID 幂等、租约过期、重连、删除后拒绝旧结果和真实 WS。完整集成回归初跑 93 项中 91 通过，2 项因测试包遗漏 grant-admin 脚本失败；补齐脚本后重跑所在文件 29 项全部通过，累计覆盖 93 项。
- Harness：Linux x64 / Node 24.21.0，4 项 Runner 测试通过，使用真实 SDK/运行时与本地模型响应夹具，确认零可调用工具和正常退出。跨平台复制测试依赖时补齐了上游 Linux 原生 optional packages；用户应在目标操作系统通过锁文件安装。
- 实现阶段未验证：实际浏览器布局/点击、用户电脑实际模型凭据与 DeepSeek 上游调用、线上反向代理完整链路。当时本机监听与浏览器宿主不可用；本次发布通过远端隔离环境补充验证，范围与限制以 docs/47 为准。

## 后续扩展边界

本版是人主持的按轮讨论，尚非无人值守多 agent 群体调度。后续可在同一任务/回执协议上增加受权工具提案、人工批准执行、MCP 能力快照、独立执行节点的沙箱池、预算计量及稳定动物实例身份。云端 Harness 执行池、常驻本地 agent、从 Harness UI 主动操作 Island 的工具插件与官方生态发布尚未实现。私人记忆的跨端授权与撤回须单独设计，不通过复制整个对话库实现。

依据：[DeepSeek Harness SDK](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/sdk/client)、[SDK minimal profile](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/bundle/sdk-minimal)。本版没有直接依赖 `dsh-superagent-prototype` 的 GitHub 工单执行器；复用的是事件、受控执行和回执的协作思路。
