# JoyHouse 心灵家园官网

面向亲子家庭的游戏化学习官网。当前版本为 `20261208-playful-learning-v1`。首页介绍亲子一起观察和动手的玩法，更新条目可直接打开 `updates.html` 的对应章节。[生产发布和恢复记录](../../docs/99-playful-learning-website-release.md)

## 内容与文件

- `index.html`：主岛首屏、三处场景切换、生活玩法、开源入口、入岛安排和常见问题。
- `styles.css`：沿用产品的自然绿色、宋体标题与留白；电脑、平板、手机响应式布局。
- `site.js`：场景选择与原生 dialog，无数据持久化。
- `assets/*.png`：2026-10-21 本地开发版本的真实浏览器截图；不是生产用户数据。场景展示与实际开放状态分开说明。
- `assets/mark.svg`：与产品幼苗图形一致的矢量标记。
- `404.html`、`robots.txt`、`sitemap.xml`：静态错误页与索引基础。

## 域名与本次范围

| 域名 | 定位 | 本次处理 |
| --- | --- | --- |
| joyhouse.chat / www.joyhouse.chat | 官网 | 已切换到本目录发布版本 |
| app.joyhouse.chat | Island Web | 待部署，当前官网显示上线准备中 |
| auth.joyhouse.chat | 复用统一授权 | 保留原服务；Island 尚未接入 |
| joy-admin.joyhouse.chat | 计划部署 Island 管理台 | 当前仍为旧 Smart Study 管理台，未切换 |

官方应用可用并完成登录验收后，应将“入岛指南 / 查看入岛安排”改为 `https://island.joyhouse.chat/island`，并同步 FAQ、状态文案和入岛区域，不要只改按钮却保留准备中的描述。

## 发布记录

- 服务器：`root@116.62.105.150`。
- 生效配置：`/etc/nginx/conf.d/joyhouse.chat.conf`，本地源文件为 `../../infra/nginx/joyhouse.chat.conf`。
- 发布目录：`/var/www/joyhouse-website/releases/20261021-website-v1`。
- 当前软链接：`/var/www/joyhouse-website/current`。
- 原配置备份：`/var/backups/joyhouse-website/20261021-website-v1/joyhouse.chat.conf`。
- 旧官网文件保留在 `/opt/smart-study/apps/web-joyhouse/.output/public`；非根路径保留旧静态页面回退，旧 `/api/` 与 `/uploads/` 路由保留。
- 服务器 Nginx 不由活跃的 systemd nginx.service 管理；使用 `nginx -t && nginx -s reload`。首次 systemctl reload 未生效时已恢复原配置，随后使用原生信号重载成功。
- 已核对本地与远端 HTML、JS、CSS、Nginx 配置 SHA-256 完全一致，新 worker 已启动。
- 用户于 2026-10-21 提供 `joyhouse.chat` 线上新版首屏截图，确认可以访问。

可在具有网络权限的终端从 `island/` 执行：

```bash
scripts/deploy-website.sh root@116.62.105.150
```

脚本建立独立 release、备份旧配置、切换软链接、检测 Nginx 并重载，失败恢复。当前执行环境不允许脚本内启动 SSH，本次通过分步 SSH / rsync / scp 完成相同步骤，未对授权机制作修改。

本次版本回滚（服务器上执行）：

```bash
cp -a /var/backups/joyhouse-website/20261021-website-v1/joyhouse.chat.conf /etc/nginx/conf.d/joyhouse.chat.conf
nginx -t && nginx -s reload
```

## 验证

- HTML 本地引用、锚点、唯一 ID、全部场景图片检查通过；`node --check site.js` 和发布脚本 `bash -n` 通过。
- 本地 Chrome 检查桌面 1633px 和窄屏 390px：无横向溢出。
- 窄屏以 390×844 的本地 iframe 验证，因为浏览器 viewport override 未生效；不声称已做手机真机测试。
- 场景图片/文字切换、入岛 dialog、Esc 关闭、常见问题展开均通过；本地页面控制台无 error。
- 截图保存在 `../../.local/website-qa/`，不是产品资源或用户课堂记录。
- 线上浏览器访问授权被拒绝，未继续绕过该限制；服务器侧配置、文件一致性和 worker 状态检查通过。线上首屏由用户截图确认，未做线上全流程验收。

## 2026-10-21 应用入口开放更新

应用已部署后，官网导航、首屏和结尾 CTA 都改为 `https://island.joyhouse.chat/island`，移除原“上线准备中”弹窗，状态更新为 Web 预览版。发布目录 `/var/www/joyhouse-website/releases/20261021T084633Z-19227`，前一版配置备份位于 `/var/backups/joyhouse-website/20261021T084633Z-19227`。发布脚本验证响应内容和本地 HTML 一致。本节更新覆盖上文初版域名表中 app/auth 待接入的状态；管理后台仍未切换。完整登录与真实验收状态见 `../../docs/08-production-domains.md`。
