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

发布操作与线上检查结果将在实际完成后补充。

首次发行包解压时，macOS AppleDouble 元数据 `._0001_initial.sql` 被旧迁移扫描器当作 SQL，导致 `08P01 invalid message format`。事务自动回滚、旧 API 自动恢复，线上 schema 保持到 0017。已收紧迁移文件名为四位编号 SQL，并在打包时禁用 macOS 元数据；使用新 v2 发行目录重试，不复用失败目录。失败前备份位于 `/var/backups/island/pre-20261022-learning-voice-v1-20261022T075120Z`。
