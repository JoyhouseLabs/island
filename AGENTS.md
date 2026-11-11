# Island 协作约定

本目录是独立的三维岛屿项目（React + R3F + Three.js 客户端，NestJS + Fastify + PostgreSQL 服务端）。上级 train-child 目录的亲子课程约定（单文件教学页面、lessons/ 结构等）不适用于本工程；仅保留亲子友好、自由创作、清晰反馈的设计原则。

## 状态与文档

- 当前版本、功能边界、验证命令以 `README.md` 为权威入口，动手前先读。
- 设计与发布记录在 `docs/00`–`docs/12`。功能改动同步 README；生产发布、域名或运维操作追加新的 `docs/NN` 并在 README 挂链接。
- 未实际验证的内容不得写成“已验收”；区分本地测试、隔离测试环境与线上检查，如实记录。

## 仓库结构：闭源服务端 + 开源客户端子模块

- 服务端、管理台、数据库、部署配置和文档在本仓库；客户端 `open/apps/web` 与共享包 `open/packages/contracts`、`open/packages/world-core` 在开源仓库 `JoyhouseLabs/island-open`，以 git 子模块挂在 `open/`。
- 只在本仓库根目录执行 `pnpm install`，不要在 `open/` 里单独安装。
- 修改客户端：先在 `open/` 内提交并推送开源仓库，再回本仓库提交子模块指针。
- 开源仓库不得引用本仓库的代码、配置或密钥；安全与权益校验一律在服务端完成，不依赖代码不公开。

## 本地运行与验证

- 需要 Node.js 22.12+、pnpm 10、PostgreSQL 16 命令行工具。首次：`pnpm install && pnpm db:local && pnpm db:migrate && pnpm assets:prepare && pnpm dev`（Web 在 http://localhost:5178/island ，API 在 3001）。
- 改动提交前跑：`pnpm typecheck && pnpm test && pnpm test:integration && pnpm build`。集成测试要求 `TEST_DATABASE_URL` 指向以 `_test` 结尾的数据库，不会清空开发存档。
- 停止时先对 `pnpm dev` 按 Ctrl+C，再执行 `pnpm db:stop`。

## 生产红线

- 游戏入口域名为 `island.joyhouse.chat`（2026-10-28 迁入，`app.joyhouse.chat` 保留为 `EXTRA_ORIGINS` 过渡来源，将另作他用）；`auth.joyhouse.chat`、`joyhouse.chat`、`joy-admin.joyhouse.chat` 不变。部署、域名切换与回滚步骤见 `docs/08`、`docs/11`、`docs/12`、`docs/33`；先备份再操作。
- 建造数据开启新写入后，不可回滚不认识新字段的旧 API；故障时按 `docs/11` 的流程处理。
- 生产环境禁止 `DEV_AUTH_ENABLED`（开发账号 demo）；管理员用 `scripts/grant-admin.mjs` 授予。
- 不代替用户完成真实微信扫码/授权的最终确认；不伪造生产账号或管理员会话；不向生产存档提交测试数据。

## 已确认的技术与美术方案（2026-10-26）

- 技术栈维持：客户端 React + R3F + Three.js，服务端 NestJS + Fastify + PostgreSQL；不更换引擎，不引入 Babylon.js、Unity WebGL、Godot 等替代方案。玩法与交互增强在现有栈上扩展；物理需求用已封装的 Rapier（physics-core）。
- 美术路线维持：低多边形几何 + 纯色（可加轻纹理）材质 + 平滑渐变光影与实时软影。对标商业卡通农场类产品，属同族主流方案。toon 卡通色阶/描边渲染已于 2026-10-26 评估后决定不采用；结论：只换材质不调光收益很小，且调光是全场景改动。
- 观感升级走资产丰富度，不走材质或引擎替换：更细的模型部件、骨骼动画模型（GLB，复用狐狸管线与管理台上传入口）、场景密度与构图。引入 AI 生成模型（Tripo 等）时须先做风格统一（去 PBR 贴图转纯色/顶点色），CC0/CC-BY 资产记入 CREDITS。
- style-preview.html 对比页仅为本地开发预览，未提交，可随时删除；不影响正式构建与线上。
- 几何搭建约定（源自 2026-10-26 小屋门口台阶 z-fighting 修复，见 `Island.tsx` 的 Building 组件）：相邻或叠放的几何体不得共面——同高度顶面贴合、同平面贴面会在相机移动时深度冲突闪烁。需要贴合或叠放时，留出约 0.02 的偏移（台阶顶面高于台基、背面与墙面脱开各 2cm）。新建房屋、台阶、平台、装饰叠加几何时按此自查。
- 通行/碰撞属性统一（2026-10-26）：新增物体类型必须登记 `world-core/src/surfaces.ts` 的对应注册表（实体 / 场所道具 / 家具形状，Record 类型在编译期强制登记）；场景静态物一律写进 `world-core/src/statics.ts` 数据表，渲染与碰撞共用同一份数据，禁止再把坐标或半径手工抄写到碰撞表或渲染组件里。
- 物种注册表（2026-10-27）：动物物种的唯一登记处是 `open/packages/contracts/src/species.ts`（SPECIES + SpeciesProfile：中文名、LLM 人设、空格对话台词、叫声素材 id、行为参数、生态名字库与偏好、可选解锁）。新增物种固定只改三处：species.ts 一条登记、`web/src/animals/AnimalMesh.tsx` 一个造型函数加分发表一行（`Record<Species,…>` 漏写会编译报错）、`open/scripts/prepare-assets.mjs` 的 voiceRecipes 一条叫声配方。其余消费方（subject 正则、管理台物种枚举、api 物种名、叫声映射、Animal 行为参数、ecology、走近台词、解锁过滤）一律从注册表派生，不得再新增散落的物种枚举。

