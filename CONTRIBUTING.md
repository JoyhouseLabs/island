# 参与贡献

感谢你愿意让这座岛变得更好。

这座岛由两个公开仓库组成，改哪一边就按哪一边的流程走：

| 仓库 | 放什么 | 贡献指南 |
|---|---|---|
| `island`（本仓库） | 服务端、管理台、数据库迁移、部署脚本、设计文档，以及仓库里的课程文件 | 本文 |
| [`island-open`](https://github.com/JoyhouseLabs/island-open) | 客户端界面与三维场景、接口协议、世界规则 | [open/CONTRIBUTING.md](open/CONTRIBUTING.md) |

`island-open` 以子模块挂在 `open/`。开源仓库不得引用本仓库的代码、配置或密钥；安全与权益校验一律在服务端完成，不依赖代码不公开。

## 先在本机试一门课

想从空白开始，用 `pnpm build:shared` 和 `pnpm island world` 创建独立三站地图，详见[连续许愿与课程审核](docs/160-learning-world-authoring.md)。在根目录运行 `pnpm extensions:demo` 体验自建目录、可视化地图编辑与实验。用 `pnpm island edit open/examples/geometry-kingdom` 编辑多层地图，许愿与手工编辑共用通路检查。投稿、审核、本站安装和模型配置见[扩展指南](docs/159-extension-market-and-wishes.md)。增加交互能力按[活动 SDK](open/packages/pack-tools/ACTIVITY-SDK.md)登记协议、视图、编辑器和服务端判题，并测试停用后的已有学习记录。切勿提交签名私钥、访问凭据或学生信息。

在本仓库根目录安装依赖并运行 `pnpm build:shared`。用 `pnpm island create my-course` 新建课程，或用 `pnpm island create my-course content/lessons/geometry-*.json` 复制几何系列。运行 `pnpm island dev my-course` 试玩。详见[作者指南](open/packages/pack-tools/README.md)。原有课程 JSON 投稿流程保留。迁移至 0057 且已开启导入的站点，管理员可在「扩展管理」导入单课、平地或多层地图 `.islandpack`。发布范围由[站点配置](docs/158-self-host-and-restore.md)决定。[官方站点首批](docs/161-learning-worlds-production-release.md)可审核发布单课和平地地图，多层地图仅供编辑和试玩。复制 `open/examples/forest-study` 或 `open/examples/geometry-kingdom` 开始编辑，再运行 `pnpm island validate <目录>` 和 `pnpm island pack <目录>`。见[单课包跨站安装](docs/155-single-course-installation.md)、[平地地图包](docs/156-flat-pack-maps.md)和[多层地图与兼容表](docs/157-pack-release-candidate.md)。

## 开始之前

- 较大的改动请先开议题讨论方向，避免白费工夫。加课程、加动物这类内容贡献，也建议先说一声，免得和别人重复。
- 安全问题请不要公开提交议题，通过仓库 Security 页面的 **Report a vulnerability** 私下报告，见 [SECURITY](SECURITY.md)。
- 合并任何外部代码、文档或素材之前，需要签署[个人贡献者许可协议（CLA）](CLA.md)：在你的第一个拉取请求中按 CLA 末尾的说明留言即可。它与 `island-open` 里的 CLA 是同一份协议，在任何一边签过一次就算数。

## 把项目跑起来

需要 Node.js 22.12+、pnpm 10 和 PostgreSQL 16 的命令行工具。

```bash
git clone --recurse-submodules https://github.com/JoyhouseLabs/island.git
cd island
pnpm install            # 只在本目录执行，不要进 open/ 单独安装
pnpm db:local           # 项目自己的本地数据库（127.0.0.1:15432）
pnpm db:migrate
pnpm assets:prepare
pnpm dev                # 网页 http://localhost:5178/island ，接口 3001
```

- `db:local` 会在首次运行时从 `.env.example` 生成 `.env`，并建好 `island` 和 `island_test` 两个库；不会动你机器上已有的 PostgreSQL。
- 停止时先对 `pnpm dev` 按 Ctrl+C，再执行 `pnpm db:stop`。
- 只想看或改客户端时，可以单独克隆 `island-open`：它三条命令就能跑，没有后端也能以访客身份离线探索，见它的 README。
- 管理台用 `pnpm dev:admin` 启动。本地没有邮箱或微信登录时，把开发账号的名字写进 `.env` 的 `ADMIN_DEV_SUBJECTS`（默认是 `admin`），在管理台用这个开发账号登录即可。

## 提交修改

提交前在本目录通过以下检查：

```bash
pnpm typecheck
pnpm test
pnpm test:integration     # 需要本地数据库里的 island_test
pnpm build
node scripts/content.mjs check   # 仓库里的课程文件是否合规
```

改到页面上的流程时，再跑对应的浏览器测试（`package.json` 里 `test:e2e:*` 各自说明用哪个服务）。持续集成会跑同一套检查，外加路由鉴权的静态检查（`scripts/check-auth.mjs`）。

改到管理台角色或草稿编辑时，用已迁移的本机测试库运行 `STUDY_ENABLED=true KNOWLEDGE_CARDS_ENABLED=true node --env-file-if-exists=.env scripts/check-admin-browser.mjs`。脚本使用 `TEST_DATABASE_URL`，在测试库里创建账号和课程草稿，并验证不同账号看到的入口。

### 两个仓库的顺序

一次修改同时涉及两边时：

1. 先在 `island-open` 里开分支、提交并推送。
2. 再回到本仓库开分支，提交你对服务端的修改，并把子模块指针指向第 1 步的提交（`git add open`）。
3. 两边各开一个拉取请求，在说明里互相链接。本仓库的持续集成会按指针拉取客户端代码一起检查。

fork 了本仓库的话，`open/` 会自动从 `JoyhouseLabs/island-open` 获取，只改服务端不需要 fork 客户端。两边都要改时，把 `island-open` 也 fork 一份，在本地把 `open/` 指到你的 fork 的分支上推送。

### 持续集成是红的怎么办

先看失败的是哪一项，再决定是修改还是提议题。持续集成里每一项都是上面列过的命令，本机可以原样重跑。浏览器测试失败时，持续集成会保留现场记录（截图和逐步的操作轨迹）供下载。

## 可以怎么贡献

| 想做的事 | 从哪里开始 |
|---|---|
| 加一门课程 | [课程文件](content/lessons/README.md)：在 `content/lessons/` 放一个文件，跑校验，提拉取请求 |
| 加一项成人成长练习 | 从管理台「学习 → 成人练习室」配置题材、意图和分支，保存草稿后由管理员发布。[编写与试玩](docs/102-adult-practice-room.md) |
| 加一种新的活动类型 | [学习模块](apps/api/src/learning/README.md)：活动类型登记表，四处各加一条，漏一处编译不过 |
| 加一种动物、一个场景道具、一种点击交互 | [open/CONTRIBUTING.md](open/CONTRIBUTING.md) 里的对应章节 |
| 加一种由服务端裁决的玩法（类似精灵球） | 下文「加一种玩法」：照精灵球和星光秘境的样子，六件东西各就各位 |
| 加一个接口 | 新模块放进对应的领域目录；每个接口必须鉴权、转发请求，或按源码相对路径登记进 `scripts/check-auth.mjs` 的公开路由清单 |
| 改数据库 | `packages/database/migrations/` 里新增一个迁移，文件名 `NNNN_说明.sql`；只升不降，不修改已经上线过的迁移 |
| 管理台加页面 | 入口、分组和路由只在 `apps/admin/src/navigation.tsx` 登记；页面用 `src/ui/` 和 `src/lib/` 里现成的部件 |

### 加一种玩法（由服务端裁决）

精灵球和星光秘境是同一种做法，各写了一遍；目前没有抽出共用代码，新玩法照着写，六件东西各就各位：

1. **协议**（`open/packages/contracts/src/birds.ts` 是样子）：状态的 schema、动作的联合类型、请求格式 `{ actionId, expectedRevision, action }`、给玩家看的数值（如 `BIRD_RULES`）。
2. **规则**（`open/packages/world-core/src/birds.ts`）：纯函数 `applyBirdPlay(state, request, now, { roll })`，随机数可注入，拒绝时抛出带代码的错误，并配单元测试。对错只在这里和服务端算，正解不下发到浏览器。
3. **存储**：一个迁移，建状态表和操作回执表（`world_id`、`action_id`、`actor_id`、`request_hash`、`revision`、`message`）。
4. **接口**（`apps/api/src/residents/bird-play.ts`）：限流 → 校验请求 → 事务里先锁住房、再锁玩法的记录 → 查回执（同一操作编号重试返回原结果；同编号不同内容拒绝）→ 核对化名真的在那里 → 跑规则 → 写状态和回执。开关加在 `core/features.ts`，默认关。
5. **客户端**：一个钩子管轮次、锁、待重试和本机兜底（`open/apps/web/src/birds/useBirdPlay.ts`）。
6. **测试**：规则的单元测试、接口的集成测试（`apps/api/test/birds.test.mjs`）、浏览器里的来回。

记录只升不降：读取时认旧版本，下一次写入才落盘成新版本；切换后不要把接口单独退回不认识新版本的旧版，回退用开关整体关闭或向前修复。

### 第三方名称

欢迎原创角色和原创内容。基于第三方作品（动画、游戏等）的角色和名称，请先在议题里说明来源，由维护者决定是否采用；项目里已有的第三方名称的去留由项目所有者决定。素材必须注明来源与许可，不要提交来源不明或不允许再分发的素材。

## 写代码的约定

- 服务端 `apps/api/src` 按领域分目录，文件名用连字符；同一功能族的几个角色放在子目录里，用角色名做文件名。
- `data/` 目录的位置只在 `core/paths.ts` 计算。构建会先清空 `dist`，测试和脚本按 `dist/<目录>/<文件>.js` 引用。
- 接口和校验在 `open/packages/contracts`，世界规则在 `open/packages/world-core`，都是纯函数并有测试；改它们时说明兼容性影响。正解不下发到浏览器：对错由服务端按共享规则算。
- 界面文字使用简体中文，面向孩子与家长，保持温和、清晰。
- 功能改动同步 `README.md`；生产发布、域名或运维操作另起一篇 `docs/NN` 并在 README 挂链接。没有实际验证过的内容不要写成已验收。
- 不要把密钥、会话、个人数据或生产存档写进仓库。服务器地址和发布步骤是公开的，密钥只放服务器的环境文件。

## 许可

本仓库目前**没有声明许可证**：代码默认保留所有权利。你签署 CLA 后提交的贡献，按 CLA 授权给我们使用。许可证确定后会在这里和 README 同步说明。`island-open` 的许可见它的 [LICENSING](open/LICENSING.md)。
