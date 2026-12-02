# 实体交互档案与有界生态 · 三期实施方案

2026-10-22 制定。把岛上的物品升级为可交互的学习与沟通载体，统一规划、分三期落地，每期独立上线、独立回滚。本文件记录需求决策、数据模型与各期边界；完成状态以 README 为准。

## 需求与已拍板决策

1. **第一期（已完成）：知识卡片（认知型）**——采集物和动物可打开"知识卡"（分类、特性、配图、朗读）；内置官方 12 张中文卡（面向约 6 岁），管理台可自建/覆盖。
2. **第二期：对话型实体**——动物可深聊（物种人格 + LLM + 发音），告示牌等少数魔法物品可说话；花、长椅、石头保持安静。
3. **第三期：动物生态（有界）**——相遇触发追逐/结伴/躲藏等可见行为；偶发繁衍增员、离散减员，数量有上下限；参观者同步可见；**不做**捕食/饥饿/死亡模拟。

## 架构总立场

三期都不修改 `worldSchema`/`deviceSchema`，不动 `schemaVersion 3`。依据：客户端对整份快照做 strict `safeParse`（`open/apps/web/src/useWorld.ts`），新增字段会让未升级客户端**读取**失败。新数据只走三条既有安全通道：

- **内容平台**：`content_items/content_versions/island_installs`（kind 新增 `card`）；
- **契约内静态数据**：内置卡/内置人格随包发布，安装版按 id 覆盖（内置书同模式）；
- **纯函数推导**：生态状态 = f(种子, 墙钟 tick)，宿主与访客独立推导同一结果（狐狸墙钟巡游同思路），不进服务端存储。

## 统一 subject 交互模型

一切可交互实体有统一标识（`open/packages/contracts/src/interactions.ts` 的 `subjectSchema`）：

| subject | 例子 | 用途 |
|---|---|---|
| `forage:<kind>` | `forage:crab` | 采集物的知识卡 |
| `species:<s>` | `species:fox` | 四内置物种的卡与默认人格 |
| `resident:<名>` | `resident:团团` | 内置居民个体的深聊记忆键 |
| `content:<id>` | `content:moon-cat` | 管理台动物（沿用现有 agent id） |
| `device:<uuid>` | `device:…` | 建造设备（告示牌）的对话键 |

`interactions.ts` 同时承载 `builtinPersonas`（内置四物种默认人格）、`CHILD_SAFETY_RULES`（所有说话实体共用的安全规则）、`speakerProfileSchema`（服务端 speaker 解析的统一输出，第二期使用）。

## 能力开关

`apps/api/src/core/features.ts`，三个独立环境变量（默认全关），`GET /api/capabilities` 的 `features` 字段暴露；客户端 `contentStore.featuresStatus()` 缓存读取、失败读全关：

- `KNOWLEDGE_CARDS_ENABLED` —— 关闭时 `/content/cards` 403、管理台保存/发布 403、客户端不挂 CardModal（点击无响应，回退现状）。
- `SPEAKING_ENTITIES_ENABLED`（第二期）、`ECOLOGY_ENABLED`（第三期）—— 同模式。

## 第一期：知识卡片（已实现）

数据流：`contracts builtinCards` + `content_items(kind=card)` → `GET /api/content/cards?world&t`（`cardsFor` 按 id 合并、安装版覆盖）→ `contentStore` → `cards/CardModal`。

- 契约：`open/packages/contracts/src/cards.ts`（`knowledgeCardSchema`：id/subject/title/subtitle/taxa 四级/facts≤6/look≤200/image?）+ `builtinCards` 12 张。
- 数据库：`0017_card.sql` 仅放宽 kind CHECK（超集，旧 API 不受影响）。
- 服务端：`admin.ts`（card 的 list/save/publish/retire + overview，保存/发布前 `requireFeature("cards")`，image 引用 `checkAsset` 校验）、`content.ts`（`cardsFor` + `GET /content/cards`，复用 `owner()` 支持访客 token）。
- 客户端：`cards/store.ts`（模块级打开状态）+ `cards/CardModal.tsx`（弹窗 + 「读给我听」走 `tutor/speech` 双通道 TTS，Esc/背板关闭，切卡停止朗读）；采集物 `Collectibles.tsx` 加 onClick（`e.delta>5` 过滤拖拽）开卡；背包收集格（`PlayerPanel.tsx`）加 onClick 开卡（恒定入口）；`HomeSession`/`VisitSession` 各挂一次 CardModal（覆盖全部页面含访客态）。
- 管理台：`pages/Cards.tsx`（列表/编辑/发布/下架，subject 下拉+手填，配图从素材库选），`api.ts` CRUD，路由与导航「图鉴卡片」。

