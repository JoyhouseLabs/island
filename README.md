# 心灵家园 · Island

一个以 React、R3F 和 Three.js 为基础，支持云端家园、在线内容包与创作者扩展的个人岛屿世界。

当前生产版本：**物理测试版 + 水伊布与物种注册表 `20261027-vaporeon-v1`**（API、Web、管理台同版，2026-10-27 已上线，见 [水伊布与物种注册表上线记录](docs/31-vaporeon-registry-release.md)；上一版 [物理测试版发布记录](docs/30-physics-production-release.md)）。正式家园切换新物理协议，迁移至 `0038`，每个 API 进程最多 2 个活跃房间、每房间最多 4 人。保留既有账号、Credit/微信支付、购买记录和学习/训练；不导入旧世界。入口为 https://app.joyhouse.chat/island ，授权仍接入 auth.joyhouse.chat。真实微信登录后的物理体验及手机真机表现待用户试用，不宣称完整负载和所有规划功能已完成。

## 仓库组成：闭源服务端 + 开源客户端

本仓库（`JoyhouseLabs/island`，私有）只保存服务端、管理台、数据库、部署配置和设计文档。客户端与共享规则在独立的开源仓库 `island-open`，以 git 子模块挂载在 `open/`：

| 位置 | 仓库 | 内容 |
|---|---|---|
| `open/apps/web` | 开源 | React 界面、R3F 场景、音频、草稿与同步客户端 |
| `open/packages/contracts` | 开源 | 接口协议与 Zod 运行时校验 |
| `open/packages/world-core` | 开源 | 确定性生成、摆放规则、成长与行走 |
| `open/packages/physics-core` | 开源 | Rapier 运行核心、角色、房间规则及预测/插值 |
| `open/scripts/prepare-assets.mjs` | 开源 | 核心素材准备 |
| `apps/api`、`apps/admin`、`packages/database`、`infra`、`scripts`、`e2e`、`docs` | 闭源 | 服务端、管理台、迁移、部署、端到端测试与设计 |

pnpm workspace 同时包含两边，`workspace:*` 依赖不变；只在本仓库根目录执行 `pnpm install`，不要在 `open/` 里单独安装。修改客户端时在 `open/` 内提交并推送开源仓库，再回到本仓库提交子模块指针。Dependabot 每周检查子模块更新并开拉取请求，由本仓库的 CI 验证后再合并。开源仓库不得引用本仓库的代码、配置或密钥；安全与权益检查一律在服务端完成，不依赖代码不公开。

服务端不读取子模块目录。`pnpm assets:prepare` 在开源仓库生成素材后，复制到 `data/core-assets`（可用 `CORE_ASSETS_DIR` 改位置），API 只从这里提供狐狸模型和声音。

`.gitmodules` 使用相对地址 `../island-open`，开源仓库推送到 `JoyhouseLabs/island-open` 后，新克隆即可解析。拆分前的完整状态保留在标签 `pre-split-2026-10-21`。

## 本地运行

需要 Node.js 22.12+、pnpm 10、PostgreSQL 16 命令行工具（`initdb`、`pg_ctl`、`psql`、`createdb`）。首次克隆使用 `git clone --recurse-submodules`，已有克隆执行 `git submodule update --init`。在本目录运行：

```bash
pnpm install
pnpm db:local
pnpm db:migrate
pnpm assets:prepare
pnpm dev
```

打开 **http://localhost:5178/island**（根路径 `/` 会跳转到主岛）。花园可直接访问 **http://localhost:5178/garden**。API 在 `127.0.0.1:3001`，通过 Vite `/api` 代理访问；健康检查为 `/api/health`。端口 5178 用于避免与本机已有的 5173 服务冲突。`PUBLIC_ORIGIN` 必须与访问页面的 origin 一致，否则写操作会被拒绝。

`db:local` 仅管理项目 `.local/postgres`，监听 `127.0.0.1:15432`，创建 `island` 和 `island_test`，不会修改已有 PostgreSQL 实例；首次运行从 `.env.example` 生成 `.env`。此集群采用仅本地开发的 trust 认证，不可用作生产数据库。停止时先对 `pnpm dev` 按 Ctrl+C，再执行 `pnpm db:stop`。

