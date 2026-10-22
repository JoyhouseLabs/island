# 心灵家园 · Island

一个以 React、R3F 和 Three.js 为基础，支持云端家园、在线内容包与创作者扩展的个人岛屿世界。

当前版本：**主岛 + 独立私家花园**。已经实现 React + R3F 的三维岛屿、NestJS + Fastify API，以及真实 PostgreSQL 存档。Island Web 已于 2026-10-21 部署到 https://app.joyhouse.chat ，统一微信授权已接入 auth.joyhouse.chat；完整 P0 的跨真实设备、微信授权与恢复验收仍待完成。

## 仓库组成：闭源服务端 + 开源客户端

本仓库（`JoyhouseLabs/island`，私有）只保存服务端、管理台、数据库、部署配置和设计文档。客户端与共享规则在独立的开源仓库 `island-open`，以 git 子模块挂载在 `open/`：

| 位置 | 仓库 | 内容 |
|---|---|---|
| `open/apps/web` | 开源 | React 界面、R3F 场景、音频、草稿与同步客户端 |
| `open/packages/contracts` | 开源 | 接口协议与 Zod 运行时校验 |
| `open/packages/world-core` | 开源 | 确定性生成、摆放规则、成长与行走 |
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

首次 `assets:prepare` 从固定版本的 Khronos 示例仓库下载狐狸 GLB，生成原创环境声与 SHA-256 清单，并复制到 `data/core-assets`；之后资源由本地 API 提供，无需再连接外网。素材归属见 [CREDITS](open/apps/web/public/assets/CREDITS.md)，界面“关于这座岛”也展示署名。

## 可以体验的内容

主岛范围由约 210 × 168 扩展至 300 × 250 世界单位。北侧为山地，西侧森林与书屋、中部三屋聚落、南侧独立花园与开阔草地、东侧池塘与实验区由连续道路串联。

- 聚落：心灵小屋、来客小屋、手作小屋、小广场和两个建筑预留地。
- 花园：四块花圃、围栏、入口花架；实验种植园：四块苗床与工作台。
- 草地：中央活动区禁止新增摆放，边缘允许花朵和长椅，禁止种树；花园和苗床也限制树木。
- 山地：山路、山顶观景台、岩石与山洞入口。山洞标明“筹备中”，当前尚不切换到第二场景。

按照本次要求，不做旧存档兼容：世界格式为 `schemaVersion: 3`、`generatorVersion: 3.0.0`。已有账号会打开最近的新版家园；没有新版时创建新家园。旧格式导入和提交会被拒绝，数据库中的旧记录不自动迁移或删除。

- 旋转、缩放与分区镜头：沙滩、森林、草地、池塘、小屋、书屋和实验室外观；狐狸沿闭合道路巡游。
- 固定种子生成植被；树木使用有界随机递归分枝、弯曲主干、渐细枝条和独立折面叶片，精细档每棵最多 660 片叶，轻量档 330 片；冬季只保留少量枯叶。种树、种花、放长椅、生长和撤销。摆放规则保护道路、池塘、建筑入口。
- 手动调整一天中的时刻、四季配色、夜间窗灯与氛围星空、冬季降雪；点击池塘产生涟漪。水面为视觉着色器，没有流体物理求解。
- 用户手势开启海浪声、音量调节、切后台暂停；手机窄屏布局与低画质选项。
- 知识卡片（`KNOWLEDGE_CARDS_ENABLED`，默认关）：点击沙滩上的螃蟹、海星等采集物，或背包收集格，打开中文知识卡（分类、特性、正文、配图、「读给我听」语音）。内置 12 张官方卡，管理台「图鉴卡片」可自建并按 id 覆盖；参观者看到岛主安装的版本。
- 会说话的伙伴与告示牌（`SPEAKING_ENTITIES_ENABLED`，默认关）：内置动物（团团、小狐狸…）带默认物种人格，走近空格即可「再多聊聊」——LLM 流式对话 + 按账号记忆 + 回复朗读（可静音）；书屋放置的告示牌会以牌上文字为"它知道的事"聊天，访客经分享链接同样可聊。主岛对话 UI 本次补齐。
- 有界动物生态（`ECOLOGY_ENABLED`，默认关）：主岛动物种群 = f(种子, 墙钟) 纯函数推导，宿主与参观者零同步一致——偶有新朋友搬来（≤6 只、每物种 ≤基线+2、基线永不离开），也会"去隔壁岛旅行"，出生/离开有 toast 通知；每 10 分钟 0-1 组计划相遇（聊天/追逐/树后打盹），无安排时保持原有自发游荡。无捕食、饥饿或死亡。
- IndexedDB 本地草稿、JSON 导入导出；开发账号下自动保存、载入服务器版本、另存副本和导出载入前的草稿备份。新账号会保存当前游客岛屿，已有账号进入最近更新的服务器家园。
- PostgreSQL 乐观版本检查、设备租约与接管令牌、幂等提交、版本历史和用户所有权检查。冲突停止自动写入，保留本地稿供另存或导出。

