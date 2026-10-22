# 技术基础与协作契约 v0.1

本文是建议冻结的接口方向，不是已实现的 API。开始并行开发前，P0 需要将这些约定落实为可编译类型、固定样例和可运行空场景。

## 1. 技术基线

- 建议技术基线更新为 React + TypeScript + Vite + R3F + Three.js；React 负责界面，R3F 组织三维呈现，世界模拟独立于组件生命周期。动物位置、物理步进与生长计算不通过 React 状态逐帧驱动。
- 后端已确认：Node.js + TypeScript + NestJS（Fastify 适配器）+ PostgreSQL，数据访问采用 Drizzle ORM；内容加工阶段加入 BullMQ + Redis，以独立 worker 进程执行。业务采用模块化单体，详情见 06-backend-stack.md。微信网站登录与 H5 网页授权统一映射内部 userId，身份与会话见 07-wechat-identity.md。
- 首版使用 WebGLRenderer，WebGPU 作为独立验证路径，不让双渲染器适配阻塞体验原型。
- GLB 为美术资产交换格式；动画通过 AnimationMixer 管理。依赖版本在 P0 实测后锁定，不在设计阶段猜测“最新版本”。
- 复杂地形、植被结构与导航构建放入 Web Worker；主线程负责交互与渲染。Worker 只传可序列化数据和 TypedArray，不传 Three.js 对象。
- 首版引入账号、云端权威存档与在线内容加载。IndexedDB 保存已同步快照、资源索引和离线草稿；JSON 导入/导出提供便携备份。跨设备同步采用版本校验与单设备写入租约，多人实时联机另行规划。详细契约见 05-cloud-content-platform.md。
- 静态植被按区域与材质分批实例化；骨骼动物先用独立模型和动画混合器，不能假设普通 InstancedMesh 自动支持独立骨骼动画。
- 预留统一物理接口，并通过 @react-three/rapier 验证地面、建筑碰撞和一个可推动物件；植物、动物行为与水面模拟保留独立系统，不把所有物体都变成动态刚体。
- PC 浏览器与移动 H5 共用世界规则，通过设备适配层切换输入、呈现预算与音频预算；具体要求见 04-audio-environment-platforms.md。

## 2. 数据与渲染分离

依赖方向：`界面命令 → 世界校验与状态 → 系统变化 → 渲染适配`。

Three.js 场景树是数据的呈现，不是存档本体。世界逻辑应能在没有 WebGL 上下文的环境中运行，以验证生成、成长与路径约束。

以下是逻辑模块目录。物理位置以 00-master-plan.md 第 10 节为准：客户端与 contracts、world-core 在开源仓库，服务端、管理台与数据库在闭源仓库。不重复维护两套实现：

```text
src/
  app/                 启动、生命周期、错误处理
  core/                ID、随机流、时钟、命令、事件、版本
  world/               世界状态、区域、锚点、空间索引
  generation/          地形、生态散布、布局生成
  simulation/          固定步长调度、成长、需求与关系
  navigation/          可行走区域、寻路、局部避障
  content/             植物、动物、建筑的定义与注册
  rendering/           Three.js 适配、镜头、水体、LOD、资源管理
  environment/         世界时间、天气、季节、天空参数
  audio/               音频上下文、混音、空间声源、资源调度
  platform/            输入映射、画质档位、前后台生命周期
  interaction/         拾取、行走、编辑、预览、撤销
  persistence/         存档、迁移、备份、导入导出
  sync/                云快照、增量队列、版本冲突、编辑租约
  assets/              内容清单、依赖解析、下载缓存与加载
  editor/              地图编辑、内容配置、预览与发布草稿
  ui/                  中文操作界面与辅助功能
  workers/             后台生成与构建任务
public/assets/         最小启动资源、占位模型与恢复场景
server/                认证接入、世界存档、内容目录、权益与编辑租约
jobs/                  上传校验、资产转换、缩略图与版本发布
fixtures/              固定世界、坏种子、导航与存档样例
```

## 3. 必须统一的空间约定

| 项目 | 契约 |
|---|---|
| 单位 | 米、秒、弧度；UI 可显示角度但存档采用弧度 |
| 世界坐标 | 右手系，Y 向上，北为 -Z，东为 +X |
| 模型正向 | 统一朝 +Z；资产导入时归一化，不各模块单独补旋转 |
| 原点 | 主岛中心参考点；实体位置属于其 sceneId 的局部世界空间 |
| 地形查询 | `sampleGround(sceneId,x,z)` 返回高度、法线、坡度和地表标签 |
| 占地 | XZ 平面多边形 + 高度范围 + 安全间距；不是渲染包围盒的简单替代 |
| 锚点 | 稳定 ID；家园、出生点、入口、主路连接点均不得因追加内容而重编号 |
| 资源归属 | 每模块只释放自己持有的资源；共享模型/材质由资源管理器引用计数 |