## 后续明确要求优先

- 云端/本地居民协同（2026-11-07）：Island 管理身份、任务、权限和讨论记录，本地 DeepSeek Harness 由独立 Island Runner 通过出站 WSS 连接；执行位置由人选择。断线不自动重试或切换云端，不把同进程作用域称为安全沙箱。首版为人主持的讨论与采纳，见 `docs/46-harness-collaboration.md`；私人记忆共享、工具执行及常驻沙箱须单独接入，不得宣称已上线。
- Harness Desktop 生态接入（2026-11-08）：增加 Desktop 内 Island 插件作为第二种接入，复用宿主已配置的插件、工具与会话；独立 Runner 保留。Super-Agent 作为可选自主编排适配器，Island 保留身份、跨设备任务账本与租约，Harness 承担本地执行；不能将面向 GitHub 的研究原型直接当成已可用的岛屿调度器。方案与阶段验收见 `docs/49-harness-desktop-integration-plan.md`。Joyhouse 工作副本已有通过模型夹具测试的本地 Host 原型，尚未通过真实 Desktop 验收、联网或发布。
- Joyhouse Harness 发行仓库（2026-11-08）：用户确认在 JoyhouseLabs 建立 `deepseek-harness-joyhouse`，以官方源码为基础；统一计划和插件源码归该仓库，Island 界面/共享协议继续归 island-open，私有服务端归本仓库。插件应同时支持官方 Desktop 独立安装与 Joyhouse 版本内置。远端创建状态和引用见 docs/49，未核验前不得宣称仓库或安装包已发布。

用户的直接要求优先于本文件默认安排；新的长期偏好应及时更新本文件。

- 长期产品方向：让用户能够组合创作并保存自己的物品，后续复用到家园。建造/物品系统设计应考虑作品定义与场景实例分离、稳定编号和版本、共享碰撞/支撑规则；当前尚未实现的创作能力不得写成已支持。
- 建筑内部可点击进入是规划中的功能（可能是书房等室内场景，复用现有场景/存档机制）。改动建筑外观、门口区域或点击交互时，不得阻断该路径：保留 Building 的 onSelect 入口语义与门口几何的可扩展性。
- 课程长期呈现方向（2026-10-27）：后续课程采用类似 Every Joule 的统一互动书体验，包含封面、目录、翻页、立体插图和可操作实验；以预测、试验、对比、解释及迁移组织活动，保存过程证据。完整方案见 `docs/28`–`docs/30`。保持现有 React + R3F + Three.js 与已定美术路线，孩子/家长分层；书籍样机、规划课程和未实现接口不得写成已上线能力。

- 动物伙伴方向（2026-11-05）：点击特定动物后，在右侧显示形象、属性、实际能力和对话记录。后续规划可配置的金木水火土、阴阳、八字、太极相关角色设定及 AI/大模型训练参数；角色设定、已实现能力、对话记忆和实际模型数据分层管理，未配置或未接入的数据不编造。设计与当前实现边界见 `docs/36-animal-details-and-attributes.md`。

- 居民智能体方向（2026-11-05）：每个角色需要独立可配置的短期与长期记忆、自主决策，以及可动态配置的 MCP 技能。沿用既有角色/场景身份，记忆按用户、岛主与角色隔离；显式配置技能与账号授权、调用预算和停用入口。能力与真实执行结果分开记录，不能把意图或模型推断写成已发生事实。实现与当前边界见 `docs/40-resident-agents-memory-and-skills.md`。

- 居民链上身份（2026-11-06）：用户确认使用 BSC 的 ERC-721 + ERC-6551。每个动物实例使用永久 UUID，NFT 与主绑定账户区分；姓名、物种和人设模板不作为唯一实例。私人对话不随 NFT 转移，链上技能采用显式限额授权，转移后旧授权失效。合约原型在 `open/chain`，接入阶段和未实现能力见 `docs/42-resident-erc6551.md`；不得把本地合约测试写成已部署或已接入游戏。

- 全场景背包与菜单（2026-11-11）：用户要求所有场景均可查看自己的背包，并统一规划菜单。覆盖主人场景、参观、外围探索及发布场所；跨场景查看不自动授予跨场景使用或他人资产权限。后续开发先读 `docs/55-global-backpack-and-menu-plan.md`；其中分类、菜单布局与分阶段实现为当前方案，未实现部分不得写成已上线。

- 战斗场景与光影（2026-11-11）：用户确认沿用 Three.js / React Three Fiber，不引入外部游戏引擎。先做星光秘境内固定试炼台及专注镜头，逐步复用到其他场景；战斗主动开启，保留亲子友好的光波/守护/观察表现和减少动画选项。当前实施与边界见 `docs/58-starlight-trial-stage.md`，不得把其他场景战斗台或玩家对战写成已实现。

- 故事创作（2026-11-11）：用户要求独立的辅助编故事模块，主题/角色设定、AI 草稿、分支编辑和场景试玩为主。AI 候选需显式采纳，故事定义与试玩进度分开，试玩不能虚构真实物品或任务结算。首版与未实现边界见 `docs/62-story-workshop.md`；总体单人轻游戏方向仍为规划讨论，不能据此删除现有系统。
