# 装置编辑与访客标签修复上线记录

2026-10-23（北京时间）。用户明确要求部署上线后，发布前端 `20261023-device-editor-v1`。入口为 [Island](https://app.joyhouse.chat/library)，已经打开的页面需要刷新加载新代码。

同日后续训练中心发布已接续上线：当前 API/Web/admin 均为 `20261023-training-v1`，保留本次五个客户端文件的修复，详见 [训练中心上线记录](27-training-production-release.md)。下面记录装置独立发布当时的范围与验证，不作为当前三个服务的版本声明。

## 发布范围

- 告示牌、命名牌打开期间跟随云端文字更新；有本机稿时保留输入和编辑基线，显示冲突对照，刷新后可继续恢复。
- 装置切换隔离异步读取，草稿读取完成前禁用编辑；布局拒绝修改时保留文字。
- 玩家名牌和气泡采用随场景清理的纯文字标签，修复独立 React root 卸载和 `removeChild` 异常。

本次是前端独立发布，没有迁移数据库、重启 API、更新管理台或调整支付、授权、语音配置。未发布本地训练系统和物品工坊。审查中新发现的 WebSocket 撤权等问题列入 [结构审查与改进计划](26-architecture-review.md)，没有将其写成已修复。

## 固定源码与发行包

生产原版本为 `20261022-credit-shop-v2`。主分支已经包含其他尚未发布功能，因此从对应服务端基线 `2b5cff1`、客户端基线 `46b19bd` 建立隔离源码，仅移入此次五个客户端文件的修改。

- 发布客户端提交：`972fb8e447f36d4a31c6b7b9ccb362bc71412f03`，分支 `release/20261023-device-editor-fix`，已推送开源仓库。
- 主分支对应修复提交：`bbd4439`，已推送；主仓库子模块跟随主分支，部署源码由发行 manifest 单独记录。
- Web 目录：`/var/www/island-web/releases/20261023-device-editor-v1/web`。
- API 和管理台继续使用 `/opt/island/releases/20261022-credit-shop-v2`。
- 发行包 SHA-256：`7c55b0cd1c7babcea9763809c07aba7bf16ca4b9460ae94b91f94ac3c7c93ada`，上传后在服务器核对一致。
- 对应客户端源码归档 SHA-256：`c4e27135929938b7af78e8b96d103a439630cad21cb6794e29a41d014feb9eb8`，原下载地址同步更新。
- 发行根目录 `RELEASE.json` 记录来源提交、旧 API/Web 版本、锁文件/入口/源码哈希及验证数量。

## 备份与切换

备份位于 `/var/backups/island/pre-web-20261023-device-editor-v1-20261022T165709Z`，包含数据库 dump、经 `pg_restore --list` 检查的清单、两份 env、游戏 Nginx 配置和原 API/Web/admin 指针。本次没有执行完整数据库恢复演练。

新增 `scripts/activate-web-production.sh`：获得发布锁，验证预期旧前端，完成备份，保留旧哈希静态资源，再原子切换 Web 链接。切换后通过本机 TLS 访问核对实际 HTML，确认 API/admin 指针未变且服务仍 active；激活过程中失败则切回原前端。配置与备份逐字节比较相同，凭据没有输出或复制到仓库。

## 验证

固定发布源码通过类型检查、124 项单元测试、55 项 PostgreSQL 集成测试、API/Web 构建及 12 项 Chrome 浏览器回归。所有写入验收只使用隔离 `_test` 库。主分支上一轮的 132/67 项结果与发布分支范围不同，不能混写成发布源码的测试数量。

线上 `scripts/check-production.mjs` 通过：SPA 路由、API 健康、禁用开发登录、匿名存档保护、核心资源哈希、缺失资源 404、匿名 WebSocket 拒绝。游戏与管理台的充值选项仍为 6/18/30 元对应 600/1800/3000 Credit，H5 关闭；12 款商品及管理台 HTML 与原发布保持一致。两个 API 和自动查单 timer 均 active，近期 error 级别服务日志无记录。

`scripts/check-web-production.mjs` 核对线上 HTML、入口资产和客户端源码归档哈希；Chrome 桌面 1440 × 1000、触摸视口 390 × 844 均通过书屋建造、石块选择、装置面板和告示牌预览检查，无横向溢出、页面异常或世界存档写入。手机视口检查不等同于手机实机验收。

后续训练发布切换完成后，使用 `.local/20261023-training-v1` 作为预期产物，再次执行上述线上检查，桌面、触摸视口及资产/源码哈希全部通过；重新读取三个 current 指针及服务状态，均与训练发布记录一致。

## 回退与限制

若前端有问题，先核对当前链接仍为本次版本，然后将 `/var/www/island-web/current` 原子切回备份 `previous-web` 记录的 `/opt/island/releases/20261022-credit-shop-v2/web`。保留当前 API 和数据库；不要恢复旧数据库或覆盖用户后来更新的配置。

本次没有代替用户微信授权、付款，也没有创建生产测试账号或写入生产存档。手机实机、双物理设备和接近 48 MiB 上限备份压力仍未验收。
