# 158 · 家庭与学校独立运行 Island

2026-12-14 · 原验证基于 0055。使用[内容源与许愿版](159-extension-market-and-wishes.md)请迁移至 0057。配套[验收记录](157-pack-release-candidate.md)。下列域名、路径和证书都是替换项。已验证本机回环双站，局域网 DNS、TLS、反向代理、发信和真机须在实际部署地验证。

### 课程包灰度开关

游戏和管理 API 使用一致的发布范围。生产环境默认关闭新包写入，设置 `ISLAND_PACK_IMPORT_ENABLED=true` 开放管理员导入、组包和保存。另用 `ISLAND_PACK_ROLLOUT=review` 只允许待审，`flat` 可发布单课和平地地图，`all` 包含多层地图，须先完成设备验收。收紧范围后已有绑定仍可继续，风险包应另行紧急停用。在线来源、管理员 AI 许愿、活动插件分别配置，详见[扩展说明](159-extension-market-and-wishes.md)。

## 一套站点一个后台

每个站点独立持有游戏域名、管理域名、API、数据库、素材目录、管理员和设备会话。游戏和管理台都经各自同源的 `/api/` 访问本站 API。JoyHouse 官方站没有管理学校的权限。交换的是审核过的内容文件，学生、班级、配对、模型配置、存档和任务证据都留在原站。相同邮箱在两站是两个账号。当前没有自动同步或远程撤回。

家庭单机可在本机解析两个专用名称到回环地址，HTTPS 仅监听本机。校园站把两个名称解析到内网反代，设备信任校园 CA，管理入口仅允许管理网段。两种模式都把数据库和 API 端口留在受控主机内。眼镜要访问局域网可达的游戏域名，在主岛「岛上向导」配对一次。眼镜里的 localhost 指眼镜自身。

## 安装和迁移

1. 准备 Node.js 22.12+、pnpm 10、PostgreSQL 16 和匹配的两个仓库工作树。准备独立数据库和有迁移权限的所有者。保留工作区依赖、`open/packages/pack-tools` 及共享包构建产物。服务端启动会加载归档模块。全程在外层项目根目录运行。
2. 从[配置样例](../infra/island-self-host.env.example)复制出新的私有 `.env`，权限 600。填写本站连接串、绝对目录和两个 HTTPS 来源，来源不带路径和结尾斜杠。不要复制其他站的环境或继承无关环境变量。升级已有站点先按下文停写、备份并在副本演练。不要在已有数据库运行初始化或测试命令。
3. 联网准备机先执行 `pnpm install --frozen-lockfile`、`pnpm assets:prepare`。离线安装要提前带齐匹配系统和架构的 Node、pnpm、依赖缓存、完整源码、`open/apps/web/public/assets` 和清单。预备机上先用空目录演练。下列命令适用于依赖已缓存、核心素材已备齐的环境。检查项目脚本所需的本地工具已装好。

```sh
pnpm install --offline --frozen-lockfile
node --env-file=.env scripts/copy-core-assets.mjs
export VITE_ISLAND_NAME='林间学堂'
export VITE_ISLAND_HOME_URL='' VITE_ISLAND_UPDATES_URL=''
pnpm build
pnpm --filter @island/admin build
pnpm db:migrate
node --env-file=.env scripts/check-site-backup.mjs
pnpm --filter @island/api start
```

站名与两个外链为 Web 构建时参数。留空隐藏相应入口，省略外链变量保留官方链接。勿把凭据放入 VITE 变量。生产禁止开发账号。用[反代样例](../infra/nginx/island-self-host.conf.example)配置两个来源，替换域名、证书和静态根目录，先执行 `nginx -t`。确保 `.mjs` 返回脚本类型，`/api/` 支持 WebSocket 与流式响应，`/packs/` 和 `/learn/` 可刷新，管理台只为同源 GET/HEAD 补齐缺失的 Origin。示例上传限制 10 MiB，课程包上限 8 MiB。需要更大媒体时另审上传策略。

