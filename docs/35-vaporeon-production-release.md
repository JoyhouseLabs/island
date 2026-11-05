# 水伊布新造型上线

2026-11-05 发布前端 `20261105-vaporeon-v2` 到 https://island.joyhouse.chat/island 。客户端提交 `54fadfa7f76dd4d3ffc87067de0f36c063790add` 已推送 `JoyhouseLabs/island-open`。API 与管理台保留 `20261030-geometric-cat-v1`，本次没有数据库迁移或配置变更。

## 模型与范围

主岛东侧池塘及池塘分区的既有水伊布共用新模型：细长头角、浅黄色展开鳍耳、白色颈圈、略倾斜的圆角眼睛与上部高光；闭嘴为小弯嘴，张嘴显示深色口腔和粉色舌头。脸部白色椭圆已移除。弯曲的长蓝尾接双叶尾鳍，连续深蓝背刺延伸至接近尾鳍，沿尾端逐渐变小，与尾身同步摇动。

使用当前生产对应主线建立隔离源码，仅替换 `AnimalMesh.tsx` 后构建。未混入本地桌面微信登录、互动书或预览页；小猫及原有功能继续保留。客户端源码归档包含该提交的本地预览源文件，正式站点未增加预览入口。

## 发布、备份与回退

- Web：`/var/www/island-web/releases/20261105-vaporeon-v2/web`。
- 前版 Web：`/opt/island/releases/20261030-geometric-cat-v1/web`。
- 备份：`/var/backups/island/pre-web-20261105-vaporeon-v2-20261105T110850Z`。
- 发行包 SHA-256：`44172df91ad9393662058634dabe65583f8cd946eb918faf22042cea3cc21785`。
- `RELEASE.json` 记录客户端提交、服务端基线、源码与锁文件哈希，以及 97 个发布文件的 SHA-256。
- 备份包含 PostgreSQL dump（`pg_restore --list` 检查通过）、两个服务环境文件、Island Nginx 配置和三个原目录指针。未进行数据库恢复演练。
- 发布脚本已将验证域名从旧 app 域名改为 `island.joyhouse.chat`；获取部署锁、核对旧指针、完成备份、保留旧哈希静态资源，再原子切换 Web。
- 切换后入口 HTML 对比成功；两个环境文件逐字节一致；API/admin 指针未变且服务 active。没有重启 API 或写入生产测试存档。

需要回退时，先核对当前 Web 仍为本版，在发布锁内把 `/var/www/island-web/current` 原子指向上述前版 Web；保留 API、管理台、配置和数据库，不用旧数据库覆盖后续用户数据。

## 验证及限制

- 隔离源码 `pnpm typecheck`、`pnpm test`（25 个文件、148 项）、`pnpm build` 通过；激活脚本语法检查通过。
- `pnpm test:integration` 已尝试，73 项在测试数据库连接阶段因 `EPERM 127.0.0.1:15432` 失败；本机数据库启动也受共享内存权限限制。此结果不是集成测试通过。
- 当前浏览器工具返回 `browser access host is unavailable`，未执行本次桌面/手机浏览器回归或线上动画操作验收。用户此前已通过独立预览反馈并确认发布最新版；不能据此宣称主岛浏览器回归已通过。
- 上线后公开 `/island`、`/garden`、`/library`、`/pond` 返回正确发行 HTML；全部 97 个公开发布文件（含动物代码与对应源码归档）的 SHA-256 校验通过。
- 从本地网络再次独立下载入口和 `animals-woLBPclI.js`，与发行包逐字节一致。
- 线上健康接口 `status=ok`；开发登录仍关闭，统一授权保持开启。没有进行真实微信授权或生产存档写入。

本地构建/检查记录位于 `.local/vaporeon-final-*.log`；独立预览保留在上级项目 `work/vaporeon-preview/index.html`。暂存的 `.local/vaporeon-release-src` 早于尾部背刺改动并标有 `RELEASE-NOT-READY.txt`，不能用于后续发布。