也可使用 `infra/compose.yaml` 的 PostgreSQL 容器（与原生方案二选一），按其中密码修改 `.env` 的数据库 URL，并手动建立 `island_test`。生产使用独立数据库、HTTPS 和正式身份配置。

语音对话需配置阿里百炼（DashScope）key：`.env` 里设 `ASR_API_KEY`（识别模型默认 `qwen3-asr-flash`，可用 `ASR_MODEL` / `ASR_BASE_URL` 覆盖）；朗读合成默认沿用 LLM 链路的 `/audio/speech`，设 `TTS_PROVIDER=dashscope` 可切到阿里原生 cosyvoice（此时 `TTS_API_KEY` 用同一阿里 key，`TTS_MODEL` 例 `cosyvoice-v3-flash`）。未配置时对应入口自动隐藏，其余功能不受影响。

首次 `assets:prepare` 从固定版本的 Khronos 示例仓库下载狐狸 GLB，生成原创环境声与 SHA-256 清单，并复制到 `data/core-assets`；之后资源由本地 API 提供，无需再连接外网。素材归属见 [CREDITS](open/apps/web/public/assets/CREDITS.md)，界面“关于这座岛”也展示署名。

## 可以体验的内容（物理测试版）

本轮按全新开发启用 Rapier，使用 `schemaVersion: 4`、`physicsVersion: 1.0.0`，不导入旧世界。本版本已切换线上，实际验证与边界见 [物理测试版发布记录](docs/30-physics-production-release.md)；分阶段实现与验证保留在 [实施记录](docs/29-rapier-implementation.md)。

- `/island` 是账号默认家园；十二个主题子场景、`/worlds` 和参观链接共用账号会话，另有 `/playground`、`/building-yard`、`/physics/online`。场景切换先保存，失败留在原场景。
- 地形、设施、家具和造物共用可见几何与碰撞。支持行走、跳跃、受限推动/拿起/放下/轻抛、桌面承载、坐下与安全起身；服务端模拟并保存在线房间，客户端预测角色、插值物体。
- 布置中可放置基础物品、购买家具、组合方块/球/圆柱并保存作品版本；支持跨场景库存、光源、座面、正文装置、开关/压力板/门连接、世界包导入导出与导入备份。作品定义与实例分离，复制世界不复制购买权益。
- 花园和种植园支持三阶段手动生长；书屋连接阅读、笔记与学习；恐龙公园支持观察导览和外围探索。外围探索与已安装的小天地为个人漫游，没有多人建造。
- 账号形象、背包、星星、帽饰和小狼兑换、采集、图鉴及拾取提示音已接入。内置房间由服务端验证采集位置；个人小天地与外围由本地物理判断接触，服务端验证目录、权限、冷却及回执。
- 居民与狐狸支持脚本问候和深聊，同房间玩家可发快捷短语。水伊布住在东侧池塘边（主岛与池塘分区各一份活动范围），会走到水边低头“喝水”，可点击抚摸、走近对话；全部物种资料集中在开源包的 species 注册表。天气与昼夜是本地预览。动物是视觉角色，不具备权威碰撞或完整生态；季节视觉、许愿星灯、发布小天地动物活动仍待补齐。
- 通行与碰撞注册表（2026-10-26 自主线合入，未随发布上线）：经典行走场景中物体能否穿过统一由 `world-core` 的 `surfaces.ts` 注册表声明——草丛、花朵、地毯可穿行，树干、石头、灯柱、建筑阻挡，长椅、桌子、木箱可跳上、长椅可坐。场景静态物（井、花架、栅栏、温室、木箱等）的碰撞与渲染共用 `statics.ts` 一份数据表，不再手工双写坐标。随之修复：岛上栅栏整段真实挡住（原先中部可穿过、个别圆挡点悬空），长椅按完整 4 × 1.4 座面碰撞且坐上高度正确，野餐垫木箱、苗圃工具屋和恐龙拱门立柱从可穿行改为阻挡，广场花架下恢复可通行，主岂数建筑、图书馆落地灯等坐标改为从特性表派生。新增物体类型必须先登记注册表（编译期强制）。

