# 小墨的声网 AI Studio 接入

2026-12-12，声网项目「Island小墨伴读」已发布智能体「岛上精读 · 小墨」。Studio 配置采用凤鸣中文识别、通义千问 Plus 和豆包语音合成。服务器用项目证书签发短期凭据，已对声网智能体列表接口验证成功。

游戏 API 的配置项为 `AGORA_APP_ID`、`AGORA_APP_CERTIFICATE` 和 `AGORA_PIPELINE_ID`。从已发布智能体详情获取 Pipeline ID。此模式使用 Studio 的内置模型与音色，服务端只覆盖当前段落的系统提示与开场白，关闭音频转储。开通前在目标环境执行 `node scripts/check-guided-voice.mjs`。入口由 `GUIDED_VOICE_ENABLED` 控制。使用自备模型凭据的旧配置继续受支持。

手机与眼镜的入口、收音授权、会话限额和结束步骤沿用[实时语音联调说明](109-guided-voice.md)。领取 Studio 资源包与 RTC、引擎计费分别核对。正式服启用状态和真机验收以本页后续记录为准。