用游戏域名检查 `/api/health`，由站点负责人自己注册首个邮箱账号。运维核实账号后在本站根目录执行 `node --env-file=.env scripts/grant-admin.mjs <账号UUID>`，再到管理域名用该账号独立登录。未配置 SMTP 时可注册和登录，无法靠邮件找回密码。需要时同时配置 SMTP_URL、EMAIL_FROM 并实测收信。服务器不开启微信、外部统一登录、支付、图片视频生成、语音或云模型的密钥。限制进程出网并复核浏览器请求。关闭文本模型只控制文字服务。

## 内容更新与停用

在「学习 → 扩展管理」预检、试玩、核对许可、确认摘要、发布。使用合成账号演练添加、跨场景上课、退出续学和回家。发布新版前对比变更与绑定人数。新用户加入当前推荐版，已有用户仍使用原版。普通下架保留既有学习，紧急停用禁止继续读写。恢复后如需重新开放添加，再明确发布。个人移除不会清空证据。只清理从未发布的待审文件，先导出原件，再确认清理。切换推荐版本不能替代数据恢复。

## 备份和恢复演练

停止全部写入进程，保留同一时点的数据库、数据根目录、独立覆盖的 CORE_ASSETS_DIR、部署版本、构建参数和私有配置。环境与密钥单独加密保管。使用只对运维可见的新备份目录和私有 PostgreSQL 服务定义，下例 `school`、`restore_empty` 分别指源库和隔离空库。禁止将演练指向运行中的站点。

```sh
set -eu
umask 077
mkdir backup
node --env-file=.env scripts/check-site-backup.mjs > backup/before.json
pg_dump --dbname=service=school --no-owner --no-acl -Fc --file=backup/site.dump
tar -C /srv/island/data -cf backup/site-data.tar .
(cd backup && shasum -a 256 site.dump site-data.tar before.json > SHA256SUMS)
```

将备份复制到隔离环境，准备与原站同版本的代码和独立 `.env.restore`，其数据库与 `restore_empty` 对应，数据根目录为下面的空目录。若覆盖了核心素材目录，也要另行备份、校验、恢复，并更新配置。确保没有继承源库环境变量。

```sh
set -eu
(cd backup && shasum -a 256 -c SHA256SUMS)
mkdir /srv/island/recovered
tar -C /srv/island/recovered -xf backup/site-data.tar
pg_restore --dbname=service=restore_empty --exit-on-error --no-owner --no-acl backup/site.dump
node --env-file=.env.restore scripts/check-site-backup.mjs > restored.json
cmp backup/before.json restored.json
```

[只读核对脚本](../scripts/check-site-backup.mjs)逐个读取核心与上传素材，核对大小和 SHA-256，检查数据库归档摘要，比较发行记录、素材清单及迁移、绑定、学习、完成和审计数量。它不对每一条用户记录做逐字段比较。再用隔离站点确认原账号续学、旧版本访问、素材播放和管理员审计。差异先查文件名、素材编号或版本编号，停止切换并从同一备份恢复。升级只在一致的副本上重跑迁移与回归。写入新结构后禁止单独回退旧 API，禁止用整库回退覆盖后续学习。

## 可选的本地文字模型

默认 `TEXT_PROVIDER=off`。试点机预置经授权的权重，保存来源、精确版本、清单摘要和各层摘要。用本机模型服务禁用云端并限制出网。启动前核对服务实际加载的模型，禁止同名替换。切到 `local` 后只使用指定模型，回环可用 HTTP，内网只允许私有 IPv4 上的 HTTPS，证书须匹配 IP。令牌只存服务端。模型故障不改走公网。设回 off 并重启可停用。原有 `configured` 模式沿用 LLM 配置。

```sh
export LOCAL_TEXT_URL=http://127.0.0.1:11434/v1
export LOCAL_TEXT_MODEL=qwen2.5:0.5b
export LOCAL_TEXT_DIGEST=a8b0c51577010a279d933d14c2a8ab4b268079d44c5c8830c0a93900f1827c67
node scripts/check-local-text.mjs
node --env-file=.env.test scripts/check-local-text-site.mjs
```

