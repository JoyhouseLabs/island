# Island × Harness Desktop：插件接入与居民编排方案

日期：2026-11-08。状态：设计方案，未实现、未安装或发布插件。本次依据官方文档与当前 Island 代码制定；Desktop 真机兼容性与插件生命周期仍须原型验证。线上仍是 [docs/46](46-harness-collaboration.md) 的受限讨论 Runner。

## 1. 产品决定

新增第二种接入方式：用户在自己的 DeepSeek Harness Desktop 安装 Island 插件，连接岛屿，把居民绑定到该 Desktop 内的专用会话。Island 提供三维角色、多人讨论与任务界面；Desktop 提供用户已配置的模型、工具、技能、MCP 和本地执行环境。保留独立 Runner 作为后台运行方式，两种入口共用任务协议。

“接入整个生态”指复用 Harness 的插件机制，不逐个重写工具，也不承诺所有第三方插件立即兼容。已安装、已启用、适用于当前会话且获准使用的工具，才可成为居民能力。只提供 Desktop 界面的插件不自动变成模型工具，其界面也不自动复制到 Island。

Super-Agent 放在**可选的自主编排层**：判断事件是否需要处理、组织任务及跟踪执行。Island 服务端保留任务归属、账号权限、设备分配和结果账本；Harness 保留实际执行。第一阶段插件不依赖 Super-Agent，先完成用户直接给居民派任务的闭环。

## 2. 官方事实与适配结论

