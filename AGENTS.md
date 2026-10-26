# Island 协作约定

本目录是独立的三维岛屿项目（React + R3F + Three.js 客户端，NestJS + Fastify + PostgreSQL 服务端）。上级 train-child 目录的亲子课程约定（单文件教学页面、lessons/ 结构等）不适用于本工程；仅保留亲子友好、自由创作、清晰反馈的设计原则。

## 状态与文档

- 当前版本、功能边界、验证命令以 `README.md` 为权威入口，动手前先读。
- 设计与发布记录在 `docs/00`–`docs/12`。功能改动同步 README；生产发布、域名或运维操作追加新的 `docs/NN` 并在 README 挂链接。
- 未实际验证的内容不得写成“已验收”；区分本地测试、隔离测试环境与线上检查，如实记录。

## 仓库结构：闭源服务端 + 开源客户端子模块

- 服务端、管理台、数据库、部署配置和文档在本仓库；客户端 `open/apps/web` 与共享包 `open/packages/contracts`、`open/packages/world-core`、`open/packages/physics-core` 在开源仓库 `JoyhouseLabs/island-open`，以 git 子模块挂在 `open/`。
- 只在本仓库根目录执行 `pnpm install`，不要在 `open/` 里单独安装。
- 修改客户端：先在 `open/` 内提交并推送开源仓库，再回本仓库提交子模块指针。
- 开源仓库不得引用本仓库的代码、配置或密钥；安全与权益校验一律在服务端完成，不依赖代码不公开。

## 本地运行与验证

- 需要 Node.js 22.12+、pnpm 10、PostgreSQL 16 命令行工具。首次：`pnpm install && pnpm db:local && pnpm db:migrate && pnpm assets:prepare && pnpm dev`（Web 在 http://localhost:5178/island ，API 在 3001）。
- 改动提交前跑：`pnpm typecheck && pnpm test && pnpm test:integration && pnpm build`。集成测试要求 `TEST_DATABASE_URL` 指向以 `_test` 结尾的数据库，不会清空开发存档。
- 停止时先对 `pnpm dev` 按 Ctrl+C，再执行 `pnpm db:stop`。

## 生产红线

- `app.joyhouse.chat`、`auth.joyhouse.chat`、`joyhouse.chat`、`joy-admin.joyhouse.chat` 均已上线。部署、域名切换与回滚步骤见 `docs/08`、`docs/11`、`docs/12`；先备份再操作。
- 建造数据开启新写入后，不可回滚不认识新字段的旧 API；故障时按 `docs/11` 的流程处理。
- 生产环境禁止 `DEV_AUTH_ENABLED`（开发账号 demo）；管理员用 `scripts/grant-admin.mjs` 授予。
- 不代替用户完成真实微信扫码/授权的最终确认；不伪造生产账号或管理员会话；不向生产存档提交测试数据。

## 已确认的技术与美术方案（2026-10-26）

- 技术栈维持：客户端 React + R3F + Three.js，服务端 NestJS + Fastify + PostgreSQL；不更换引擎，不引入 Babylon.js、Unity WebGL、Godot 等替代方案。玩法与交互增强在现有栈上扩展；物理需求用已封装的 Rapier（physics-core）。
- 美术路线维持：低多边形几何 + 纯色（可加轻纹理）材质 + 平滑渐变光影与实时软影。对标商业卡通农场类产品，属同族主流方案。toon 卡通色阶/描边渲染已于 2026-10-26 评估后决定不采用；结论：只换材质不调光收益很小，且调光是全场景改动。
- 观感升级走资产丰富度，不走材质或引擎替换：更细的模型部件、骨骼动画模型（GLB，复用狐狸管线与管理台上传入口）、场景密度与构图。引入 AI 生成模型（Tripo 等）时须先做风格统一（去 PBR 贴图转纯色/顶点色），CC0/CC-BY 资产记入 CREDITS。
- style-preview.html 对比页仅为本地开发预览，未提交，可随时删除；不影响正式构建与线上。
- 几何搭建约定（源自 2026-10-26 小屋门口台阶 z-fighting 修复，见 `Island.tsx` 的 Building 组件）：相邻或叠放的几何体不得共面——同高度顶面贴合、同平面贴面会在相机移动时深度冲突闪烁。需要贴合或叠放时，留出约 0.02 的偏移（台阶顶面高于台基、背面与墙面脱开各 2cm）。新建房屋、台阶、平台、装饰叠加几何时按此自查。
- 通行/碰撞属性统一（2026-10-26）：新增物体类型必须登记 `world-core/src/surfaces.ts` 的对应注册表（实体 / 场所道具 / 家具形状，Record 类型在编译期强制登记）；场景静态物一律写进 `world-core/src/statics.ts` 数据表，渲染与碰撞共用同一份数据，禁止再把坐标或半径手工抄写到碰撞表或渲染组件里。

## 后续明确要求优先

用户的直接要求优先于本文件默认安排；新的长期偏好应及时更新本文件。

- 长期产品方向：让用户能够组合创作并保存自己的物品，后续复用到家园。建造/物品系统设计应考虑作品定义与场景实例分离、稳定编号和版本、共享碰撞/支撑规则；当前尚未实现的创作能力不得写成已支持。
- 2026-10-23 补充方向：面向类似 Minecraft 的开放演进世界，规划引入 Rapier，优先统一物体规则、物理反馈和可组合行为，实施依据见 `docs/28-rapier-integration-plan.md`。
- 本轮按全新开发推进，历史世界数据无需保留，不为旧格式增加兼容层；无用旧代码、数据和文档可按需要直接删除，同时清理引用。执行时明确目标环境和依赖范围，生产操作仍先备份；仅因物理重建不自动清空仍在使用的账号、支付或其他独立业务。

- 2026-10-23 物理测试版已发布；当前发布与故障处理以 `docs/30` 为准。维护用 `PHYSICS_MAINTENANCE=true`，不通过关闭物理开关或退回旧 API 恢复旧写入。活跃房间容量按服务器实测调整，真机和完整组合负载仍需独立验收。
- 建筑内部可点击进入是规划中的功能（可能是书房等室内场景，复用现有场景/存档机制）。改动建筑外观、门口区域或点击交互时，不得阻断该路径：保留 Building 的 onSelect 入口语义与门口几何的可扩展性。