## 4. 世界与实体数据

建议最小类型（这里以字段清单表达；P0 实现运行时校验）：

```text
WorldSnapshot
  schemaVersion, generatorVersion, contentVersion
  contentLock, activeSceneId, sceneSnapshotRefs
  worldId, worldSeed, revision, simulationTick
  rngStateByStream
  preferences, environment
  scenes[], zones[], anchors[], routeGraph
  entities[], relationships[], lockedEntityIds[]
  playerState, returnStack[], growthState

Entity
  id, definitionId, definitionVersion, sceneId, zoneId
  kind: plant | animal | building | decoration | portal
  transform: position[3], rotationQuaternion[4], scale[3]
  seed, genotype, phenotype, simulationState
  footprint, collisionProfileId, assetVariantId
  provenance: generated | placed | evolved
  locked, createdAtTick, lastChangedRevision

ContentDefinition
  id, version, kind, parameterSchema
  habitatTags, variants[], assetManifest
  footprintRules, interactionTypes[], growthRules
  costEstimate, lodPolicy
```

`genotype` 保存可继承、可调整的形态参数；`phenotype` 保存已解析的关键结果或结果摘要。参数变化不得让已存档个体悄悄变成另一只动物。大型生成网格可缓存，但不能只有无法恢复的 GPU 数据。

世界种子之外，对“子系统 / 区域 / 实体 / 用途”派生独立随机流。新增花园不能改变整片森林已有的随机序列。持续模拟保存随机流状态或确定性的事件计数。

复现约定：在相同生成器、内容版本和固定模拟步序列下，逻辑布局与关键状态可复现；不要求跨 GPU 的水波、粒子和像素结果完全相同。

## 5. 模块之间的接口

| 接口 | 输入 | 输出与保证 |
|---|---|---|
| `generateRegion` | 种子、区域、锚点、预算、版本 | 纯数据布局与诊断；不直接写全局状态 |
| `proposeGrowth` | 世界快照、有效行为、成长步 | 增量提案；不修改受保护实体 |
| `validatePatch` | 当前 revision、提案 | 占地、连通性、预算与锁定校验结果 |
| `commitPatch` | 通过验证的提案、预期 revision | 原子提交新 revision；失败保留旧状态 |
| `planPath` | sceneId、起终点、动物碰撞档案、navRevision | 路点或明确不可达；不能悄悄穿水 |
| `instantiateView` | 实体快照、资源句柄 | 显示对象与清理句柄；不拥有世界状态 |
| `applyCommand` | 命令、参数、预期 revision | 成功变化或可显示错误；重复命令幂等 |
| `saveWorld / loadWorld` | 快照或存档标识 | 校验、迁移、备份状态；不保存 Object3D |

提案至少含 `patchId, baseRevision, operations, affectedBounds, estimatedCost, reasons`。

Worker 任务携带 `jobId, baseRevision, regionId`；返回时若世界已改变，丢弃或重新校验结果，禁止旧任务覆盖新建建筑。

命令与事实事件分开：用户发出 `PlaceBuilding`，验证成功后发布 `BuildingPlaced`；失败不能广播成功事件。事件包含 eventId、tick、sceneId 和受影响实体 ID。

首批事件：`PlantPlaced`、`AnimalInteracted`、`BuildingPlaced`、`BuildingExpanded`、`RegionVisited`、`GrowthApplied`、`SceneEntered`、`WorldSaved`。

## 6. 动物与导航

行为层决定“做什么”，导航层决定“怎么到”，动画层决定“看起来怎样”。

- 基础状态：休息、漫步、觅食表现、观察、陪伴、返回栖息地。
- 行为以低频评分更新，受个体偏好、附近兴趣点、休息需求与用户互动影响。
- 第一版采用规则网格 + A* 验证路径；地形复杂后再评估导航网格。接口不暴露具体算法。
- 网格按动物半径膨胀障碍，检查最大坡度、桥宽、水体和边缘；长颈鹿还有头部净高约束。
- 路径跟随以固定步长更新，局部避障解决短距离交错；卡住超时触发重规划，必要时回到最近有效位置并记录诊断。
- 建筑移动与树木成长只使相关区域的导航数据失效；提交前确认主要入口仍连通。
- 蝴蝶与蜜蜂使用有界飞行空间和吸引点，不能用地面 A* 替代飞行行为。
- 近处完整模拟，远处低频更新；切换距离时连续插值，避免突然跳跃。远处碰撞与关键生态约束不能完全取消。

