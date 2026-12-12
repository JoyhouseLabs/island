# Island 眼镜精读开发交接

**2026-12-12 接手起点。** 管理台和读者服务已经上线，安卓 APK 已在 Android 15 真机完成微信登录，进入精读书架并读到《纳瓦尔宝典》59 段的书目。下一位开发者可从选段开始，接 Rokid 完成无声网的阅读与笔记闭环。声网真机测试需要另行补齐测试环境的语音合成配置。

## 用一段阅读理解这项功能

读者手里有书，眼镜提示读哪一页、注意什么，手机负责选书、配对和回顾。第 40 页先回忆一件自己愿意重复做的事，第 43 页用「最近谁找我帮过什么忙」补一条旁证，第 45 页把专长猜想变成一项本周行动。这三段的稳定编号依次为 `notice-ease`、`outside-view`、`practice-week`。跨端对照用编号和书稿版本；页码取 PDF 文件页码。

全书共 240 页、59 个精读单元，覆盖五章正文的 36 个小节以及卷首和书后材料。编辑可按章、关键词或页码选段，对照私有原稿，修改导读、问题、阅读意图、衔接和练习。右侧眼镜预览支持浏览器朗读及模拟笔记。试玩笔记随试玩结束清空。[工作台操作](113-guided-reading-workbench.md) · [全书导入与权限](112-naval-full-production-release.md)

## 从哪个版本开始