| 已核实事实 | 对本方案的影响 |
|---|---|
| Harness 用 Cordis 插件组合模型、工具、会话和 Agent 循环；bundle 是插件配置与代码的分发形式。[架构](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md) | Island 应成为运行于 Host 内的 bundle，复用原生服务；不在 Desktop 内再次启动独立 SDK 子进程。 |
| Desktop 自己管理运行时及 desktop profile；CLI 与 Desktop 不共享插件激活和可执行依赖。[Desktop](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md) | 通过 Desktop 插件管理入口安装。现有 Runner 的依赖安装不等于 Desktop 已安装 Island 插件。 |
| 插件变更可影响同一 profile 的全部会话；Host 插件在进程内执行。[插件管理](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/boot/plugin-manager/README.md) | 按居民限制工具可见性和执行权限；会话、工作目录不称为安全沙箱。不能靠远端任务悄悄安装插件。 |
| Session 日志可保留上下文，但持久化需要存储后端。[会话](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/session/README.md) | 复用 Desktop 的持久化组合，验证退出重启后的恢复；另行设计居民长期记忆。 |
| 工具注册支持按 Agent 限制与 allow/deny/ask 策略。[工具](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/tools/README.md) | 能力目录来自运行时，权限在执行处检查；不能只把工具名称写进提示词。 |
| dsh-superagent-prototype 是面向一个 GitHub 仓库的主动编码 Agent bundle；作者明确标记为研究原型，且不等同文章中的完整系统。[README](https://github.com/deepseek-ai/dsh-superagent-prototype) | 借用编排模型，先做适配验证；不直接把原型作为生产调度服务。 |
| 原型包含 Source、Trigger、Eval、Mandate、Ticket、Assignment，并由 Assessor/Executor 分工；支持新增 Source。[领域模型](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/001-domain.md)、[架构](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/007-architecture.md)、[Source 扩展](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/008-cookbook.md) | 评估 Island Source 作为事件入口；原型内部接口、仓库上下文和恢复规则须适配，不能假设仅加 Source 就能支持多居民。 |

上游仍在快速迭代。实现时固定 Desktop/Harness 版本和上游 commit，记录兼容矩阵；现有 Runner 的 0.2.2-rc.1 不自动等于所有 Desktop 版本均兼容。本文 API 名称之外的协议字段、插件包名均为 Island 拟议设计。

## 3. 职责与部署位置

```mermaid
flowchart TB
  U[人在 Island 或 Desktop 发起任务] --> I[Island 服务端：身份、任务、设备租约、讨论记录]
  I <-->|出站 WSS 建立的双向通道| B[Desktop 内的 Island 插件]
  B --> D[直接派给指定居民]
  B --> O[可选：Super-Agent 编排适配器]
  O -->|拆解建议与子任务登记| I
  O --> H[居民专用 Harness 会话]
  D --> H
  H --> T[已启用的工具、Skills、MCP]
  H --> M[本地上下文与居民记忆]
  H --> B
```

| 层 | 负责 | 权威范围 |
|---|---|---|
| Island 服务端 | 岛主/居民身份、任务 DAG、依赖、设备租约、预算预留、对外结果与人工采纳 | 谁拥有任务、哪台设备可以执行；一个 Assignment 同时只有一个执行者 |
| Island Desktop 插件 | 配对、能力发现、会话映射、任务投递、事件与成果回传、停用 | 把已授权任务交给本机 Harness；不自行创造账号权限 |
| 可选编排器 | 评估事件、提出计划、选择居民、建议新任务、汇总结果、提出阻塞问题 | 只能在服务端已委派的目标和额度内编排；子任务先登记再启动 |
| Harness 运行时 | 模型循环、工具调用、会话、上下文压缩、本地权限与人机问答 | 是否真正允许本机动作，动作实际结果 |

任务账本与租约采用确定性逻辑；需要模型判断的规划才进入编排 Agent。初期最多一个编排器服务一台设备上的指定岛屿目标，不给每只动物另起一个总调度器。跨设备任务由 Island 分发，本地编排器不直接调用另一台设备。

用户明确指定动物时走直接执行；用户说“你们一起安排岛上的一天”时，可选择让主持居民编排。主持者是一个可更换角色；执行居民仍保留各自身份、技能与记忆。

## 4. 用户流程与界面

1. 在 Desktop 插件管理页安装拟议的 `@island/dsh-plugin`，打开插件的“连接 Island”。包尚未发布，不提供伪可用的安装命令。
2. 插件生成短时配对请求；用户在已登录的 Island 页面确认设备、岛屿及可参与居民。服务端绑定账号，Host 保管凭据，模型与浏览器渲染层不读取明文凭据。
3. 在 Desktop 为居民选择工作目录、模型和可用能力。默认新建专用会话，不自动接管用户现有私人聊天；已有会话须显式选定。
4. Island 动物卡显示“我的 Mac · Harness Desktop”、实际可用能力、当前任务、等待回答/许可、成果和共享记忆。缺失插件显示原因及前往 Desktop 配置入口。
5. 用户派任务后，岛上显示准备、调用工具、等待人、完成等状态。Desktop 可查看原生详细过程；Island 接收任务相关摘要与明确共享的成果，不上传整机文件、凭据或全部私人会话。
6. Agent 提问可在两端回答；第一份有效回答生效。需要本机原生许可的动作初期只在 Desktop 确认，Island 显示“请到 Desktop 确认”，不伪造审批成功。
7. 停用、撤销或退出 Desktop 后显示离线。关闭窗口是否仍运行以 Desktop 实际 Host 状态为准，不据窗口状态推断在线。

## 5. 居民身份、会话和记忆

长期绑定需要稳定 `residentId`，不能用姓名或物种充当唯一标识。现有动态 `speakerKey` 尚未有永久动物 UUID/NFT 映射；P0/P1 必须明确存档迁移和旧角色匹配。无法唯一匹配时要求重新绑定，不能把旧记忆自动分给同名新动物。NFT 铸造不是 Desktop 接入前提。

拟议本地映射为 `(accountId, worldId, residentId, workspaceId) → residentBinding`。其中包含角色配置版本、记忆命名空间、默认模型、能力规则，以及多个 `taskId → sessionId` 映射。每个任务有自己的持续会话；同一居民跨任务通过长期记忆保持连续性，避免多个任务并发写入一个对话。初期每居民同时一个任务，设备并发默认 1。

- 短期记忆：任务会话、进行中的计划和工具结果，使用原生持久化/压缩机制，重启后恢复。
- 长期记忆：本地独立存储偏好、已确认事实和完成经历，带来源、时间、版本及删除入口；规划和推测不能直接写成事实。
- 云端共享记忆：沿用现有居民记忆体系，按明确范围读取和写回摘要；不自动镜像本地全量日志。
- 多居民协作：共享任务上下文及已公开成果；其他居民的私人记忆不因同一任务自动可见。
- 同步：每条记忆有稳定 ID、revision、来源与删除标记，删除不因下一次同步重新出现；冲突保留可审查版本，不盲目覆盖。

会话限制不隔离第三方 Host 插件的进程权限。多人不互信、需要强隔离时，选独立执行节点/进程与 OS 沙箱；不把同一 Desktop 的多个居民称为多租户安全沙箱。

## 6. 能力与任务协议

插件上报的是当前居民会话可用能力快照：运行时版本、插件标识/版本、工具标识与参数 schema 摘要、权限状态和更新时间。区分“安装了”“启用了”“本居民可调用”“已成功执行”。Skills 是指引与流程，不等同新的工具权限；MCP 的凭据和连接留在本机。

准入取交集：用户允许的设备范围 ∩ 居民能力配置 ∩ 当前任务授权 ∩ Harness 实际可用能力。执行时再次校验，插件更新导致能力变化后刷新快照。对于无法在会话级限制的插件，标为共享能力并说明影响；不能以 UI 勾选冒充隔离。

现有 WSS v1 只支持 claim/heartbeat/complete/failed，无法承载完整流程。拟议 v2 增加版本协商、capability snapshot、progress、question/answer、approval 状态、artifact、cancel/ack 和恢复对账；旧 Runner 继续 v1，不能收到执行型任务。Desktop Host 使用出站连接，保留服务端对浏览器直接使用设备 token 的拒绝。

拟议执行任务字段：`taskId`、`parentTaskId`、`residentId`、`deviceId`、`sessionBindingId`、`assignmentId`、`leaseEpoch`、`policyRevision`、输入引用、能力需求、预算与截止时间。回传包含 Assignment、递增序号、事件 ID、成果摘要和执行凭据。真实工具输出与模型自述分开，未知结果不标完成。

状态分开管理：任务从 queued 到 running / waiting_user，再到 completed / failed / cancelled / unknown；讨论结果另外保留 review / accepted / rejected。执行完成不等于用户采纳，采纳讨论也不等于批准新动作。等待人工回答使用独立截止时间，不直接沿用 v1 的四分钟执行超时。

设备断线后，服务端撤销旧执行租约，插件在租约过期后不再启动新动作。已启动的外部动作可能不能立即取消，须记录 unknown 并对账；不自动换云端重做。恢复先检查本地持久记录、事件游标和副作用回执，再由当前授权决定继续。传输允许重发并去重，不声称外部动作天然 exactly-once。取消只有得到运行时确认后才显示已停止。

## 7. Super-Agent 的适配方式

第一层借鉴其领域模型：Island 事件是 Source，人的请求或明确启用的规则产生 Trigger；评估决定是否形成工作项，工作项再绑定执行会话。将可理解的“为什么接单、谁在处理、需要谁回答”显示在岛上。

第二层做可替换接口：在 Island 插件内部定义 `assess`、`proposePlan`、`observeReport`、`stop` 等编排接口（拟议名称），分别可接简单直接派发、Island 原生策略或 Super-Agent 适配器。即使上游原型发生变化，设备协议和居民记忆也不随之更换。

第三层验证上游 bundle：编写 Island Source 原型，并检查它的仓库绑定、准备命令、worker 会话归属、主会话提示词和 Source 注册方式。原型 Cookbook 使用内部模块，不视为稳定第三方 SDK；如需修改内部代码，用固定 commit 的独立适配分支，保留 MIT 许可及变更记录，不在 Island API 内嵌一份原型 SQLite 调度器。

映射必须显式持久化：Island `taskId/assignmentId` ↔ 上游 `Ticket/Assignment/Session`。上游可跟踪本地执行，但跨设备归属仅由 Island 决定。禁止两套逻辑同时自动重试同一个动作；上游恢复和重试必须经过 Island 当前租约与幂等检查。适配不了这些约束时保持原型禁用，只复用设计。

自主程度按岛主选择逐步开启：手动指派 → 主持者提出计划、人采纳 → 在既定规则、额度与工作范围内自动执行。每个父任务对子任务统一计数、预留预算，限制深度与轮数；不因居民相互发消息无限生成新任务。天气、生态或定时事件是后续显式启用的触发源，本阶段不创建定时任务。

## 8. 分阶段交付与验收

| 阶段 | 交付 | 必须通过的验收 |
|---|---|---|
| P0：Desktop 接口原型 | 锁定一个 macOS Desktop 版本；最小插件在 Host 内创建专用会话、送入任务、订阅事件、显示面板并卸载清理 | 实际 Desktop 加载；一个真实模型回合；一个可控工具调用；取消与提问；重启恢复；无重复独立 Harness 进程。记录每个实际入口，未验证接口不进入承诺。 |
| P1：单居民闭环 | 稳定居民绑定、配对与撤销、WSS v2、能力快照、过程与成果回传；保留旧讨论模式 | 同一账号两端看到同一任务；真正调用已安装工具；仅收到本任务事件；断线/重启无重复副作用；双端回答去重；跨账号访问拒绝；撤销停止领取。 |
| P2：多居民与记忆 | 独立任务会话、长期记忆、共享摘要、目录绑定、可配置技能；设备并发按实测开启 | 两居民事实与私人记录互不串用；跨任务记忆可检索/修改/删除；能力变更生效；工具权限拒绝真实生效；相同目录写冲突排队。 |
| P3：Super-Agent 实验 | 可关闭的 Island Source/编排适配器；一个主持者组织两个居民完成小目标 | 一次触发只生成一组任务；子任务先登记；预算统一扣减；计划与执行结果分离；追问/暂停/恢复可用；本地与云端不重复调度。 |
| P4：生态发行 | 插件包与安装文档、版本矩阵、升级/回退说明；按实际平台扩充测试 | 干净 Desktop 安装；兼容升级与卸载；存储保留与删除行为明确；macOS/Windows 分别真机验证后才声明支持。 |

首个端到端示例：用户请水伊布和橘米规划岛上一天；水伊布使用已授权的本地资料工具整理约束，橘米提出活动方案，主持者发现缺失条件后向人提问，最后生成一份可查看的共同计划。为测试使用专用目录和夹具文件，不改真实岛屿存档。通过后再逐项接入岛屿动作与外部工具。

## 9. 拟议代码位置与本次记录

- `JoyhouseLabs/deepseek-harness-joyhouse` 的 `joyhouse/plugins/island/`：公开 bundle 的唯一源码位置，计划包含 Host 桥接、Desktop 面板、居民会话适配；同一产物可独立安装或随 Joyhouse 发行版内置。2026-11-08 用户确认建立发行仓库后采用此位置，取代原先放在 `island-open` 的拟议位置；当前已有本地 Host 服务原型，面板和联网桥接未实现。
- `open/packages/contracts/`：版本化设备协议、能力与任务事件 schema。
- `apps/api/src/residents/agents/`：设备配对、任务租约/事件、居民绑定与编排接口；沿用 Nest/PG。
- `open/apps/web/src/animals/`：动物能力、任务进度、人工问答与成果界面。
- 现有 `open/packages/island-runner/`：保持讨论 v1；后续按同一 v2 协议演进，不作为 Desktop 插件的子进程。

本次仅完成官方资料核对、方案及项目入口/长期约定更新；没有安装 Desktop 插件、改执行协议、修改线上服务或运行自主任务。文档相对链接及补丁空白检查完成后记录在交付回复；实现测试在上述各阶段执行。

上述为方案最初建立时的记录；同日继续实现的结果见第 11 节。

## 10. Joyhouse 发行仓库与统一实施计划

用户确认在 JoyhouseLabs 建设 `deepseek-harness-joyhouse`，基于官方仓库派生，保留独立插件分发与少量品牌/发行补丁。统一里程碑、跨仓库依赖和任务清单放在新仓库 `JOYHOUSE.md`、`joyhouse/roadmap.md` 与 `joyhouse/backlog.md`；本页继续记录 Island 侧的接口方案。现有生态协同、身份和记忆能力的发布记录仍以本仓库为准。

当前已在本项目 `.local/deepseek-harness-joyhouse` 准备官方基线工作副本与上述文档；GitHub CLI 网络连接受限，GitHub 插件尚未连接，远端仓库创建和推送尚未完成。正式远端入口须在实际创建并核验提交后补充，不能把配置了 origin 当作已建仓库。

## 11. 2026-11-08 本地 Host 原型

在上述工作副本实现 `@joyhouse/dsh-island` 未发布原型，针对官方 `0.2.2-rc.1`。插件直接创建 Host 原生 Agent，拥有每任务 Session、本地任务索引和独占锁，委托原生工具与问答，支持取消、超时、显式继续和中断状态检查；没有另起 Runner 或 SDK 子进程。

测试由官方 SDK 在临时目录启动隔离 Host，模型和回答使用夹具，工具实际读取测试文件。构建通过，两个测试通过；两份并行独立进程各 2/2 通过。真实 Desktop、真实模型、生产设备通道均未验收或发布。插件 README、完整验证记录和 M2 身份/协议草案分别位于新仓库 `joyhouse/plugins/island/README.md`、`joyhouse/m1-host-validation.md`、`joyhouse/m2-protocol-draft.md`。

当前 GitHub 访问仍被环境限制；没有找到可启动的官方 Desktop。根仓库文档门槛因依赖下载被 EPERM 拒绝而中止，不能视为通过。原始官方 checkout 的 reset 也仍受目录写权限限制，新副本不代表原目录已清理。当前 Island 线上继续使用 v1，不因本地原型而改变执行权限。

## 12. 2026-12-03 远端核验与公开状态

用户要求把开源的仓库公开。核验结果和做法如下；本节取代第 10 节「远端仓库创建和推送尚未完成」的说法。

- **私有仓库** `JoyhouseLabs/deepseek-harness-joyhouse` 已存在（私有，最近推送 2026-11-25），是 Joyhouse Life OS 桌面产品的内部工作区：`main` 在 `567dd38`（2026-11-13），另有 `creator-pipeline` 和四个 `codex/*` 分支，共 462 个提交。它不是第 10 节设想的插件仓库——远端任何分支上都没有 `joyhouse/` 目录；第 10、11 节说的统一计划、`joyhouse/plugins/island/` 原型、`roadmap.md`、`backlog.md` 和 M1/M2 文档只在本机 `.local/deepseek-harness-joyhouse` 工作副本的本地分支 `joyhouse`（`a457b9a`）上，从未推送，目前只有这一份。
- **全历史审阅**（6 个分支、2656 个文件版本，两遍规则扫描加逐个阅读部署、迁移、证据、工作流文件）：没有密钥、令牌、私钥或个人数据。但有生产服务器的部署记录（主机 `116.62.105.150`、root SSH、版本目录、nginx 配置、systemd 单元、备份快照路径）、生产数据库 `joyhouse` 与 `smartstudy` 的表清单与行数、四个线上服务单元名、指向几个私有仓库和本机路径的内部说明（`AGENTS.md`、`docs/migration/`、`scripts/migration/`、`services/library-sync/deploy/`），并且 Joyhouse 自己的代码没有许可证文件（上游部分有 `apps/desktop/LICENSE` 的 MIT）。所以先没有把它原样公开（随后用户决定公开，见本节末尾）。
- **公开的是新建的快照仓库** `JoyhouseLabs/joyhouse-harness`（公开，2026-12-03）：从私有仓库 `main` 的 `567dd38` 导出，单个提交 `e39cea1`，不带历史；上游 submodule 仍锁定 `ddac9676`。导出时去掉 `AGENTS.md`、`docs/migration/`、`scripts/migration/`、`services/library-sync/deploy/`、`docs/{cloud-migration-plan,workos-integration,workspace-migration,plugin-registry-plan}.md` 和 `docs/upgrades/`，并把九个文件里指向内部资料的路径和链接改写（README 开头注明这是公开快照）。推送后用未登录方式下载复核，内部标记为零；公开仓库的 CI（产品工作区的 `pnpm check`、桌面 Rust 检查与测试）在这个提交上通过。
- **许可证未定**：用户没有回答公开方式和许可证的问题，所以公开仓库里 Joyhouse 自己的代码暂不声明许可证（README 如实写明「声明之前仅供参考，不授权使用」）；仓库名 `joyhouse-harness` 是可改的默认选择。两者由用户决定。
- 没有发布安装包，也没有打版本标签。
- **2026-12-03 稍后，用户看过上面的清单后决定三个仓库都公开**：`deepseek-harness-joyhouse` 连同全部历史原样改为公开（上面列的运维资料随之公开，用户知情）；为此建的快照仓库 `joyhouse-harness` 因此多余（导出脚本已从本仓库删除；删除远端仓库需要 `delete_repo` 权限，当时的令牌没有，仓库还在，待用户在 GitHub 上删除）；本仓库 `island` 也改为公开。公开前同样核对了 `island` 的全部历史（8 个分支、159 个提交、1335 个文件版本）：没有密钥、令牌、私钥、真实邮箱或手机号进入 Git，GitHub 上没有拉取请求、议题、wiki、Release 或 Actions 机密；`docs/`、`scripts/`、`infra/` 里的服务器地址、备份路径和发布步骤随之公开。`island` 和 `deepseek-harness-joyhouse` 都还没有声明许可证。
