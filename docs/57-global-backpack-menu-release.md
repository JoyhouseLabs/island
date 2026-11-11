# 全场景背包与菜单生产发布

2026-11-11 17:57（Asia/Shanghai）完成生产切换与公开只读检查。实施内容与已知边界见 [docs/56](56-global-backpack-menu-implementation.md)，原设计见 [docs/55](55-global-backpack-and-menu-plan.md)。

## 版本与备份

- 生产版本：`20261111-backpack-menu-v1`；上一版 `20261111-sylveon-v1`。
- 私有源码：`3a5e0633171485d6297a6069f6a7177a249dae52`。
- 开源客户端：`4f54bdcef2b16782428ace837cb17cbd295b575a`，先推送公开仓库再推送私有子模块指针。
- 包：`island-20261111-backpack-menu-v1.tgz`。
- SHA-256：`cb921ee2cf87945c43e87da1294911946e7284ecc3c2155753c756a0cd1fc857`。
- 发布清单逐个核验 10,297 个文件；线上 111 个公开文件 SHA-256 一致。
- 备份：`/var/backups/island/pre-20261111-backpack-menu-v1-20261111T095655Z`，含 PostgreSQL dump、校验目录、服务配置、环境文件、Nginx 配置与原素材。
- 激活脚本：`scripts/activate-backpack-production.sh`。切换前确认没有运行中的协同任务；未更改 OAuth、支付凭据或 Nginx。

## 线上检查

- API、Web、Admin 的 current 链接均指向该版本；`island-api` 与 `island-admin-api` 均 active。
- 主岛、星光秘境、听风山、花园、书屋、池塘、外围探索、书架、学习入口返回本版页面。
- 两个域名 `/api/health` 为 ok；迁移数量维持 42，27 个 SQL 文件与上一版逐字节一致，无数据库结构或材料账本迁移。
- `/api/backpack` 未登录返回 401 且 `Cache-Control: no-store`。旧星光秘境鉴权及跨源写入拒绝检查通过。
- `DEV_AUTH_ENABLED` 仍关闭；原 BSC 合约入口校验 verified；15 个核心素材未改变，皮卡丘、月亮伊布、仙子伊布声音哈希一致。
- 未创建生产测试账号、未伪造会话、未向生产存档写入测试数据。历史哈希前端资源保留。
- 本地 174 项单元测试、隔离 PostgreSQL 97 项集成测试、类型检查、构建与路由鉴权静态检查通过。发布源码排除其他尚未完成的微信快捷登录及书籍样机改动。

## 用户复核路线

1. 刷新 https://island.joyhouse.chat/island ，底部显示地图、背包、建造、伙伴、更多。
2. 在秘境采摘，打开材料背包；去书屋再打开，查看同一所属家园的余额。
3. 在主岛查看秘境摆件；在秘境选择蓝图预览，打开再关闭背包，检查位置与配色保留。
4. 试炼过程中打开背包，确认试炼暂停；结束试炼前不能使用建造物品。
5. 在朋友家查看自己的背包，确认不能布置对方家园；阅读页检查精简背包入口。
6. 手机检查底部菜单与触控、桌面检查 B/Esc 和输入框。

浏览器工具不可用（browser access host unavailable），以上真实交互与视觉复核尚未代替用户完成；接口/资源检查不等于实际试玩验收。
