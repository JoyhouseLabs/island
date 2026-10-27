# 线上切回主线（经典岛）记录

2026-10-27（北京时间），按用户要求把生产从物理测试版切回 `main` 主线版本，发布 `20261027-main-classic-v1`。入口：https://app.joyhouse.chat/island 。

## 背景与决定

同日早些时候曾把 `main` 合入 `codex/rapier-physics` 并发布 `20261027-vaporeon-v1`（记录见 physics 分支 docs/31）。用户随后明确：线上不需要引入 physics 的版本。因此本次为主线上线的正式版本——经典三维岛屿（schemaVersion 3），包含水伊布与物种注册表，以及主线已验证的通行/碰撞注册表、台阶修复、WebGL 保护和会话驱逐加固。**`main` 分支从未包含 physics 提交**；此前的合并只存在于 `codex/rapier-physics` 发布线，保留以备将来重上物理版。

## 兼容性核查（切换前完成）

- 数据库保持在 `0038` 不回滚。physics 迁移只新增表，对既有表的唯一改动是 `0035` 给 `inventory_ops` 加可空列 `request_hash`（含 NULL 允许的约束），主线 API 读写不受影响；主线 `migrate.mjs` 对已记录的超前迁移为空操作。激活时实际未执行任何新迁移。
- physics 上线时的"家具归还"两次记录均为 0，经典家园数据未被改动。
- 账号世界选择：worlds 表同时保留经典 v3 与物理 v4 行；主线客户端按 schemaVersion 挑选，最新若是物理世界则回落到已有的经典家园，没有时新建，不删除任何数据。物理世界行原样保留，重上物理版后仍可打开。

## 发布与切换

- 私有基线 `main 61967b4`，客户端 `open main 8c808aa`。发行包 `.local/20261027-main-classic-v1.tgz`，SHA-256 `55d24cb8fbc06b09158ec8a16f52a3a0ca8fd759cc254416ca0313ce89afbaff`，上传后复核一致。
- `activate-full-production.sh 20261027-main-classic-v1`：切换前备份 `/var/backups/island/pre-20261027-main-classic-v1-20261027T121112Z`（数据库 dump 与清单、env、systemd、nginx、三个 previous 指针）；停服→迁移（无操作）→环境校验（LEARNING_ENABLED=true、DEV_AUTH_ENABLED=false 保持）→三端切换→重启。该脚本会把发行包 `core-assets/` 全量同步进 `/var/lib/island/core-assets`（物理版脚本缺少的步骤），水伊布叫声随包就位。
- 服务器 env 中 `PHYSICS_ENABLED` 等物理变量保留，主线 API 不读取；physics 发行目录（`20261023-physics-beta-v1`、`20261027-vaporeon-v1`）与物理表全部保留，可随时按 docs/30/31 流程切回。

## 验证

- 服务与链接：三个 current 指针均指向本版；`island-api`、`island-admin-api`、支付核查 timer active；切换后 journal 无 error 记录。
- 公开检查：`check-production.mjs`（SPA 路由、开发登录关闭、存档保护、核心素材哈希、匿名 WebSocket 拒绝）、`check-credit-production.mjs`（12 款小铺目录、价格、两站资产与鉴权）、`check-learning-production.mjs`（学习开关、管理台来源拒绝、真实 TTS→ASR 语音链路往返）全部通过。
- `/api/physics/config` 返回 404，物理入口已随本版下线；线上入口 HTML 引用的 `index-OwVj-427.js` 与发行包一致；`/api/content/core/voice-vaporeon` 200 且哈希与包内相同。
- 真实登录后的体验（孩子账号打开经典岛、与水伊布互动）待用户试用确认。

## 回退

Web/API 可分别切回备份中的 previous 指针（`20261027-vaporeon-v1`，物理版含水伊布），数据库本次未做任何变更，双向切换均无需动数据。
