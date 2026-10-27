# 水伊布与物种注册表上线记录

2026-10-27（北京时间），按用户"上线"发布 `20261027-vaporeon-v1`。入口：https://app.joyhouse.chat/island 。

## 发布范围与源码

- 新增居民**水伊布**（vaporeon）：主岛东侧池塘边与静水池塘分区各一份活动范围，偏好水、会走到水边低头"喝水"，可点击抚摸、走近对话，专属"水泡"叫声。
- **物种注册表**：动物物种的唯一登记处收敛为 `open/packages/contracts/src/species.ts`；subject 正则、管理台物种枚举、api 物种名、叫声映射、动物行为参数、生态名字库、走近台词、解锁过滤全部从注册表派生；`AnimalMesh` 分发表与新 `PhysicsResidents` 速度表漏写物种会编译报错。
- 自主线合入（未单独发布过的已验证改动）：通行/碰撞注册表与台阶 z-fighting 修复、WebGL 上下文丢失保护、被撤销会话的实时连接驱逐与分享关闭即时逐出、CI 路由鉴权检查与备份 systemd 单元。
- **合并方向说明**：`main` 合入 `codex/rapier-physics`（发布线）；`main` 分支保持不包含物理分支内容。发布从合并提交构建，避免从 main 直接发布导致线上物理功能回滚。

私有基线 `617cc8d`（main `61967b4` 合入 `3f2ac30`），客户端基线 `8ad3e68`。发行包 `.local/20261027-vaporeon-v1.tgz`，SHA-256 `5e51e99612305c3f037c444ebb9f022cc9f573cf1244032eee1d6f67547dd128`，上传后复核一致。锁文件、Rapier WASM 哈希与上一版相同（无依赖变化）；无新增数据库迁移（线上保持 `0038`，39 项）。

## 备份与切换

`bash scripts/activate-physics-production.sh 20261027-vaporeon-v1 <旧api> <旧web> <旧admin>`，旧版为 `20261023-physics-beta-v1`。备份：`/var/backups/island/pre-20261027-vaporeon-v1-20261027T112403Z`（数据库 dump 与清单、两份 env、systemd、nginx 配置、三个 previous 指针）。切换期间 API 短暂重启，健康检查重试后通过；服务与支付核查 timer 均 active。

**素材同步补丁（激活后修复）**：激活脚本只切换 data 软链，不同步 `core-assets`；`/var/lib/island/core-assets` 缺少新增的 `voice-vaporeon.wav`，API 返回 404。已把发行包内 `manifest.json` 与 `voice-vaporeon.wav` 补拷入该目录（旧 manifest 备份到同一备份目录），线上 manifest 现含 11 项素材，叫声文件 SHA-256 与发行包一致。后续发布若新增 core 素材，需在激活脚本中补同步步骤。

## 验证

合并树本地：typecheck 0 错、275 项单元测试、133 项隔离库集成测试（其中 physics 采集一项在全量并发下偶发一次失败，单独与整体重跑均通过）、physics worker 测试、`check-auth` 路由鉴权、生产构建、`test-physics-release.mjs` 发布预演（空库/0022 升级/家具归还幂等）通过；浏览器冒烟确认 physics 主岛与子场景正常渲染、长颈鹿与狐狸居民在活动中。素材合成重构后既有 10 项素材 SHA-256 与重构前逐一相同。

线上公开检查：`check-physics-production.mjs`（物理配置、2 房间上限、15 模板、12 个懒加载模块哈希、旧写入口退役、匿名 socket 拒绝、publicCommit 与发行包一致）、`check-credit-production.mjs`（小铺目录、价格、两站资产与鉴权）、`check-production.mjs`（SPA 路由、开发登录关闭、存档保护、核心素材哈希、WebSocket 拒绝）全部通过；API journal 切换后无 error 级记录。真实登录后的水伊布实际互动、微信真机表现与物理负载不在本轮自动验收内，待用户试用确认。

## 故障处理

需要回退 Web 时将 `/var/www/island-web/current` 切回备份 `previous-web`（`20261023-physics-beta-v1/web`），API 可保留新版本（无破坏性变更）；数据库无需回滚。若叫声素材异常，`/var/lib/island/core-assets/manifest.json` 的旧版在上述备份目录。