## 第二期：对话型实体（已实现）

零迁移、零快照改动。魔法物品 persona 决策记录：

零迁移、零快照改动。魔法物品 persona 决策记录：

- A. sign 设备 schema 加可选 `speaker` 字段 —— 否：strict 判别联合，旧客户端整份世界解析失败；要走 building 式双端协同 + 新协议名 + 409，成本高。
- B. scene content document 存 persona —— 可行但外观与人格分家，旧客户端笔记列表会看到未知 kind。
- **C.（采纳）不存 persona**：告示牌的 `lines` 本就是家长/孩子写的话，服务端以 lines 为"它知道的事"+固定"爱聊天木牌"模板人格拼 prompt。零 schema 改动；体验上"牌子说的是它上面写的话"。自定义人格的升级路径：sign 加可选字段 + 新协议名 `signSpeakersV1` 走标准双端发布。

服务端 `npc.ts`：`speaker()` 泛化为 `resolveSpeaker()`（裸 slug 逐字保留现有行为；`content:` 同前；`species:`/`resident:` 查 `builtinPersonas`（经 world-core residents 反查物种）；`device:` 经 `readableOwner` 查该岛设备、仅放行 `island:sign`）；`npcSystemPrompt` 改收 `speakerProfileSchema`；记忆复用 `npc_memories/npc_messages`（speaker_id 直接存 subject key）。客户端：`devices/SpeakingSigns.tsx`（sign 注册进 agent registry，对话链路自动可用）、`animals/personas.ts`（`personaFor` 统一判定）、`dialogue/scripts.ts` 加 sign 话术、`NpcChat` 回复后 TTS 发音。

落地时的实际补充（2026-10-22）：

- `subjectSchema` 拆到独立 `contracts/src/subject.ts`（content.ts 校验 speakerId 需要它，import interactions 会成环）；`npcChatRequestSchema.speakerId` 放宽为「裸 slug 或 subject 键」，并加可选 `world`/`token`。
- `WorldsService.readableWorld()`：设备对话的世界访问检查走**分享根**（子场景沿用父岛的 sharing/token），避免访客持子场景 id 被拒；`npc.chat` 只查一次世界并复用 snapshot。
- **修复既有缺口**：`IslandPage`（主岛）此前从未渲染 TalkPrompt/DialogueBox/NpcChat（只有参观页有）——主岛对话 UI 本次补上，否则"和团团深聊"在主岛不可达。
- 告示牌只在房间场景（SceneExperience/VisitScenePage）注册；主岛目前不能放置建造设备，不挂 SpeakingSigns。
- `NpcChat`：回复完成后 `speak()` 朗读（可静音，默认开；沿用服务端 TTS→浏览器合成双通道），关闭面板即停；设备会话自动附 `world`/`token`。
- 安全规则 `CHILD_SAFETY_RULES` 从 npc.ts 抽入 contracts，所有说话实体共用。

**第二期验证（2026-10-22 本地，DeepSeek 真实 LLM）**：typecheck/81 单测/36 集成（新增表驱动：species/resident/device/裸 slug 回归/403 开关/404 路径/访客 token/记忆按 subject 落库）/build 全过；Chrome 实测：主岛 requestTalk 团团 → 问候 →「再多聊聊」→ 流式回复；API 放置告示牌后 /library 页注册为对话 agent → 木牌问候 → 深聊回复引用牌上文字（"你猜怎么着？我身上写着…"）。

## 第三期：动物生态（已实现）