这是本次试点的示例。摘要比对使用 Ollama 的 /api/tags，其他服务使用自己的版本核对方式。第二个脚本要求仅本机、可建库的 TEST_DATABASE_URL，库名以 _test 结尾。不要使用生产配置。脚本只发合成对话。启用前须知，书屋会发送原文片段和问题，伙伴会发送角色、对话和适用记忆，小墨文字单问会发送视野和问题，摘要会发送待整理文本。模型进程也要限制日志和数据保留。固定提示与判题不依赖模型。本地文字模式关闭配套语音合成，识别、实时通话、图片生成等有独立开关与凭据。手机和眼镜上独立推理、语音和蒸馏均未交付。

### 上线前逐项核对外部服务

本轮按服务端调用处梳理。下表中的「文本」均经过 [LlmService](../apps/api/src/core/llm.ts)，用 TEXT_PROVIDER 选择或关闭。若只允许本机推理，先用 off 启动，逐项确认用途与模型服务的数据处理范围后再启用 local。local 会影响共用此服务的后台任务，不能只看聊天界面。

| 入口 | 可能发送的内容 | 关闭与失败处理 |
|---|---|---|
| 书屋老师、选段解释 | 文本，书或课文片段、行号对应上下文、选句和问题 | 关闭文本后仍可阅读，问答失败可重试 |
| 伙伴、居民记忆与决策 | 文本，角色设定、场景、消息、近期对话、已启用的记忆和技能说明。摘要另发待整理的历史 | 关闭文本后对话和模型决策不可用。摘要失败不把推断当成记录 |
| 岛上讨论、协作 | 文本，讨论话题、角色和任务上下文。选择本地 Runner 时按任务授权送达对应设备 | 保持 SOCIETY_ENABLED 关闭，不连接 Runner。讨论失败不广播，任务失败不自动改到另一执行位置 |
| 小墨单问 | 文本，当前视野、地点、提示和本次问题 | 无模型仍可看提示。视野变化拒收过期回答 |
| 出题、训练提示 | 文本，出题要求和参考材料，或练习目标、问题、选择与允许的提示 | 关闭文本仍能做已发布题目。生成内容须核验，提示选择失败沿用固定提示 |
| 故事与创作 | 文本，创作要求、故事素材或画面描述 | 关闭文本保留人工编辑。生成草稿需要采纳，旁白改写失败可回到原描述 |
| 图像、视频与配音 | 工坊生成服务接收创作提示和所选素材，配音还需 TTS、音视频文件 | 不配置 AIAI_API_KEY，关闭配音凭据。失败不认作生成成功 |
| 录音、朗读、按轮语音 | ASR 接收录音，文字模型处理转写及上下文，TTS 接收朗读文本和声音参数 | 不配置 ASR_API_KEY，文字 off 或 local 不启用配套 TTS。语音条件不全不开始该轮 |
| 小墨和精读的持续通话 | 声网服务处理音频、会话与所配模型上下文 | GUIDED_VOICE_ENABLED=false。设备系统识别和朗读还要在设备端单独核对 |
| 非 AI 依赖 | SMTP 收件人与邮件，微信和统一登录授权，支付订单，公共链状态读取，外部视频与资料链接 | 未配置相应服务时只用本站邮箱。RESIDENT_CHAIN_RPC_ENABLED=false 跳过公共节点请求。反代样例限制连接和外部媒体，外链点击仍须设备或网络策略控制 |

桌面试点用本机 CPU/GPU 环境及独立回环进程，启动参数包含 OLLAMA_NO_CLOUD=1。复现先测两条合成消息和一次取消，再测网站与模拟设备。接入工作已在本机完成。迁往校内推理机仍需单独验证证书、并发容量和断线，预算不含训练、端侧优化或语音服务。若要核实整站离线，请从冷启动开始在隔绝公网的测试网段核对页面、服务端、后台任务、设备和推理服务的出站记录。