点击右上角登录，使用**本地开发账号**即可联调真实存档。它不是微信模拟授权：`DEV_AUTH_ENABLED=true` 才开放，生产环境禁止启用。开发账号固定为 `demo`，多人正式使用前必须关闭此入口。

参观链接在未登录时可以留下一个 1–12 字的名字，以访客身份进入。同一个浏览器会回到同一个访客；会话保留一天，只能保存一座自己的岛，不能成为管理员。生产环境授予管理员：

```bash
node --env-file=.env scripts/grant-admin.mjs <用户名或用户 id>
```

同时把管理台的来源写入 `ADMIN_ORIGINS`。管理接口拒绝来自游戏页面的请求。访客账号会被这个脚本拒绝。

开发时可打开 `http://localhost:5178/vegetation.html` 检查植被近景、四季和轻量档。这是独立的 Vite 开发预览，不读取账号或存档，不包含在正式构建入口中。树形算法位于 `open/packages/world-core/src/trees.ts`，渲染仍通过实例化合批，避免每片叶子产生一个 draw call。

## 独立场景：私家花园

点击主岛的「私家花园」分区名称、地图标签，或在漫游模式点击花园地面，即可直接进入；左下角卡片也保留「进入」按钮。花园有独立的 88 × 78 地块、四块花圃、温室外观、茶桌、睡莲池、围篱和装饰蝴蝶。支持种花、种树、放长椅、生长、撤销、导入导出、云端保存；返回后相机定位到主岛花园入口。其他区域当前仍是主岛镜头，山洞仍未开放。

- 页面路由使用 React Router：`/island` 对应 `pages/IslandPage.tsx`，`/garden` 对应 `pages/GardenPage.tsx`。支持直接打开、刷新、浏览器前进/后退和复制链接；未知路径显示未开放页面。路由打开当前账号最近使用的新版家园，不是公开共享存档链接。
- `HomeSession` 位于页面之外，保留账号、主岛存档、全局环境、音量与画质。直接打开花园会等待父家园读取完成；从花园返回主岛时镜头停在花园入口。浏览器后退也会尝试提交未同步修改，本地草稿保留。
- `IslandPage` 与 `GardenPage` 为独立懒加载页面，同一时刻只挂载一个 Canvas。公共 `Plants` 渲染复用；离开场景卸载绘制对象并释放 GPU 资源，JS 模块可保留在浏览器缓存中。
- `world_scenes` 将子场景记录关联到主岛，同一主岛同一区域只有一个记录。场景各自拥有实体列表、版本历史、设备租约与幂等提交，复用已有保存接口。花园的物件与主岛总览中的装饰花圃互相独立。
- `POST /api/worlds/:id/scenes/garden` 幂等创建或打开该主岛的花园；返回的独立记录 ID 用于 `/worlds/:id` 的读取、保存与租约接口。家园列表排除子场景。主岛和花园不能通过导入或保存互相替换。
- 花园渲染和编辑时间面板使用父家园的环境状态，花园自身只单独修改布局。主岛海浪声在花园中淡出，返回后恢复用户原有开关；花园独立声景尚未制作。
- 花园只在首次进入时读取。游客草稿按场景及种子隔离；登录后首次打开尚未编辑的云端花园，会恢复同种子的游客花园草稿并同步。离开会尝试保存，未确认请求及离线修改保留在 IndexedDB。
- 每个场景当前最多 800 个可编辑物件。手机使用较低像素比、简化叶片与减少蝴蝶；此上限是数据约束，不代表已通过满容量真机性能验收。
- 主岛与花园分别导出，主岛「另存副本」目前只复制主岛，花园需要单独导出并导入同种子花园。尚未实现整个家园的多场景打包备份、离线自动生态演化、室内进入和自定义场景注册。

