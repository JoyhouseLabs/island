# 学习中心、几何课程与语音上线记录

2026-10-22，用户明确要求“我填了 key，全部上线”。本次发行编号 `20261022-learning-voice-v2`，范围为当前游戏客户端、NestJS API、管理台，以及已合入的恐龙公园外围动物、编号卡片与探索存档。

## 发布内容

- 独立学习中心、书屋任务、课程版本冻结、账号云进度、作品与探索纪念。
- 小猫课程与五课“几何与模型 · AI 基础”，三维形成动画、特征高亮、参数挑战、单参数训练与继续训练。
- 管理台课程编辑、系列/目标/实验配置、发布与停用；动物对话模型配置。
- 语音输入、自动朗读及语音交互偏好；百炼 CosyVoice 朗读和 Qwen ASR。
- 恐龙公园及程序外围探索、稳定动物编号、观察卡片、本机与云端探索手记。

## 配置与兼容

保留游戏与管理台独立环境文件 `/etc/island/island.env`、`/etc/island/island-admin.env`，保持 0600 权限、生产模式和开发登录关闭。保留现有文字对话、OAuth、数据库配置，不打印或复制密钥到仓库。

发布前发现朗读配置仍指向旧服务地址与旧音色；直接使用服务器现有百炼 Key，在阿里官方接口成功合成“你好，欢迎来到心灵家园。”并用 Qwen ASR 正确识别回文字。游戏/管理台语音 Key 一致。此次改为 `TTS_BASE_URL=https://dashscope.aliyuncs.com`、`TTS_VOICE=longanyang`；未填写的 `ASR_API_KEY` 在服务器内部复用已验证的百炼 Key，默认模型为 `qwen3-asr-flash`。服务端为未填音色的 CosyVoice 请求补上 `longanyang`，有对应集成测试。

CosyVoice HTTP 接口要求明确指定音色，参见 [阿里官方 HTTP 文档](https://www.alibabacloud.com/help/en/model-studio/cosyvoice-tts-http-api)。真实供应商探测仅发送固定欢迎语，没有发送用户会话或存档。

迁移 `0018_learning.sql`、`0019_exploration.sql`、`0020_geometry_learning.sql` 新增课程/学习记录/探索状态；不删除已有家园、不迁移用户身份。所有新写入启用后必须保留能识别新活动和新数据的 API；不能直接切回 entities-v1。

## 发布流程

使用 `scripts/package-production.mjs` 打包 API/Web/admin 和开源客户端源码，`scripts/activate-full-production.sh` 先备份数据库、配置、管理台 systemd 与站点链接，再短暂停止两个 API 执行事务迁移，更新服务与前端链接。保留旧哈希静态资源以支持已打开页面。Nginx 根目录保持不变，不更改官网和授权网关。

发行已完成，当前游戏 API、Web 和管理台均来自 `/opt/island/releases/20261022-learning-voice-v2`；管理台 API 的独立 WorkingDirectory 已更新，两个服务 active。

- 服务端发行代码：`f357e6e`，开源客户端：`c053039`；两仓库均已提交并推送。
- 发行包 SHA-256：`a0e6b0709c5ce0022a965381616d1dadb7a48729c855ae4f09ac2fa9faaed217`。
- 正式切换前备份：`/var/backups/island/pre-20261022-learning-voice-v2-20261022T075322Z`，包含 pg_dump、可读的 pg_restore 清单、两个 env、管理台 service、nginx 配置和三个旧链接。
- 数据库已应用 0018、0019、0020，发布课程总数 6，其中几何系列 5 课。
- 两份 env 均保持 0600，开发登录关闭；没有创建生产测试账号、管理员会话或测试家园数据。

## 验证结果

本地与隔离测试：类型检查、110 单测、46 集成测试、API/Web/admin 构建通过。学习中心共 7 个浏览器场景：首轮 5 项通过、2 项因浏览器关闭中断，单独重跑 2 项通过；恐龙探索 3 项通过（边界往返与 GPU 预算、手机尺寸控件、云端离线恢复与冲突）。测试全部使用隔离 `_test` 数据库。

线上检查：

- `scripts/check-production.mjs` 通过：游戏路由、健康、禁用开发登录、匿名存档保护、素材哈希、缺失素材 404、WebSocket 匿名拒绝。
- `scripts/check-learning-production.mjs` 通过：学习与恐龙页面、管理台课程页面的 HTML 和入口资产哈希与发行构建一致；两个站点统一登录可用标志、语音能力标志正确。
- 学习 catalog 匿名请求 401；管理课程匿名请求 401，不可信 Origin 403；学习功能开关启用。
- 通过线上 `/api/tutor/speech` 生成 132524 字节有效 WAV，再提交 `/api/tutor/asr`，返回“你好，欢迎来到心灵家园。”。仅使用固定合成文本，没有采集真人音频。
- SSH 只读核验服务状态、发行链接、文件权限、迁移与课程条目。

真实微信扫码的最终授权、微信手机录音权限和扬声器播放仍由用户真机确认；本轮不把公开端点检查当作这些场景的验收。

## 故障处理

新课程与探索记录已经可以写入，不得直接回退到不支持其 schema 的 entities-v1 API。若需临时关闭课程，在两份 env 关闭 `LEARNING_ENABLED` 并重启对应 API；保留数据库内容与新 API。前端可使用备份记录的 previous-web / previous-admin 原子切回，并继续使用兼容 API。语音问题可单独修复 provider 配置后重启；不要用旧 env 覆盖用户后来更新的 Key。需要数据恢复时先停写、另做当前备份并制定恢复方案，不自动还原旧数据库。

首次发行包解压时，macOS AppleDouble 元数据 `._0001_initial.sql` 被旧迁移扫描器当作 SQL，导致 `08P01 invalid message format`。事务自动回滚、旧 API 自动恢复，线上 schema 保持到 0017。已收紧迁移文件名为四位编号 SQL，并在打包时禁用 macOS 元数据；使用新 v2 发行目录重试，不复用失败目录。失败前备份位于 `/var/backups/island/pre-20261022-learning-voice-v1-20261022T075120Z`。
