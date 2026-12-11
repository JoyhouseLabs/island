# 岛上精读生产发布与 PDF 阅读修复

2026-12-12 01:52（北京时间），游戏前端、游戏 API、管理 API 和管理台切换到 `20261212-guided-reading-v1`，带上另一位协作者在 `codex/rokid-guided-reading` 分支上的两个提交：岛上精读（安卓、Rokid 眼镜和网页读者）与声网实时语音的接入基础。02:22 游戏前端更新为 `20261212-pdf-worker-v1`，修复前一版带上去的 PDF 阅读问题。[精读页](https://island.joyhouse.chat/read-along) · [共读书架](https://island.joyhouse.chat/books) · [管理台](https://joy-admin.joyhouse.chat/)

设计、验证范围和未做部分见 [岛上精读](108-guided-reading.md) 和 [声网实时语音](109-guided-voice.md)。

## 上线了什么

- 共读书架多一个「眼镜精读」入口，打开 `/read-along`。登录后选书、配对眼镜、同步段落、保存私人笔记；游客看到登录提示。
- API 新增 `/api/guided`：配对码、设备凭据、阅读位置、笔记、摘选和语音会话。配对码和设备令牌只存哈希，按 IP 和账号限流，拒绝游客账号。
- 管理台「书籍」增加精读段落的编辑。迁移 0039 带入《纳瓦尔宝典 · 精读》样章，是草稿，发布前玩家看不到。
- 实时语音的代码已上线。开关 `GUIDED_VOICE_ENABLED` 没有设置，声网凭据也没有配置，所以不会发起任何声网请求。
- 安卓应用和眼镜端应用的源码在客户端仓库里，安装包没有在这次发布中构建或安装。

## 合并

这条分支在两个仓库里都只有提交，没有开过拉取请求，也没有跑过持续集成。按「只从 main 发布」，先合入 main：

- 客户端 [island-open#6](https://github.com/JoyhouseLabs/island-open/pull/6) 把 `codex/rokid-guided-reading`（`7664a8e`、`671ea75`）合入 main（`4920478`），和 12-11 的场景底栏提交在一起。
- 服务端 [island#7](https://github.com/JoyhouseLabs/island/pull/7) 是一个合并提交（`6075abb`），子模块指向 `4920478`。两份精读文档原来编号 106、107，和 main 上已有的场景底栏文档重号，改为 108、109，README 的链接和文档互链一并修改。
- 这位协作者在主工作区还有 23 项未提交的改动（精读的后续修改、官网反馈表单、发布来源检查脚本等），不是提交，没有包含在内。
- 发布来源检查脚本仍未合入 main，这次的条件由打包脚本逐条核对。

## 备份与切换

- 整包 `20261212-guided-reading-v1`：服务端 `6075abb`、客户端 `4920478`。发布包 19,803,667 字节，SHA-256 为 `268780fec2e30083250413cd9d0301596618adaa51834d2468c1e67ccbea4bba`。`RELEASE.json` 记了两个提交号和 11,605 个文件与符号链接（其中 322 个符号链接）的哈希，在服务器的暂存目录和正式目录各核对一次，没有多余、缺失或不一致的文件。客户端源码包 3,546,721 字节，SHA-256 为 `9a9c391115f7dc5a306e12eaa32703c11247a4c811c55664c5fe835fc2ffef89`。
- 切换用 `scripts/activate-full-production.sh`，外层持有部署锁。切换前的备份在 `/var/backups/island/pre-20261212-guided-reading-v1-20261211T175228Z`：数据库转储及 `pg_restore --list` 清单、两个环境文件、管理 API 的 unit 文件、Nginx 配置目录，以及前端、游戏 API、管理台三个原指针。
- 迁移 `0039_guided_reading.sql`、`0040_guided_voice.sql` 只新增四张表、索引和一条草稿，生产迁移总数由 53 增至 55。执行前核对过：包里其余 38 个迁移文件与线上运行版本里的逐字节相同；生产里已执行而仓库里没有的 15 个旧迁移不受影响。
- 两个环境文件里的每个值都和切换前相同。激活脚本会重写这两个文件，事先核对过它改动不了任何现有的值。生产里没有声网或精读相关的键。
- 管理 API 的工作目录由 `/etc/systemd/system/island-admin-api.service.d/50-island-release.conf` 设为 `/opt/island/current`，跟随指针；unit 主文件里的 `WorkingDirectory` 那一行不起作用，激活脚本每次都会改写它。
- 两个 API 停机约十秒（停止、迁移、启动）。包里的 API 在服务器上先用 Node 22.23.3 以服务账号做过只加载模块、不启动服务的检查。
- `apps/api/node_modules/.pnpm/node_modules/@island/api` 是一个悬空的符号链接，指向打包机器上的工作区。12-08、12-09 两版里都有它，运行不受影响。

## 线上核对

都是游客身份的只读检查，没有登录生产账号，没有向生产存档写入数据。

- 切换前后对比：`/api/capabilities`、公开书目和登录配置三项逐字节相同。公开书架仍是七册，新接口把精读段落从公开书目里去掉。健康检查的迁移数由 53 变为 55。
- 匿名访问 `/api/guided/books`、`/api/guided/device` 等返回 401，切换前是 404。没有调用创建配对码的接口。
- `scripts/check-production.mjs` 通过：页面入口、健康检查、开发登录关闭、匿名存档 401、核心素材哈希、WebSocket 匿名拒绝。管理台匿名只看到登录页，管理接口对没有来源的匿名请求只返回一句错误提示。
- 前端 6 个页面入口和管理台 2 个入口与发布包一致；前端 135 个文件、管理台 2 个文件与清单一致。
- 浏览器（Chrome 无头，1440 和 390 像素视口）：四个场景的底栏、共读书架、`/read-along` 的登录提示、管理台登录页；从书屋经底栏打开「布置 → 建造」。
- 整包切换以来，两个 API 没有错误日志。

## PDF 阅读的回归与修复

- **现象**：切换后，在线上打开 PDF 书停在「正在打开」。书架上没有 PDF 书，检查时在浏览器里临时把一本书换成四页的 PDF。
- **原因**：`7664a8e` 把 PDF.js worker 的引用从 `?url` 导入改成 `new URL(..., import.meta.url)`，构建产物从 `pdf.worker.min-….js` 变成了 `.mjs`。线上的 Nginx 1.24 按默认的 MIME 表把 `.mjs` 作为 `application/octet-stream` 返回，浏览器拒绝加载不是脚本类型的模块 worker；PDF.js 退回主线程加载，又被同样的类型检查拒绝。以往每一版的阅读器都引用 `.js` 的 worker，所以这是这次发布带上去的回归。
- **为什么没有提前发现**：发布包在本地是用一个临时静态服务器验证的，它给 `.mjs` 的是脚本类型；持续集成不经过 Nginx。
- **修复**：[island-open#7](https://github.com/JoyhouseLabs/island-open/pull/7)（`4f1c196`，合并后 `bf2fa5e`）只改 `apps/web/vite.config.ts`，`.mjs` 素材一律以 `.js` 文件名输出，worker 现在是 `pdf.worker.min-Dkey6ZUl.js`。[island#8](https://github.com/JoyhouseLabs/island/pull/8)（`9d99b85`）更新子模块指针，并给 `scripts/check-web-production.mjs` 加一条：构建产物里的每个脚本文件都必须以脚本类型返回，放在源码包检查之前。对着带 `.mjs` worker 的那一版运行，它停在 `pdf.worker.min-Dkey6ZUl.mjs`。
- **本地验证**：按 Nginx 的方式返回 `.mjs` 复现了同样的失败；修复后桌面和手机都能打开 PDF 并翻页。
- **上线**：02:22 用 `scripts/activate-web-production.sh` 把前端切到 `20261212-pdf-worker-v1`（服务端 `9d99b85`、客户端 `bf2fa5e`）。包 7,466,504 字节，SHA-256 为 `947a07c6f6f9bd0d9b5edc1f3f07a8975d6bcc1b3b3c4b565d9627fafc1c03a2`，137 个文件在服务器上核对。备份在 `/var/backups/island/pre-web-20261212-pdf-worker-v1-20261211T182223Z`。API 和管理台没有动。
- **线上复查**：worker 以 `application/javascript` 返回并启动；桌面和手机都翻开 PDF 并翻到第 3–4 页；6 个页面入口和 137 个文件与清单一致；`scripts/check-web-production.mjs` 在线上完整通过。
- **影响**：问题在线上存在了约半小时（01:52 到 02:22）。这期间书架上没有 PDF 书，玩家在书架上碰不到；受影响的是精读页里打开自己 PDF 的流程。

## 没有验证的

- Rokid 眼镜真机、安卓真机、蓝牙收音、真实声网会话，以及眼镜和安卓应用访问生产域名时的跨域行为。安卓安装包和眼镜安装包这次没有构建。
- 线上登录后的流程：选书、配对、保存笔记；管理台发布样章。样章现在是草稿，要在管理台发布后精读页里才有书。
- 实时语音：生产没有配置声网凭据，开关没有开。

## 回退

前端单独回退：先核对线上当前指针，持有部署锁后，用临时软链接和 `mv -Tf` 把 `/var/www/island-web/current` 换成 `/var/backups/island/pre-web-20261212-pdf-worker-v1-20261211T182223Z` 里 `previous-web` 记的路径。再往前一版记在 `/var/backups/island/pre-web-20261211-scene-dock-v1-20261211T152414Z` 里。

整包回退：两个迁移只新增表，旧版 API 可以在迁移后的数据库上运行。把 `/opt/island/current` 换成第一个备份里 `previous-release` 记的路径，管理台前端换成 `previous-admin` 记的路径；管理 API 跟随 `/opt/island/current`，不需要改 unit 文件。恢复后核对两个健康接口、公网页面，以及 `/api/guided` 是否恢复为 404。