本地应用迁移至 `0038_exploration_forage.sql`，设置 `PHYSICS_ENABLED=true`。`PHYSICS_MAX_ROOMS` 默认 2，允许 1–8，表示每个 API 进程的活跃房间上限；每房间最多 4 人、32 个动态物体。该上限是入场保护，不是所有组合负载已通过的承诺。`PHYSICS_MAINTENANCE=true` 保持新入口并暂停物理请求，支付和学习可继续；故障时不要通过关闭物理开关退回旧写入体系。

物理启用后旧 `/api/worlds` 写入返回 `WORLD_UPGRADE_REQUIRED`。发布脚本在停服和备份后归还旧岛家具占用，保留账号、购买权益、Credit/订单、学习以及旧世界只读记录。旧碰撞代码和旧表的彻底删除仍待后续收口；它们不用于新入口的运行或存档迁入。

管理员用 `scripts/grant-admin.mjs` 授权；生产不开放开发登录，不伪造生产会话。正式微信扫码/授权、真实模型体验以及 iOS/Android 微信真机验收由真实用户完成。水面没有浮力模拟，没有无限可破坏地形、任意脚本或离线自动生态。

## 学习中心（已上线）

新增独立学习主页 `/learn` 与学习播放器 `/learn/sessions/:sessionId`。开启 `LEARNING_ENABLED=true` 后，可以从林间书屋进入任务，完成活动再返回原家园和书屋位置。学习页不加载家园；几何实验按需挂载独立小型三维 Canvas，离开活动即卸载，学习首页与其他活动保持轻量。

首个课程为“小猫造型实验室”的形状探索篇：观察、计数、调整小猫头宽与配色、记录发现。活动完成或点击保存后同步到 PostgreSQL；未提交输入保留本机草稿。进度按账号隔离并固定课程版本，服务端校验活动顺序、答案与重复提交；完成后收藏作品和探索纪念。管理台 `/lessons` 支持课程编辑、预览、发布新版与停用。

需要迁移 `0018_learning.sql`，开关默认关闭。运行 `pnpm test:e2e:learning` 可在隔离测试数据库和独立端口验证完整流程。新增“几何与模型 · AI 基础”五课：认识立体、形成过程、特征识别、参数实验、从样例训练与继续训练。支持四种形体旋转观察、动画暂停/拖动、特征高亮、目标参数匹配及可保存的小模型训练实验；前三课自由探索，后两课按前置任务解锁。执行 `0020_geometry_learning.sql` 迁移后可从 `/learn` 进入，课程目标与教学边界见 [几何与模型课程系列](docs/18-geometry-ai-curriculum.md)。管理台支持系列、目标和新实验配置。

