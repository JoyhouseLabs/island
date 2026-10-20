# 后端选型决策 v0.1

日期：2026-10-17。状态：用户已确认 NestJS + Fastify；PostgreSQL 与 TypeScript 为整体技术基线，未安装依赖或实现后端。具体软件版本在 P0 按兼容矩阵验证后锁定。总入口见 [整体方案](00-master-plan.md)。

## 1. 选型

| 层 | 技术 | 职责 |
|---|---|---|
| 运行时与语言 | Node.js 当前受支持 LTS + TypeScript | API、业务逻辑与共享契约 |
| 后端框架 | NestJS | 模块、依赖注入、权限入口、验证、错误处理与服务组织 |
| HTTP 适配器 | Fastify | HTTP 请求处理；使用与之兼容的插件 |
| 数据库 | PostgreSQL | 世界版本、权限、编辑租约、内容目录、权益和订单 |
| 数据访问 | Drizzle ORM + 审核后的 SQL migration | 类型化查询、显式事务、约束与迁移 |
| 异步任务 | BullMQ + Redis | 上传校验、资源转换、缩略图和发布任务 |
| 大文件 | S3 兼容对象存储 + CDN | GLB、纹理、声音、大快照与下载分发 |
| 外部接口 | REST + OpenAPI | 前端、编辑器及后续创作者 SDK 的稳定协议 |
| 身份 | 微信网站应用登录 + 微信内 H5 网页授权适配 | 内部 userId 统一世界与权益，服务端可撤销会话 |

NestJS 是应用框架，Fastify 是底层 HTTP 适配器，两者是一个组合。选择 Fastify 不代表实际业务吞吐已获保证；关键瓶颈仍需用真实存档和资源流程测量。

## 2. 为什么选择 NestJS

项目已经包含账号、云存档、内容目录、上传处理、创作者发布、购买权益与管理功能。统一模块、权限入口和依赖组织有利于多人并行，避免每个业务模块采用不同的接口与异常风格。

NestJS 带来更多约定、装饰器与结构代码，这是接受的开发成本。轻量 HTTP 框架也能完成项目，但需要团队自行建立同等的模块和治理约定；当前选择以统一结构为优先。

## 3. 为什么 PostgreSQL + Drizzle

账号归属、包版本、依赖、订单与权益适合关系表、外键、唯一约束和事务。植物参数、环境配置等可扩展数据可使用 JSONB，但仍须运行时校验与版本化，不能把所有业务都塞进一个世界 JSON 字段。

Drizzle 用于类型化 SQL 与事务，便于显式实现 revision 条件更新、编辑租约校验和幂等提交。选择理由是项目偏好明确的 SQL/事务边界，不是宣称其他 ORM 不支持这些能力。

初期表组：users/auth_identities、worlds/world_memberships、world_revisions/scene_snapshots、world_leases、content_packages/package_versions/package_dependencies、asset_objects、entitlement_grants、idempotency_records、outbox_events。订单与支付事件表在商业阶段加入。

微信接入补充 wechat_union_links、auth_attempts、sessions。应用身份按 appId + openId 区分，可靠取得且同一开放平台范围内的 UnionID 用于关联，不能按昵称或头像合并。具体见 [微信登录设计](07-wechat-identity.md)。

大二进制资源与大快照放对象存储，数据库保留已校验对象引用、hash、归属和版本。小型元数据与受限增量可直接保存到 PostgreSQL。

## 4. 模块与部署

业务模块：Identity、Worlds、Sync、Content、Assets、Publishing、Entitlements、Commerce。初期一个 API 服务按模块组织，后台加工使用独立 worker 进程，可同仓发布并独立扩容。

CPU 密集的模型转换、纹理压缩与音频转码不能直接运行在 API 请求的事件循环中；worker 调用有时间/内存/并发限制的独立进程或专用工具。队列与数据库使用不同连接和独立生命周期。

Redis 用于队列与可丢弃缓存；世界头版本、租约 fencingToken、权益和订单以 PostgreSQL 为权威。队列按可能重复执行设计，任务携带稳定 ID，处理器幂等。需保证数据库提交后任务最终发出时使用事务 outbox，不将“写库后直接发队列”视为原子操作。

不要因 NestJS 提供相关能力就提前拆微服务、引入 Kafka、GraphQL 或多人游戏服务器。未来多人实时模拟可独立评估，现阶段后端主要保存世界、管理内容和执行加工任务。

## 5. 前后端共享边界

共享包只包含 API 契约、运行时校验 schema、内容包格式、稳定 ID 与可纯函数执行的规则。浏览器不能导入数据库模型、数据库连接、NestJS 服务或服务端凭据。

TypeScript 类型不提供运行时输入校验：外部请求、存档与内容包均需校验，不能通过类型断言直接信任。OpenAPI 从受维护的 API 契约生成并进行一致性检查，客户端通过生成 SDK 或类型化客户端调用。

所有用户数据访问先验证身份和世界权限。数据库运行角色使用最小权限；若增加行级安全，必须设计连接池下的请求身份传递并测试，不能只打开 RLS 开关就假定完成租户隔离。

## 6. P0 落地顺序

1. NestJS + Fastify 服务，配置校验、健康检查、结构化日志和统一错误返回。
2. PostgreSQL + Drizzle migration，世界与版本表，测试身份适配器和生产身份服务接口分离。
3. 创建、读取、条件保存世界，验证两设备冲突、旧租约和重复提交。
4. 对象存储适配器与免费内容目录，加载一份远程 GLB 和音效，测试上传未完成不可发布。
5. 进入内容上传加工阶段时加入 BullMQ + Redis worker，验证重试、取消与发布幂等。

开发环境可采用容器启动 PostgreSQL，加入队列时再启动 Redis；对象存储可采用本地兼容服务或专用开发 bucket。当前选型不创建任何云服务、不接入真实付款。

生产迁移使用受审查、可追踪的迁移文件，由受控发布任务执行，不在每个 API 实例启动时自动改表。数据库集成测试使用真实 PostgreSQL 验证事务和并发，不用 SQLite 代替。

## 7. 依据

- [NestJS 架构与 TypeScript 支持](https://docs.nestjs.com/)
- [NestJS Fastify 适配器](https://docs.nestjs.com/techniques/performance)
- [NestJS BullMQ 队列集成](https://docs.nestjs.com/techniques/queues)
- [Drizzle 事务](https://orm.drizzle.team/docs/transactions)
- [PostgreSQL 行级安全](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