生产静态托管需要把页面路径回退到 `index.html`（Vite 开发服务已支持），并单独保留 `/api/` 代理。Nginx 示例见 `infra/nginx.conf.example`，其中证书和实际路径需按部署环境配置。

扩展下一场景时，需要在 `pages/` 新建页面、登记独立路径与路由，再增加场景类型、确定性生成及放置校验、独立懒加载渲染入口和 `world_scenes.scene_key` 约束，沿用保存/租约协议。现有存档不做旧格式迁移。

## 微信接入状态

**生产入口已改为统一授权：** 在 `app.joyhouse.chat` 登录，通过 `auth.joyhouse.chat` 网关完成扫码或微信内授权，再回到 app。下述直连微信方案保留为可选兼容；生产未启用直连微信凭据。当前平台登记的旧回调域名采用有效 TLS 的窄路径兼容转发，细节和真实验收状态见 [生产部署](docs/08-production-domains.md)。

已实现网站扫码与微信内 H5 授权的跳转、一次性 state + 浏览器 cookie 绑定、服务端 code 交换、内部身份关联和 HttpOnly 会话。空配置时界面明确显示“等待开放平台配置”。

真实联调需要配置 `.env.example` 中的微信 AppID、AppSecret、可回调的 HTTPS `PUBLIC_ORIGIN`、平台审核与域名白名单。只有同一开放平台下可信的 UnionID 才能跨应用关联；`WECHAT_PLATFORM_ACCOUNT_ID` 用于划定该关联范围。**本次没有真实微信凭据，未验证扫码授权成功。**具体前置条件见 [微信身份方案](docs/07-wechat-identity.md)。

## 验证与结构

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
| `open/packages/world-core`（开源） | 确定性生成、地形采样、保护区、生长、巡游路径 |
| `packages/database` | Drizzle 表定义与 SQL 迁移 |
| `scripts` | 专用数据库启动与迁移；资源准备在 `open/scripts` |

当前界限：建筑内部、角色步行控制、NavMesh、昆虫生态及其他动物、自动生态演化、真实星图、背景音乐、地图/内容包发布编辑器、对象存储/CDN、购买权益和多人功能尚未实现。当前“生长”是用户触发的有界状态变化；季节切换为外观变化，不代表植物物候模拟。iOS/Android 微信真机性能、音频与后台恢复尚需验收。

接入公网前还需补齐生产限流、会话/授权记录清理、监控、数据库备份、CDN 内容版本与部署配置。当前不宣称生产就绪。

## 设计文档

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
- [实体交互档案与有界生态](docs/13-interactive-entities-plan.md)：知识卡片（第一期）、对话型实体与动物生态（二/三期设计）的统一规划。

设计日期：2026-10-17。文档中的尺寸、预算和周期均为初始设计值，需通过原型验证。

本目录是独立的岛屿项目；上级目录的课程组织与单文件教学页面要求不适用于本项目的 Three.js 工程。保留亲子友好、自由创作、清晰反馈的设计原则。

## 官网与生产域名

2026-10-21 已重做并切换 [JoyHouse 官网](https://joyhouse.chat/)，源码为 `apps/website/`，采用当前 Island 场景实拍和响应式静态页面。应用已部署到 `app.joyhouse.chat`，统一授权复用 `auth.joyhouse.chat`，支持微信扫码与微信内授权入口；管理台已于 2026-10-22 切换到 `joy-admin.joyhouse.chat`，使用独立的统一登录回调和管理员权限校验。真实微信最终确认的验收状态见部署文档。

详见 [官网发布和回滚记录](apps/website/README.md) 与 [域名部署衔接](docs/08-production-domains.md)。
