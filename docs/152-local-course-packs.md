# 152 · 课程包制作与双站本机验证

2026-12-14，基于服务端 `958cbac`、客户端 `84323bb` 开始开发，迁移到 `0051_companion_island.sql`。本轮没有新增迁移，没有操作生产。对应[开发计划 M0 和 M1](151-island-extension-roadmap.md#5-开发排期与分工)。

## 作者现在能做什么

见[作者入门](../open/packages/pack-tools/README.md)。在工作区根目录安装依赖、运行 `pnpm build:shared` 后，可用以下命令尝试两种输入。创建时使用空闲的目标名。

```sh
pnpm island create my-geometry content/lessons/geometry-*.json
pnpm island dev my-geometry
# 在另一个终端运行
pnpm island validate open/examples/forest-study
pnpm island pack open/examples/forest-study forest.islandpack
pnpm island inspect forest.islandpack
```

[协议](../open/packages/contracts/src/packs.ts)复用现有课程、场所结构。投稿与制包共用前置课、环路和系列检查。作者预览与站点共用学员视图，选择题答案留在原文件和作者包。预览复用游戏的阅读、单选、小猫创作、立体几何和参数学习五类活动。允许跳课、跳步，无正式判题和存档。

格式 1 是制作工具的实验格式。地图连接表内嵌于清单，验入口、出口、回家路径及课程引用，试玩时显示关联场景名。未实现三维场景进入、空间通行验证、任务、独立向导、额外素材或包内程序。首版暂定上限为 32 门课、16 处场景、每文件 512 KiB、整包 8 MiB。使用不压缩的 ZIP 以限制读取成本。摘要仅用于比对完整性，后续导入仍需在服务端重验和审核来源。

## 两站如何复测

每站使用独立的来源、数据库和绝对路径 `ISLAND_DATA_DIR`。核心素材、上传文件、配音临时目录默认分别位于其下的 `core-assets/`、`assets/`、`tmp/studio-vo/`。不设置时沿用仓库 `data/`。如单独配置 `CORE_ASSETS_DIR`，它优先决定核心素材路径。把相同的环境变量传给素材准备命令及 API 进程。修改路径不会自动搬迁既有文件。

在已构建的工作区运行以下命令。需要已安装 Chrome、本机 PostgreSQL 建库权限及 `TEST_DATABASE_URL`。辅助脚本只接受 localhost 或 127.0.0.1、库名以 `_test` 结尾、无查询串和片段的连接。每次另建两个随机命名的测试库，迁移后使用，退出时清理。

```sh
pnpm build
node --env-file-if-exists=.env scripts/check-local-sites.mjs
node --env-file-if-exists=.env scripts/check-local-glasses.mjs
node --test open/apps/reading-rokid/scripts/reader.test.mjs
```

- [网页测试](../scripts/check-local-sites.mjs)在回环地址 5286、5287 使用两个浏览器上下文、两个 API 进程、两份最小素材清单。相同合成邮箱分别注册并获得本站会话。A 在原版小猫课刷新后续学并完成，B 仍在第一步。测试拦截浏览器站外请求，过程中没有检测到站外访问。仅覆盖此学习路径，没有对整台主机断网。
- [小墨书童测试](../scripts/check-local-glasses.mjs)运行眼镜页面脚本，模拟设备和网页视野上报，连接两套进程内 API。两站设备凭据互不通用。主岛配对后沿用同一连接，切换场景和书页、隐藏视野、重启页面恢复及 A 关闭后 B 继续跟随均通过。未启用模型、语音识别或通话。没有连接真实眼镜，也没有把试玩页接到眼镜。
- 两组测试产生的四个临时库均已清理。以上验证使用原有课程和合成视野，未做跨站课程包导入。

## 本机结果

- Node.js 24.21、pnpm 10.24、PostgreSQL 16。类型检查、428 项单元测试、196 项集成测试、构建、课程目录与路由检查、9 项学习浏览器测试和 27 项眼镜页面测试通过。
- 将开源客户端所需源码复制到临时目录，复用已安装的第三方依赖，重新编译共享包。没有复制服务端源码或站点配置。创建、校验、打包、读回和[预览接口检查](../open/packages/pack-tools/preview.smoke.mjs)通过。独立仓库 CI 已增加相应命令，尚未验证远程全新安装。
- Chrome 以 1280、390、320 像素宽度试玩小猫课，检查拆图、选择、改色、模拟服务中断和重来。另在桌面逐课打开五门几何课并走到试玩结束，在窄屏打开林间观察站两门课并走到结束。设备宽度由浏览器模拟。
- 林间观察站按本机时区和 America/New_York 分别打包，逐字节相同。SHA-256 为 `575951faa63956a3be7e3a8d736b47c652c50b12ede0bc7d98faad3497191bec`。

下一步先做单课导入预检、权限与来源冲突测试。管理台审核发布、家庭安装、站点断网与备份恢复、本地文本推理及真机验收仍待开发或验证。工具和示例公开发行前需核对许可。