## 7. 成长、撤销与存档

默认在明确动作完成后或累计有效游玩时间达到阈值时提出成长。每次只修改有限区域，成长动画使用旧、新结构之间的视觉过渡。

普通花草可在用户开启自动成长后提交；建筑扩建、道路改变和显著地形变化总是先预览。用户可冻结某个对象或整个区域。

撤销分两类：即时编辑用逆操作；长期成长恢复到已保存的成长检查点，并保留恢复前快照。行为事件可用于解释变化，但不要求首版做无限历史的完整事件溯源。

存档保存程序状态、玩家修改和版本。新生成器不能用旧种子直接重建并覆盖旧岛；先迁移旧数据，在副本上验证，再让新规则只作用于新区域或明确选择的对象。

IndexedDB 写入使用事务；维护最近成功快照，导入时检查文件大小、结构版本、ID 引用与参数范围。不执行导入文件中的任意脚本或外部资源地址。浏览器存储不等于永久备份，界面提供导出。

云端确认的版本是跨设备同步基线，未获确认的本地变化明确标记为待同步。服务端检查所有者权限、预期版本、租约令牌和幂等键；拒绝过期写入，保留冲突草稿。世界存档只引用固定版本内容包，不包含临时下载 URL 或第三方付费素材文件。对象存储资源和数据库快照发布按两阶段流程协调，见 05-cloud-content-platform.md。

## 8. 性能起始预算

以下均为 P0/P1 的待验证目标，不能当作已达到的性能：

| 项目 | 桌面普通画质的起始预算 |
|---|---|
| 画面 | 1080p、DPR 上限 1.5、目标 60 fps；低档目标 30 fps |
| 主岛 | 16–32 米区域块，局部更新与视锥裁剪 |
| 近景动物 | 4–8 只完整骨骼动画；远景降低更新频率 |
| 昆虫 | 20–60 个轻量实例；按画质降级 |
| 植被 | 300–800 棵树的实例布局，近景独立树受限；草按块合批 |
| 绘制 | 初始目标约 200 次 draw calls 以内、可见三角形约 50 万以内 |
| 资源 | 首屏压缩传输目标 15 MB 内，室内和秘境按需加载 |
| 长任务 | 生成分块或移入 Worker，交互期间避免超过 50 ms 的主线程任务 |

调度建议：渲染按浏览器帧率，近景移动 20 Hz 固定步插值，行为选择 2–5 Hz，生态成长按事件或更低频率。实际频率由原型验证。

至少在一台集成显卡笔记本、一台 iPhone 和一台中端 Android 手机实测，平板补充触控布局验证；记录设备、系统与浏览器版本、分辨率、p95 帧耗时、内存、draw calls、加载资源大小。微信内置浏览器已纳入首期目标，需分别在 iOS 与 Android 验收登录、音频和三维场景。预算超出时先降低阴影、草密度、水面效果和动画更新频率；核心世界状态和成长结果不因画质档位而改变。

## 9. 资产契约

- 每项资产记录来源、使用许可、作者、版本、尺寸、原点、正向、材质数和贴图大小。
- 动物基础动作统一语义：idle、walk、rest、interact；缺少动作时有明确 fallback，不能播放不存在的 clip。
- 四足动物可共享行为接口，但不假定共享骨架和动画。
- 建筑提供入口、出口、插槽、占地和碰撞轮廓；视觉窗户不自动成为可通行入口。
- 植物提供可变参数范围、至少近远两个细节等级与实例化兼容标记。
- 内容包只注册数据与受支持的生成器 ID；新增温室不应要求修改核心调度器。

## 10. 优先验证的风险

1. 生成得出但不好看：先验证一小块完整场景，再扩展变体数量。
2. 建筑和植物堵路：增量提交必须运行连通性与净空检查。
3. 动物“会滑动不会生活”：先打磨一只狐狸的状态、步速和动画匹配。
4. 随机流耦合造成旧岛变化：独立种子、版本和布局快照从第一天进入契约。
5. 生成结构无限膨胀：递归深度、分枝数、占地与资源成本均有硬上限。
6. 个性化变成套路：优先尊重显式选择，限制自动推断，提供自由编辑。
