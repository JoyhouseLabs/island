# 自由建造与内容装置上线记录

2026-10-21，用户明确要求“上线”后发布。入口：[app.joyhouse.chat](https://app.joyhouse.chat)。登录后进入林间书屋使用建造、装置、铲子与作品入口；已经打开的页面需要刷新加载新版。

## 最新前端更新：20261021T143951Z-double-place-v4

2026-10-21 22:41（北京时间），按用户新要求改为双击放置，移除建造和装置面板的“确认放置”按钮。

- 单击只选点和预览；鼠标双击或触屏连续点两下直接放置一件。提交使用实际点击位置重新校验，越界、碰撞和支撑规则继续生效。整理保留原有确认操作。
- 更新场景和面板提示；保留撤销、云端保存、离线重试和作品恢复。
- 当前 Web：`/var/www/island-web/current` → `/var/www/island-web/releases/20261021T143951Z-double-place-v4/web`。API 仍为 `20261021-building-v1`。
- 回退记录：`/var/backups/island/pre-web-20261021T143951Z-double-place-v4-20261021T144113Z/previous-web`，上一版为 `/var/www/island-web/releases/20261021T142619Z-placement-v3/web`。保留旧哈希资源并同步源码归档。
- 生产构建及两项相关浏览器用例通过，覆盖单击不保存、双击地面/平台摆放、区域外拒绝、手机真实触屏双击只放一块、撤销、保存恢复及正文冲突处理。
- 线上 Chrome 验证确认按钮已移除，单击预览、双击只增加一个本地草稿方块且可撤销；390px 面板无页面错误。未提交生产云端存档；生产健康、路由、权限和核心素材检查通过。

## 前端更新：20261021T142619Z-placement-v3

2026-10-21 22:28（北京时间），修复装置平面预览、材料没有文字说明，以及地面选点无反馈的问题。

- 书架、告示牌、命名牌、展示柜使用共享的三维模型，面板支持拖动旋转，场景内预览与实际摆放使用同一模型；石、木、玻璃复用实际材质纹理。
- 为材料和装置添加可见名称、用途和限制说明；面板可收起，手机上可滚动选择并保持确认按钮可用。
- 标出原有绿色建造网格，提供镜头定位。地面点击覆盖整个书屋地板，区域外会显示具体原因；实际可建造边界和服务端碰撞校验保持一致。
- 当前 Web：`/var/www/island-web/current` → `/var/www/island-web/releases/20261021T142619Z-placement-v3/web`。API 仍为 `20261021-building-v1`。
- 已备份并保留旧哈希资源、更新客户端源码归档。回退记录：`/var/backups/island/pre-web-20261021T142619Z-placement-v3-20261021T142842Z/previous-web`，上一版为 `/var/www/island-web/releases/20261021T133714Z-ui-v2/web`，可单独原子切回。
- Web 生产构建通过。隔离环境新增实际地面/平台点击、保存后刷新、区域外提示、材料说明和手机选点验收；原有装置访客、行走碰撞、双人参观、笔记保存及冲突恢复用例通过。开发中一次回归被热更新打断，固定代码后重跑新增摆放与正文恢复两个用例均通过。
- 线上实际 Chrome 验证三维预览可拖动旋转、材料文字、区域定位与越界反馈、390px 布局，无页面错误；HTML 和源码归档与发布包一致，原有生产路由、素材哈希、API 健康及权限检查通过。线上未提交测试摆放，完整保存链路在隔离数据库验收。

## 前端更新：20261021T133714Z-ui-v2

2026-10-21 21:45（北京时间），按“最新修改发布到线上”发布当前前端改动：材料/工具/装置图标、物品鼠标指针、石木玻璃纹理、放置预览、材料与待摆放物品选择格。

发布前回归发现图标令装置标签变宽，相邻标签会遮挡点击；补充按实际尺寸避让，并批量读取尺寸避免重复浏览器布局。房屋碰撞、正文保存与双人参观三个用例通过，修复后的装置/访客用例单独通过，最终生产构建通过。

- 当前 Web：`/var/www/island-web/current` → `/var/www/island-web/releases/20261021T133714Z-ui-v2/web`。
- API 仍为 `20261021-building-v1`；无 API、共享协议或迁移修改，因此本次没有迁移数据库、重启 API 或改动授权网关。
- 已保留旧哈希资源并更新客户端源码归档。
- 回退记录：`/var/backups/island/pre-web-20261021T133714Z-ui-v2-20261021T134515Z/previous-web`，原 Web 路径为 `/opt/island/releases/20261021-building-v1/web`。本次前端可单独原子切回该路径，保持 API 和数据库不变。
- 线上检查覆盖 SPA 路由、API 健康、权限、核心素材校验，以及实际浏览器中的材料/装置选择、SVG 图标与鼠标指针、390px 布局和扫码/微信授权入口；没有创建生产测试账号或写入测试存档。

以下保留首次建造版本上线记录。

## 版本与配置

- 发布版本：`20261021-building-v1`。
- API：`/opt/island/current` → `/opt/island/releases/20261021-building-v1`。
- Web：`/var/www/island-web/current` → `/opt/island/releases/20261021-building-v1/web`。
- `island-api.service` 正常运行；生产配置新增 `BUILDING_ENABLED=true`。
- 生产数据库仅新增迁移 `0016_building_content.sql`；此前迁移与线上文件哈希一致。
- `app.joyhouse.chat` 的 Nginx 配置为 `/api/worlds/:id/imports` 单独允许 49 MiB 请求，供 48 MiB 备份文件与 multipart 边界使用。其他接口保留原限制，服务端继续做身份、文件大小与内容校验。
- 保留上一版哈希静态资源以支持尚未刷新的页面。客户端源码归档同步到应用原有下载地址。
- 官网、授权网关及管理后台没有切换版本；没有修改微信回调或密钥，没有上传本地账号与存档。

## 备份与发布过程

备份目录：`/var/backups/island/pre-20261021-building-v1-20261021T130154Z`。

包含 `database.dump`、可读的 `database.list`、原环境配置、原 app Nginx 配置、`previous-release` 和 `previous-web`。数据库备份已通过 `pg_restore --list` 检查；本轮未做完整恢复演练。

先备份，再执行增量迁移；新 API 在建造写入关闭时通过健康检查，随后切换独立 Web 链接，最后开启建造并重启 API。启动期间健康检查曾短暂连接拒绝，重试后通过；最终服务 active，近期 error 级别 journal 无记录。

部署脚本现同步切换 API/Web，保留旧静态资源并备份配置。打包脚本包含所需 Nginx 配置和激活脚本，后续可执行：

```sh
node scripts/package-production.mjs /absolute/new-release-directory
# 上传新目录到 /opt/island/releases/<release-id> 后在服务器执行
bash /opt/island/releases/<release-id>/scripts/activate-production.sh <release-id>
```

**已经开启新版写入后，不可直接恢复不认识新字段的旧 API。** 故障时先设 `BUILDING_ENABLED=false`，重启兼容的新 API，保留新增表和存档，再修复并向前发布；关闭开关不是撤销已保存数据。脚本只在开放新写入之前自动回退旧代码，开放之后失败则关闭新增写入并保留兼容代码。

## 实际检查

- 上线前重新完成生产构建与统一授权专项 4 项测试；开发阶段的 75 项单元、34 项数据库、4 项浏览器测试及性能记录见 [开发交付记录](10-building-devices-delivery.md)。
- 线上 HTTPS、首页及 island/garden/library 路由、API health 通过。
- `/api/capabilities` 返回建造开启、三项扩展协议、4096 方块/64 装置及 48 MiB 备份预算。
- 开发登录保持关闭；世界、作品及导入导出接口拒绝匿名访问；匿名 WebSocket 连接按预期拒绝。
- 扫码登录入口仍转向 `auth.joyhouse.chat`，最终回调参数为 `https://app.joyhouse.chat/api/auth/joyhouse/callback`。没有代替用户扫码或交换真实微信授权码。
- 实际打开线上“登录家园”弹窗，微信扫码登录和微信内授权登录两个入口均可见。
- 线上 HTML、入口资源与源码归档和发布包一致；核心资源 SHA-256 检查通过；缺失资源返回 404。
- Chrome 桌面实际打开线上书屋，建造、装置、铲子、作品按钮可见，建造面板可打开；390px 窄屏无页面异常或横向溢出。匿名直达书屋使用原有本地预览流程，不强制跳转登录；没有向生产存档提交测试建造。完整云端保存链路由隔离测试环境覆盖，生产接口另验证权限和能力开关。

手机实机、双物理设备、接近 48 MiB 上限的备份压力及数小时运行仍待专项验收；发布不改变这些记录的验证范围。