| 项目 | 已核实的状态 |
| --- | --- |
| 生产服务 | `20261212-reading-workbench-v1`。构建提交为服务端 `940fdfc`、客户端 `d6c6a44`。读者书稿仍是 `naval-reading` v1。运行版本与仓库最新文档提交分开记录。[发布记录](114-reading-workbench-production-release.md) |
| 编辑与读者入口 | [正式书籍管理页](https://joy-admin.joyhouse.chat/books/naval-reading) 供编辑、管理员登录；[读者精读页](https://island.joyhouse.chat/read-along) 也可从书屋进入。编辑、发布、配对、笔记去重已经在隔离环境走通；生产验收记录覆盖公开入口、书稿数据、资源和权限。 |
| 安卓 | 独立 Gradle 工程位于客户端子模块。主分支调试版 `chat.joyhouse.reading`、版本 0.2（versionCode 2），已构建、通过单测与 APK 签名校验，经 USB 在 Android 15 真机安装，冷启动后进入微信登录。11:07（北京时间）网关完成授权码兑换并签发 Island 会话；随后在真机的正式站 /read-along 核实精读书架已显示，当前会话请求 /api/guided/books 返回 200 且包含本书 59 段。首次扫码曾出现「系统错误」，原因尚未复现。选段、阅读与保存笔记仍待真机核对。 |
| Rokid | 已有 AIUI 页面、AIX 打包脚本及 4 项通过的眼镜逻辑测试。此前模拟器与 Ink 预览做过配对、翻段联动；实机安装、佩戴阅读、听写和音频路由待测。 |
| 声网 | 服务端会话与 Android RTC 已实现。最近的本机离线预检显示项目和模型字段已填，`AGORA_TTS_JSON` 缺失；最近只读检查显示生产游戏服务的语音开关关闭。真实对话、打断和用量待测。[配置与联调](109-guided-voice.md) |

## 按问题找代码

从服务端仓库根目录工作，客户端与共享协议在其 `open/` 子模块。新的工作副本从两个仓库已经合入的 main 取基线，并按主仓库记录的子模块指针初始化。依赖在主仓库根目录用 pnpm 安装。已有工作目录若有别人的改动，另建工作树保留现场。

| 要改什么 | 首先看哪里 | 改完要连带核对什么 |
| --- | --- | --- |
| 后台选段、编辑、原稿与试玩 | [书籍页](../apps/admin/src/pages/Books.tsx)、[段落编辑](../apps/admin/src/pages/ReadingPassages.tsx)、[私有 PDF](../apps/admin/src/pages/BookSourcePdf.tsx)、[眼镜试玩](../apps/admin/src/pages/PassageRehearsal.tsx) | 选第 43 页时目录、原稿和预览指向同一段；改问题后预览即时更新；内部编排只留草稿。 |
| 草稿、发布与书架可见性 | [书稿校验](../open/packages/contracts/src/content.ts)、[管理 API](../apps/api/src/content/admin.ts)、[读者书目](../apps/api/src/content/content.ts) | `content_items` 保存可编辑定义；发布写入 `content_versions` 时去掉 `readingDesign`。授权摘选和私有原稿是不同数据，原稿单独存入 `book_editor_sources`。迁移 0039–0043 依次涉及精读、语音、全书导读、私有原稿和内部编排。 |
| 手机网页、配对、同步、笔记 | [读者界面](../open/apps/web/src/reading/GuidedReader.tsx)、[本机 PDF](../open/apps/web/src/reading/LocalSource.tsx)、[精读 API](../apps/api/src/reading/guided.ts) | 服务端核对登录会话、书目、版本、段号及位置修订号。换段冲突时重新取位置；保存回执丢失时原提交重试应只有一条笔记。 |
| 安卓安装、登录与语音交接 | [安卓工程](../open/apps/reading-android)、[阅读 Activity](../open/apps/reading-android/src/main/java/chat/joyhouse/reading/ReaderActivity.java)、[通话 Activity](../open/apps/reading-android/src/main/java/chat/joyhouse/reading/ConversationActivity.java) | APK 默认打开正式站 `/read-along`；联调用「连接设置」选择测试源。WebView 到原生语音页要核对来源、书目、段号和版本。退到后台或丢失选定蓝牙设备时检查麦克风释放。 |
| Rokid 视图、朗读与听写 | [眼镜工程约定](../open/apps/reading-rokid/AGENTS.md)、[阅读页](../open/apps/reading-rokid/pages/reader/index.ink)、[打包入口](../open/apps/reading-rokid/scripts/package.mjs) | 用同一 HTTPS 测试源打包 AIX。眼镜发八位配对码，手机完成绑定；口述结果须确认再写笔记。切段后不得将上一段的草稿写错位置。 |
| 声网配置、加入与退出 | [会话生命周期](../apps/api/src/reading/guided-voice.ts)、[声网适配](../apps/api/src/reading/agora.ts)、[离线自检](../scripts/check-guided-voice.mjs) | 眼镜请求、安卓确认、RTC 入会、智能体加入、主动结束和异常清理逐步取证。只传当前伴读上下文。完整原稿、历史私人笔记和供应商密钥均留在各自权限边界内。 |

## 推荐接手顺序

| 工作项 | 可从何处开始 | 交给下一位开发者的结果 |
| --- | --- | --- |
| 安卓读者流程 | 在已登录的真机书架选书并核对第 43 页；需要写测试笔记时换到隔离 HTTPS 环境和测试书。 | 记录系统、APK 版本、服务地址和书稿版本；标明是否能登录、找书、打开本机 PDF、退出重进并回顾。 |
| 眼镜实机 | 安卓和眼镜连接同一测试服务，在 AIX 上取码，手机配对。双向切换 40 → 43 → 45 页。 | 留下双向同步结果、确认与取消笔记的条数、解绑后设备状态。此项可与声网配置并行。 |
| 真实语音 | 在测试服务配置可用的合成供应商、确认额度，运行离线预检；设备配对成功后才接真机。安卓选择眼镜蓝牙通话设备。 | 做一次短通话，记录眼镜实际收音与播音、首次可闻响应、插话后能否接住新信息、断开后的会话状态和控制台用量。 |
| 整体验收 | 用稳定编号串起一次发布、阅读、讨论和行动笔记，再复测断网、保存重试、跨账号和旧配对码。 | 写明环境、两仓提交、设备与包版本、复现动作、预期与实际、通过或受阻；证据去除账号、配对码及凭据。[逐步验收表](115-guided-reading-acceptance-plan.md) |

## 最短验证命令

下列命令从主仓库根目录运行。浏览器和集成套件要求本地 PostgreSQL 的 `TEST_DATABASE_URL` 指向以 `_test` 结尾的库；Chrome、JDK 17、Android SDK 35 与官方 AIX CLI 按所改平台准备。

```sh
pnpm test:e2e:guided
node --test open/apps/reading-rokid/scripts/reader.test.mjs
(cd open/apps/reading-android && ./gradlew testDebugUnitTest assembleDebug)
```

单台 USB 真机显示为 `device` 后，可安装调试包。下列命令假定 Android SDK 的 platform-tools 已在 PATH；设备若要求确认安装，由持有人在手机上处理。

```sh
adb devices -l
adb -d install -r open/apps/reading-android/build/outputs/apk/debug/IslandReading-debug.apk
adb -d shell am start -W -n chat.joyhouse.reading/.ReaderActivity
adb -d shell dumpsys package chat.joyhouse.reading | rg 'version(Code|Name)='
```

声网离线预检先构建 API，再在已加载测试配置的环境执行 `node scripts/check-guided-voice.mjs`。真机联调需要手机、眼镜均可访问的 HTTPS 源。服务端改动按根目录约定跑类型检查、单测、集成测试和构建。客户端或共享协议的变更先提交并推送 `island-open`，再在主仓库更新子模块指针。只有需要部署时才从已同步的 main 打包并追加生产记录。不要把私人 PDF、密钥、会话、生产存档或设备标识提交到仓库。