`open/packages/world-core/src/ecology.ts` 纯函数：`ECOLOGY_TICK_MS=6h`；`baseEcology()`（=主岛花名册基线）；`stepEcology(state,toTick,seed,season)`；`ecologyState(seed,tick,season,last?)` 带缓存重放（MAX_REPLAY_TICKS=240 挡板）；`ecologyPlan(seed,slot10min,members)` 每 10 分钟槽 0-1 组相遇安排（meet 50%/chase 30%/hide 20%）。

不进世界快照的理由：状态是 (seed,tick,season) 纯函数，宿主/访客独立推导一致，持久化无正确性收益，而 strict safeParse + replace/lease + `ecologyV1` 409 协同发布的成本不值得。"温和持久化"用客户端 localStorage 缓存（免长重放 + 出生日志跨会话）。客户端：`animals/ecologyStore.ts`（useEcology 每 30s 检查 tick，新事件 toast + `emitGrowth`，`activeEncounter(id)` 供动物查询本槽安排）、`animals/index.tsx` roster 并入 ecology members（born 成员渲染为普通 `<Animal>`，注册进 registry 后宿主 agents 帧自动转发、访客 RemoteAgents 自动插值）、`Animal.tsx` 相遇升级为"计划驱动为主、自发为辅"（安排内走向会面点：meet 走现有 chat 流程、chase 在聊天结束时必定转追逐、hide 走到最近树后趴下打盹）。

落地时的实际补充（2026-10-22）：

- **繁衍规则微调**：原设计"同物种成体≥2 才繁衍"在主岛永远不触发（每物种基线只有 1 只）。改为"岛上有空位时偶有新朋友搬来"（概率 0.08×季节系数，物种从基线随机选）——对 6 岁孩子是"新朋友来岛上住"，同样有界：基线永不离开、born 总数 ≤6、每物种 ≤基线+2、每 tick 至多一次出生或离开。
- 帧优先级：registry 挂载顺序即发送顺序（基线 → content 动物 → 生态成员 → 设备），`sendAgents` 截前 24，基础角色天然永不下帧，无需显式排序。
- 狼的门控在渲染侧过滤（born 狼成员在解锁前不显示）；推导本身保持纯函数。
- 生态成员（`eco-*`）暂不接深聊（greeting 闲聊照常）；后续可给 `resident:<生成名>` 建服务端名册。

已知无害偏差：tick 边界宿主与自跑访客短暂差一名成员（宿主在线以 agents 帧为准）；访客自跑可能多算狼（本地解锁进度不同）。

## 验证记录（三期，2026-10-22 本地）

- `pnpm typecheck`、`pnpm test`（89 项：第一期 cards.test.ts、第三期 ecology.test.ts——确定性、一年有界漂移、逐步=一次性重放、缓存恢复与重放挡板、名字/ id 唯一、相遇计划确定性）、`pnpm test:integration`（36 项）、`pnpm build` 全部通过（本机 Node 22.23 / pnpm 10.24）。
- 第一期浏览器实测（Chrome，本地 dev）：背包收集格点「螃蟹」开卡；沙滩直接点击 3D 贝壳开卡（房间页默认步行跟随相机，自动化点击需实时投影）。
- 第二期浏览器实测（真实 DeepSeek）：主岛 requestTalk 团团 →「再多聊聊」→ 流式回复；API 放置告示牌后 /library 注册为对话 agent → 木牌问候 → 深聊引用牌上文字；访客 token 集成测试覆盖。
- 第三期浏览器实测（Chrome，本地 dev）：主岛推导出 基线3只+新生5只（wolf 基线+2、giraffe 基线+2、panda 基线+1，全部在有界范围内；未解锁的狼——基线与新生——均不渲染）；当前 10 分钟槽确定性安排 团团↔高高 于 (-16,22) 相遇，两只动物实测向会面点收敛（距离 41→28、48→16）；新生成员有实时位置与动作（小圆圆 action=greet 在团团家附近）；无页面错误。首载不重播旧新闻（toast 只报新增事件）。
- 待人工确认：真机朗读音质；管理台自建卡片的实际编辑体验；手机窄屏下卡片/聊天面板；生产开闸后的真机与访客双端一致性。