当前支持阅读、单选、小猫创作、三维几何和单参数训练实验；尚未接入原单文件课程的全部活动、任意 HTML 课程包、多次独立尝试、按人派课和游戏物品奖励。已于 2026-10-22 发布生产，可访问 [线上学习中心](https://app.joyhouse.chat/learn)。实现见 [学习中心首版](docs/15-learning-center.md)，实际迁移、备份和检查结果见 [全量上线记录](docs/19-learning-voice-production-release.md)。

## 岛屿小铺与 Credit（已上线）

新物理房间从「布置家园 → 岛屿小铺」使用 Credit 购买 12 款家具和装饰，购买后在新增物品中预览、旋转、摆放；支持移动、收起和保存，跨场景放置前先收起原件。每房间最多摆放 100 件，账号最多拥有 500 件。收起后物品仍归账号所有，导入或复制不复制购买权益。原训练中心生产版本的小铺路径见历史发布记录。

Credit 初始为零，与成长星星独立。支持微信 Native 扫码充值及可选 H5 支付，兼容现有商户 V2 和 V3；充值到账、家具扣分、购买订单和积分流水由服务端事务保存。游戏「积分与订单」和管理台 `/credits` 可查询记录。生产已启用正式微信 Native 扫码充值：6 元 / 600 Credit、18 元 / 1800 Credit、30 元 / 3000 Credit。商户配置已在服务器内部迁移，真实签名查单通过；新订单实际扫码付款尚需用户本人确认。H5 未启用，微信内 JSAPI 和自动退款未实现。

生产已应用迁移 `0021_shop.sql`，支付配置见 `.env.example`。隔离浏览器验证：`pnpm test:e2e:shop`；待确认充值核查命令：`pnpm credits:reconcile`。功能、事务约束、服务器只读检查与验证范围见 [岛屿小铺、Credit 与微信充值](docs/20-shop-credit-payments.md)。

## 系统化学习与训练（已上线）

学习中心新增 `/learn/programs` 训练入口，首批包含学生“空间几何与模型小工坊”和成人“情绪觉察与回应练习”，各六项活动。支持个人计划、多次独立尝试、提示记录、规则评估、补练变式、可调整日期的延后回顾和阶段报告。完成、跳过、使用提示与独立任务证据分别记录，不生成虚假的总能力分数。

整体评估后，推荐会追踪每项活动未解决的问题，按“多练习 / 回顾”偏好调整下一步；计划页分别显示完成、跳过和尝试次数。反馈指出具体特征或参数差异，回顾答错不推迟日期；跨设备冲突可预览、导出并选择恢复本机或保留云端。

学生复用 R3F 三维模型，增加平面示意、参数约束和预设塔顶/支撑组合；成人使用低强度虚构案例，可以跳过或暂停，不收集私人日记。AI 首版只从服务端固定引导中选择提示，不可用时自动保留固定提示，不由模型直接决定进度。文字解释质量、开放 AI 角色扮演、动态训练包管理台、全学段课程及真实训练效果仍待后续开发和试用。

生产已应用 `0022_training.sql` 并开启 `LEARNING_ENABLED=true`、`ADAPTIVE_LEARNING_ENABLED=true`，可访问 [线上训练中心](https://app.joyhouse.chat/learn/programs)。旧课程和学习记录保留；备份、固定发布范围与线上检查见 [上线记录](docs/27-training-production-release.md)。详情见 [首版实现与验证边界](docs/22-training-pilot-implementation.md)、[长期系统设计](docs/20-adaptive-learning-training-system.md) 和 [两个示范包内容规格](docs/21-training-pilot-packages.md)。浏览器专项命令为 `pnpm test:e2e:training`。本地类型检查、132 项单元测试、67 项隔离数据库集成测试与构建通过；桌面/手机学生完整流程、成人补练/暂停、跨设备草稿冲突恢复与偏好推荐共 5 项浏览器测试通过（手机为视口模拟）。

## 微信接入状态

**生产入口已改为统一授权：** 在 `app.joyhouse.chat` 登录，通过 `auth.joyhouse.chat` 网关完成扫码或微信内授权，再回到 app。下述直连微信方案保留为可选兼容；生产未启用直连微信凭据。当前平台登记的旧回调域名采用有效 TLS 的窄路径兼容转发，细节和真实验收状态见 [生产部署](docs/08-production-domains.md)。

已实现网站扫码与微信内 H5 授权的跳转、一次性 state + 浏览器 cookie 绑定、服务端 code 交换、内部身份关联和 HttpOnly 会话。空配置时界面明确显示“等待开放平台配置”。

真实联调需要配置 `.env.example` 中的微信 AppID、AppSecret、可回调的 HTTPS `PUBLIC_ORIGIN`、平台审核与域名白名单。只有同一开放平台下可信的 UnionID 才能跨应用关联；`WECHAT_PLATFORM_ACCOUNT_ID` 用于划定该关联范围。**本次没有真实微信凭据，未验证扫码授权成功。**具体前置条件见 [微信身份方案](docs/07-wechat-identity.md)。

场景菜单已通过本地类型检查、121 项单元测试、46 项集成测试与生产构建；`pnpm exec playwright test --config playwright.menu.config.ts` 使用构建产物验证桌面/手机菜单、恐龙公园参观、外围探索和存档（运行前先 `pnpm build`）。学习入口另经桌面/手机完整学习往返验证（共 10 项浏览器测试通过）。追加的建造专项复测受并行商店/支付开发中的契约导出与 API 构建不一致阻塞，未计作通过。以上为本地及隔离测试环境结果，未部署线上。

建造体验优化已通过本地类型检查、124 项单元测试、54 项隔离数据库集成测试及生产构建；桌面、手机、装置摆放、访客参观及断网/作品存档恢复 5 项浏览器流程通过，验证命令与已知日志见 [建造体验验证记录](docs/21-building-experience-and-creators.md)。未部署线上，微信真机尚待检查。

本次桌面跳跃在本地通过类型检查、121 项单元测试（含 20/30/60 fps 跳跃）、46 项隔离数据库集成测试及生产构建；三种桌子的浏览器测试覆盖跳上、持续站立、再次起跳与走下：`pnpm exec playwright test --config playwright.building.config.ts e2e/building-tables.spec.js`。未做线上验收。

## 验证与结构

GitHub CI 在 `main`、`codex/**` 分支推送及拉取请求时运行，分为基础检查、离线物理、数据库与在线物理、通用浏览器四组。CI 使用工作流中的独立测试数据库变量；测试所需功能开关和端口由测试配置显式提供，不依赖开发者本机 `.env`。修改工作流后先用 `pnpm exec prettier .github/workflows/ci.yml --check` 检查 YAML；云端任务全部结束后才能确认 CI 通过。

```bash
pnpm typecheck
pnpm test
pnpm test:integration
pnpm build
```

集成测试使用真实 `TEST_DATABASE_URL`，要求数据库名以 `_test` 结尾。覆盖身份隔离、来源校验、保存/重放、版本冲突、并发写入、租约接管/过期、无效摆放、资源哈希和生产禁用开发登录。不会清空开发存档。

| 目录 | 职责 |
|---|---|
| `open/apps/web`（开源） | React 界面、R3F 场景、音频、草稿与同步 |
| `apps/api` | NestJS/Fastify 身份、世界、资源接口 |
| `apps/admin` | 内容管理台 |
| `open/packages/contracts`（开源） | Zod 运行时校验、世界与 API 类型 |
| `open/packages/world-core`（开源） | 确定性生成、地形采样、保护区、生长、巡游路径、物体通行注册表（`surfaces.ts`）与场景静态物数据表（`statics.ts`） |
| `packages/database` | Drizzle 表定义与 SQL 迁移 |
| `scripts` | 专用数据库启动与迁移；资源准备在 `open/scripts` |

发布前另运行 `pnpm --filter @island/admin build`、`pnpm test:physics-worker`、`pnpm test:e2e:physics-online` 和 `node --env-file=.env scripts/test-physics-release.mjs`。后者只创建和销毁以 `_test` 结尾的独立数据库，验证空库、从 0022 升级和家具归还的预览/执行/幂等性。

运维现状：nginx 已配置 API/登录限流（见 `infra/nginx/`）；应用层各写路径另有内存滑窗限流；`infra/systemd/island-backup.timer` 提供每日数据库备份（`scripts/backup-database.mjs`，含转储校验与保留策略，需在服务器启用）；`/api/health` 返回运行时长、数据库延迟与迁移数等非敏感版本标识。仍缺：监控告警、会话/授权记录清理、CDN 内容版本。发布前改动需通过 `scripts/check-auth.mjs` 路由鉴权检查（已入 CI）。

发行包由 `scripts/package-production.mjs` 从两个已提交且干净的仓库打包，记录 commit、锁文件、WASM 和迁移哈希。线上验证使用 `scripts/check-physics-production.mjs`、既有支付/训练/通用检查；真实登录和手机操作与自动检查分开记录。

## 设计文档

- [物理测试版发布与恢复](docs/30-physics-production-release.md)：固定发行、备份、开关、容量与实际线上检查。

- [Rapier 实施与验证记录](docs/29-rapier-implementation.md)：公共物理核心、本地试验场、当前测试与未完成范围。

- [Rapier 物理系统引入计划](docs/28-rapier-integration-plan.md)：按全新开发统一物体、角色、建造、在线物理与保存；包含八阶段实施、验收、旧数据与文档清理及发布方案（实施中）。

- [训练中心上线记录](docs/27-training-production-release.md)：两个示范包、实际发行基底、备份迁移、配置保留与线上验证。

- [装置编辑与访客标签修复上线记录](docs/25-device-editor-production-release.md)：固定生产基底、前端独立发布、备份与验证。
- [Island 结构审查与改进计划](docs/26-architecture-review.md)：权限撤销、草稿恢复、CI、同步状态机、场景定义、容量和发布可追踪性；含隔离复现实验。

- [造物交互](docs/24-creation-interactions.md)：部件碰撞、坐站、灯光、模板和兼容保护（本地实现，未发布）。

- [物品工坊第一版](docs/23-creations-workshop.md)：组合创作、独立版本、云端保存、重复摆放与验证范围。

- [小铺与支付上线记录](docs/22-credit-shop-production-release.md)：正式商户配置迁移、确认定价、备份、发布和实际验证范围。

- [岛屿小铺、Credit 与微信充值](docs/20-shop-credit-payments.md)：家具购买与摆放、微信充值、订单流水和只读运维检查。

**总入口：[整体方案 v1.0](docs/00-master-plan.md)**。以下是长期目标和实施基线，完成状态以本 README 为准。

- [整体设计](docs/01-world-design.md)：体验、空间布局、生态、个性化与生成策略。
- [技术基础与协作契约](docs/02-architecture.md)：坐标、数据、接口、存档、性能与模块边界。
- [实施路线与并行任务](docs/03-roadmap.md)：阶段、依赖、交付与验收。
- [声音、环境与双端方案](docs/04-audio-environment-platforms.md)：音乐与声景、昼夜四季、PC 与移动 H5 的适配及验证。
- [云端同步与创作者平台](docs/05-cloud-content-platform.md)：账号、云存档、资源分发、内容包、编辑器、购买权益与场景切换。云同步已纳入基础范围。
- [后端选型](docs/06-backend-stack.md)：NestJS + Fastify + PostgreSQL + Drizzle，后台资源任务使用 BullMQ。
- [微信登录与账号关联](docs/07-wechat-identity.md)：PC 扫码、微信内 H5 授权、统一内部账号、会话与接入条件。
- [自由建造与内容装置实施方案](docs/09-building-devices-implementation-plan.md)：2026-10-21 的实施方案，覆盖石木玻璃建房、铲子整理、书架与文字装置、内容分页、保存恢复、agent 分工及验收。
- [自由建造开发交付与验收记录](docs/10-building-devices-delivery.md)：实现范围、协议预算、测试结果、性能测量、本地启动与仍待实机验收的项目。
- [自由建造上线记录](docs/11-building-production-release.md)：2026-10-21 生产版本、迁移、备份位置、线上检查与兼容回滚要求。
- [管理后台切换记录](docs/12-admin-production-release.md)：2026-10-22 后台域名、独立登录、权限验证与回退。
- [学习中心首版](docs/15-learning-center.md)：书屋任务、独立学习页面、课程发布、进度与返回上下文。
- [几何与模型课程系列](docs/18-geometry-ai-curriculum.md)：五课目标、形成动画、参数实验、训练与评估边界。
- [学习、语音与恐龙探索全量上线](docs/19-learning-voice-production-release.md)：生产发行、百炼配置、备份、迁移与线上检查。
- [恐龙公园核心区与后续程序探索](docs/14-dinosaur-park.md)：固定核心园区、种子生成、动物观察、验证结果与分块扩展方向。
- [程序外围探索第一阶段](docs/16-procedural-wilderness.md)：连续区块、浮动渲染原点、资源预算、行走与验证边界。
- [外围动物与探索存档](docs/17-wildlife-exploration-saves.md)：确定性动物与蛋巢、观察手记、本机/云端续玩及冲突保护。
- [实体交互档案与有界生态](docs/13-interactive-entities-plan.md)：知识卡片（第一期）、对话型实体与动物生态（二/三期设计）的统一规划。

设计日期：2026-10-17。文档中的尺寸、预算和周期均为初始设计值，需通过原型验证。

本目录是独立的岛屿项目；上级目录的课程组织与单文件教学页面要求不适用于本项目的 Three.js 工程。保留亲子友好、自由创作、清晰反馈的设计原则。

## 官网与生产域名

2026-10-21 已重做并切换 [JoyHouse 官网](https://joyhouse.chat/)，源码为 `apps/website/`，采用当前 Island 场景实拍和响应式静态页面。应用已部署到 `app.joyhouse.chat`，统一授权复用 `auth.joyhouse.chat`，支持微信扫码与微信内授权入口；管理台已于 2026-10-22 切换到 `joy-admin.joyhouse.chat`，使用独立的统一登录回调和管理员权限校验。真实微信最终确认的验收状态见部署文档。

详见 [官网发布和回滚记录](apps/website/README.md) 与 [域名部署衔接](docs/08-production-domains.md)。
